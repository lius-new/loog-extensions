// A table or view as a grid, with the filter bar above it. The shell around it (navigator, header,
// record panel) decides which table it shows and what to do with a row that was asked for.
import {fill, text, type, withAlpha} from './chrome.mjs';
import {drawIcon} from './icons.mjs';
import {TableView} from './table-view.mjs';
import {TextField} from './text-field.mjs';

const toolbarHeight = 34;
const boxHeight = 24;
const restWidth = 160; // what the box keeps after the typed text: the count or the problem, and the clear button
const filterLimit = 512; // characters of what is typed in the filter box
const doubleClick = 400; // ms

/** What the grid shows for a table that cannot be read, or a file with no tables. */
class NoRows {
  constructor() {
    this.rowCount = 0;
    this.columnCount = 0;
    this.total = 0;
  }

  rows() { return []; }

  *find() {}
}

export class SqliteGrid extends TableView {
  /** `hooks.record(row)` asks the shell to show a row of the grid in the record panel; `hooks.changed()` says the rows are not the ones they were. */
  constructor(database, size, hooks = {}) {
    super(new NoRows(), size, {hasHeader: true, toolbarHeight});
    this.database = database;
    this.hooks = hooks;
    this.filter = new TextField(filterLimit);
    this.name = null; // the table or view shown
    this.applied = ''; // the filter in force, as it was typed
    this.sort = null; // {column, direction} of the table shown
    this.problem = null; // why the filter or the table could not be used
    this.states = new Map();
    this.links = new Set();
    this.pressedAt = 0;
    this.lastCell = null;
    this.flash = null; // the column whose heading is lit after a press on it in the navigator
  }

  // ---- what is shown ----

  get sortColumn() {
    return this.sort?.column ?? null;
  }

  get sortDirection() {
    return this.sort?.direction ?? 1;
  }

  canSort() {
    return this.table.columnCount > 0;
  }

  setTable(table, columns) {
    super.setTable(table, columns);
    // The columns that hold a foreign key are drawn as links.
    this.links = new Set();
    if (table.name && this.database) {
      const names = table.columns.map(column => column.name);
      for (const edge of this.database.edges().filter(item => item.from === table.name)) {
        for (const column of edge.columns) this.links.add(names.indexOf(column));
      }
    }
    if (!columns) this.fitHeadings();
  }

  /** A heading is the name alone, in bold: columns that were fitted to regular text get the room. */
  fitHeadings() {
    const infos = this.table.columns ?? [];
    const widths = this.columns.widths;
    infos.forEach((info, index) => {
      if (index >= widths.length) return;
      type(this.measure, 11, 600);
      const name = this.measure.measureText(info.name).width + 30;
      widths[index] = Math.max(widths[index], Math.min(320, Math.ceil(name)));
    });
    this.columns.offsets = null;
  }

  /** Scrolls a column into view and lights its heading, for the navigator's columns. */
  flashColumn(name) {
    const column = this.table.columns?.findIndex(info => info.name === name) ?? -1;
    this.flash = column >= 0 ? column : null;
    if (column >= 0) this.reveal(0, column);
    return column >= 0;
  }

  clearFlash() {
    const was = this.flash !== null && this.flash !== undefined;
    this.flash = null;
    return was;
  }

  /** Reads the table again with `options`, keeping the column widths, or says why it cannot. */
  load(options, columns) {
    try {
      this.setTable(this.database.table(this.name, options), columns);
      this.problem = null;
      return true;
    } catch (error) {
      this.problem = error.message;
      return false;
    }
  }

  /** Keeps what the table on screen looks like, to come back to it. */
  leave() {
    if (!this.name) return;
    this.states.set(this.name, {x: this.x, y: this.y, selected: this.selected, columns: this.columns,
      filter: this.filter.value, applied: this.applied, sort: this.sort});
  }

  /**
   * Shows a table. With `filter` and `sort` it starts from those, at the top; otherwise it comes back as
   * it was left. Returns false when the table is already shown as asked for.
   */
  show(name, {filter, sort} = {}) {
    const fresh = filter !== undefined;
    if (name === this.name) return fresh ? this.reload(filter, sort ?? null) : false;
    this.leave();
    this.name = name;
    const saved = fresh ? null : this.states.get(name);
    this.applied = fresh ? filter : saved?.applied ?? '';
    this.sort = fresh ? sort ?? null : saved?.sort ?? null;
    this.filter.set(fresh ? filter : saved?.filter ?? '');
    this.filter.blur();
    this.sel = null;
    if (!this.load({filter: this.applied, sort: this.sort}, saved?.columns)) {
      // A filter that no longer works, or a table that cannot be read at all.
      this.applied = '';
      this.sort = null;
      this.filter.set('');
      if (!this.load({})) this.setTable(new NoRows());
    }
    this.selected = saved && this.table.rowCount > 1 ? saved.selected : null;
    this.scroll(saved?.x ?? 0, saved?.y ?? 0);
    this.updateFind();
    return true;
  }

  /** The table on screen again with another filter and order. */
  reload(filter, sort) {
    const before = {applied: this.applied, sort: this.sort};
    this.applied = filter;
    this.sort = sort;
    if (!this.load({filter, sort}, this.columns)) {
      this.applied = before.applied;
      this.sort = before.sort;
      return false;
    }
    this.filter.set(filter);
    this.sel = null;
    this.scroll(this.x, 0);
    this.updateFind();
    this.hooks.changed?.();
    return true;
  }

  /** Applies what is typed in the filter box. A condition that does not work is shown and not applied. */
  applyFilter() {
    const typed = this.filter.value.trim();
    if (typed === this.applied) {
      this.problem = null;
      return true;
    }
    try {
      this.setTable(this.database.table(this.name, {filter: typed, sort: this.sort}), this.columns);
    } catch (error) {
      // The table on screen stays as it was.
      this.problem = error.message;
      this.say(error.message);
      return true;
    }
    this.problem = null;
    this.applied = typed;
    this.sel = null;
    this.scroll(this.x, 0);
    this.updateFind();
    this.hooks.changed?.();
    return true;
  }

  clearFilter() {
    this.filter.set('');
    return this.applyFilter();
  }

  /** The sort icon of a heading: a first press sorts upward, the next downward. */
  sortPointer(column) {
    const direction = this.sortColumn === column ? -this.sortDirection : 1;
    const before = this.sort;
    this.sort = {column, direction};
    if (!this.load({filter: this.applied, sort: this.sort}, this.columns)) {
      this.sort = before;
      return false;
    }
    this.sel = null;
    this.scroll(this.x, 0);
    this.updateFind();
    this.hooks.changed?.();
    return true;
  }

  /** What to come back to: the table, its filter and order, and the row that was selected. */
  capture() {
    return {name: this.name, filter: this.applied, sort: this.sort, row: this.selectedRow(), y: this.y};
  }

  /** The row of the grid the selection is on, when it is one row. */
  selectedRow() {
    const sel = this.sel;
    if (!sel || (sel.kind !== 'cells' && sel.kind !== 'rows') || sel.anchor.row !== sel.cursor.row) return null;
    return sel.cursor.row >= 1 ? sel.cursor.row : null;
  }

  /** Selects a row, and with `center` scrolls it to the middle. */
  selectRow(row, center = false) {
    if (row < 1 || row >= this.table.rowCount) return false;
    this.selectRows(row, row);
    if (center) {
      const {visibleHeight} = this.layout();
      this.scroll(this.x, (row - 1) * this.rowHeight - (visibleHeight - this.rowHeight) / 2);
    } else this.reveal(row, 0);
    return true;
  }

  /** The words for the status bar about the table: its name, rows and what narrows them. */
  labels(dimensions) {
    const labels = [this.name, dimensions(this.table.total, this.table.columnCount)];
    if (this.applied) labels.push('已筛选');
    const several = this.selectionSize();
    if (several) labels.push('已选 ' + several);
    if (this.zoomText) labels.push(this.zoomText);
    if (this.notice) labels.push(this.notice);
    else if (this.problem) labels.push(this.problem);
    return labels;
  }

  // ---- the headings are names: keys and types are in the navigator and the structure ----

  get headerHeight() {
    return Math.round(30 * this.zoom / 100);
  }

  paintHeading(context, {column, x, width, middle, room, chosen, heading}) {
    const flashing = column === this.flash && !chosen;
    const {colors} = this;
    if (flashing) fill(context, withAlpha(colors.accent, .2), x + 1, middle - this.headerHeight / 2, width - 1, this.headerHeight);
    context.textAlign = 'left';
    type(context, this.fontSize, 600);
    const color = chosen && colors.themed ? colors.selectedText : chosen || flashing ? colors.accent : colors.text;
    text(context, color, heading, x + this.pad, middle, room);
  }

  // ---- the filter box ----

  box() {
    const left = 34;
    const right = this.size.width - 10;
    const top = Math.round((toolbarHeight - boxHeight) / 2);
    return {left, right, top, width: Math.max(0, right - left), height: boxHeight};
  }

  /** Where the typed text starts, and how much room it has before the count and the clear button. */
  fieldBox(box) {
    return {left: box.left + 9, top: box.top, height: box.height, width: Math.max(0, box.width - 9 - restWidth)};
  }

  paintToolbar(context, {toolbar}) {
    const {width} = this.size;
    const {colors} = this;
    if (!toolbar) return;
    fill(context, colors.surface, 0, 0, width, toolbar);
    fill(context, colors.line, 0, toolbar - 1, width, 1);
    if (toolbar < boxHeight + 2) return;
    const box = this.box();
    const y = box.top + box.height / 2;
    drawIcon(context, 'search', 18, y, colors.dim, 1.3, 0.95);
    if (box.width <= 40) return;
    fill(context, this.filter.focused ? colors.surface : colors.chrome, box.left, box.top, box.width, box.height);
    context.strokeStyle = this.problem ? colors.errorBorder : this.filter.focused ? colors.accent : colors.line;
    context.lineWidth = 1;
    context.strokeRect(box.left + .5, box.top + .5, box.width - 1, box.height - 1);
    const field = this.fieldBox(box);
    this.filter.paint(context, field, 'Filter: text, or a condition such as total > 10 AND status = \'paid\'', colors);
    // After the field: the problem, or how many rows are left, and the button that ends the filter.
    type(context, 11);
    context.textAlign = 'right';
    if (this.problem) text(context, colors.error, this.problem, box.right - 32, y, restWidth - 40);
    else if (this.applied) text(context, colors.muted, `${this.table.total.toLocaleString('zh-CN')} 行`, box.right - 32, y, restWidth - 40);
    context.textAlign = 'left';
    if (this.filter.value || this.applied) drawIcon(context, 'close', box.right - 14, y, colors.muted);
  }

  /** Only the focused editable part of the canvas registers for window text input. */
  textInput() {
    if (this.filter.focused) {
      const box = this.box();
      const field = this.fieldBox(box);
      if (field.width <= 0 || box.top + box.height > this.size.height) return null;
      const {caret} = this.filter.layout(this.measure, field.width);
      const y = box.top + 5;
      return {id: 'filter', label: 'Filter', caret: {x: Math.min(this.size.width, field.left + caret), y, height: 15},
        onEdit: event => this.filter.edit(event)};
    }
    return super.textInput();
  }

  // ---- keys and the pointer ----

  handle(event) {
    if (event.kind === 'paste' && typeof event.text === 'string' && this.filter.focused) {
      this.filter.replace(event.text);
      return true;
    }
    if (event.kind === 'key' && !event.alt) {
      const command = event.ctrl || event.meta;
      if (command && event.key?.toLowerCase() === 'l') {
        // Like the address bar of a browser: the filter box takes the keyboard.
        this.find.focused = false;
        this.filter.focused = true;
        this.filter.selectAll();
        return true;
      }
      if (this.filter.focused) {
        if (command && event.key?.toLowerCase() === 'f') this.filter.blur();
        else {
          const result = this.filter.key(event, this);
          if (result === 'submit') return this.applyFilter();
          if (result === 'cancel') {
            // The text goes back to what is in force.
            this.filter.set(this.applied);
            this.filter.blur();
            this.problem = null;
            return true;
          }
          return result;
        }
      }
      if (command && event.key === 'Enter' && !this.find.focused) {
        const row = this.selectedRow();
        if (row !== null) {
          this.hooks.record?.(row);
          return true;
        }
      }
    }
    return super.handle(event);
  }

  pointer(event) {
    const {x, y, phase, button, shift = false} = event;
    const grid = this.layout();
    let changed;
    if (phase === 'down' && button === 'primary') {
      const box = this.box();
      if (y >= box.top && y < box.top + box.height && x >= box.left && x < box.right && grid.toolbar > 0) {
        this.pointerAt = {x, y};
        this.drag = null;
        const hadFind = this.find.focused;
        this.find.focused = false;
        this.find.preedit = null;
        if (x >= box.right - 26 && (this.filter.value || this.applied)) {
          this.filter.blur();
          return this.clearFilter() || hadFind;
        }
        if (x >= box.right - 26) return hadFind;
        if (this.filter.preedit) return false;
        const field = this.fieldBox(box);
        const now = Date.now();
        const double = now - this.pressedAt < doubleClick;
        this.pressedAt = double ? 0 : now;
        this.filter.focused = true;
        if (double) this.filter.selectAll();
        else {
          this.filter.move(this.filter.caretAt(this.measure, field.left, x), shift);
          this.drag = {type: 'filter'};
        }
        return true;
      }
      const blurred = this.filter.blur();
      changed = super.pointer(event) || blurred;
    } else changed = super.pointer(event);
    return this.afterPress(event, grid) || changed;
  }

  /** A second press on a cell, or a press on a row number, asks for the row in the record panel. */
  afterPress({phase, button, x, y}, grid) {
    if (phase !== 'down' || button !== 'primary' || y < grid.top || y >= grid.bottom || x >= grid.right) return false;
    const row = this.selectedRow();
    if (row === null) return false;
    // What was just pressed: a row number, a cell, or a bar or edge that selects nothing.
    if (x < grid.left) {
      if (this.drag?.type !== 'rows') return false;
      this.hooks.record?.(row);
      return true;
    }
    if (this.drag?.type !== 'cells') return false;
    const now = Date.now();
    const again = this.lastCell && this.lastCell.row === row && this.lastCell.column === this.sel.cursor.column
      && now - this.lastCell.time < doubleClick;
    this.lastCell = again ? null : {row, column: this.sel.cursor.column, time: now};
    if (again) this.hooks.record?.(row);
    return again;
  }

  dragMove(grid, x, y) {
    if (this.drag.type === 'filter') {
      const before = this.filter.caret;
      this.filter.caret = this.filter.caretAt(this.measure, this.fieldBox(this.box()).left, x);
      return this.filter.caret !== before;
    }
    return super.dragMove(grid, x, y);
  }

  // ---- drawing ----

  paintGrid(context, grid) {
    super.paintGrid(context, grid);
    if (this.table.total === 0 && this.table.columnCount) {
      type(context, 11);
      text(context, this.colors.muted, this.applied ? 'No rows match the filter' : 'No rows', 12, grid.top + 18, grid.right - 24);
    }
  }

  paintCell(context, row, column, x, y, width, label) {
    const kind = this.table.kind?.(row, column);
    const plain = kind !== 'null' && kind !== 'blob';
    const link = plain && row >= 1 && this.links.has(column);
    if (plain && !link) return super.paintCell(context, row, column, x, y, width, label);
    // NULL and blobs are not text, and a foreign key is a link: they are drawn over the cell, in a colour of their own.
    const highlightInk = super.paintCell(context, row, column, x, y, width, '');
    const numeric = link && label.trim() !== '' && Number.isFinite(Number(label));
    const {colors} = this;
    const ink = colors.themed && highlightInk ? highlightInk : link ? colors.link : colors.dim;
    context.textAlign = numeric ? 'right' : 'left';
    type(context, this.fontSize);
    text(context, ink, label, numeric ? x + width - this.pad : x + this.pad,
      y + this.rowHeight / 2, width - this.pad * 2);
    context.textAlign = 'left';
  }
}
