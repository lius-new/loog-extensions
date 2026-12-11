import {createCanvas} from '@napi-rs/canvas';
import {LINE, PADDING, SCROLL_GUTTER, paintPeek, wrapLines} from './cell-peek.mjs';
import {colors as defaultColors, fill, inputText, roundRect, text, type} from './chrome.mjs';
import {fitColumn, fitColumns} from './columns.mjs';
import {drawIcon} from './icons.mjs';
import {positive} from './link.mjs';
import {paintThumb, scrollbar, SIZE as barSize} from './scrollbar.mjs';

const baseRowHeight = 26; // at 100% zoom
const minZoom = 50;
const maxZoom = 300;
const zoomStep = 10;
const edgeZone = 4; // px either side of a header border that grab it
const sortZone = 26; // px at the end of a heading that belong to its sort icon
const doubleClick = 400; // ms
const noticeMs = 2500; // how long a status message stays
const copyLimit = 16 * 1024 * 1024; // bytes the host takes for the clipboard
const copyCellLimit = 20_000; // characters of one cell that are copied
const copyChunk = 200; // rows read at a time when copying
const notch = 36; // what the host reports for one wheel notch
const clamp = (value, max) => Math.max(0, Math.min(value, max));
const between = (value, low, high) => Math.max(low, Math.min(high, value));
const matchLimit = 10_000;
const findLimit = 128; // characters of a query
const matchKey = (row, column) => `${row}:${column}`;
/** A notch scrolls three times what the host reports; smooth scrolling is taken as sent. */
const wheelDistance = value => (value !== 0 && Math.abs(value) % notch === 0 ? value * 3 : value);

function columnLabel(index) {
  let label = '';
  for (let value = index + 1; value > 0; value = Math.floor((value - 1) / 26)) {
    label = String.fromCharCode(65 + (value - 1) % 26) + label;
  }
  return label;
}

export function cellAddress({row, column}) {
  return columnLabel(column) + (row + 1);
}

/** A column named by its letters (`C`, `AB`) or its number from 1, as an index from 0; or null. */
export function parseColumn(text) {
  if (typeof text !== 'string') return null;
  if (/^[A-Za-z]{1,3}$/.test(text)) {
    let index = 0;
    for (const letter of text.toUpperCase()) index = index * 26 + letter.charCodeAt(0) - 64;
    return index - 1;
  }
  const number = positive(text);
  return number === null ? null : number - 1;
}

/** `B7` as `{row: 6, column: 1}`, or null. */
export function parseCell(text) {
  const match = typeof text === 'string' ? /^([A-Za-z]{1,3})([1-9]\d{0,6})$/.exec(text) : null;
  return match ? {row: Number(match[2]) - 1, column: parseColumn(match[1])} : null;
}

export function readOnlyStatus(fileType, details) {
  return {
    gap: 6,
    items: [
      {id: 'file-type', kind: 'text', text: fileType},
      {id: 'details', kind: 'text', text: details},
      {id: 'lock', kind: 'icon', width: 14, icon: 'svg-path:24x24:M17 9h-1V7a4 4 0 00-8 0v2H7c-1.1 0-2 .9-2 2v8c0 1.1.9 2 2 2h10c1.1 0 2-.9 2-2v-8c0-1.1-.9-2-2-2zM10 7a2 2 0 014 0v2h-4V7zm7 12H7v-8h10v8z'},
      {id: 'readonly', kind: 'text', text: '只读'},
    ],
  };
}

/** A cell as spreadsheets paste it: quoted when it holds a tab, a line break or a quote. */
function spreadsheetCell(value) {
  return /[\t\r\n"]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

export function dimensionsText(rows, columns) {
  return `${rows.toLocaleString('zh-CN')} 行 × ${columns.toLocaleString('zh-CN')} 列`;
}

export class TableView {
  constructor(table, size, {hasHeader = false, toolbarHeight = 0, tabsHeight = 0, colors = defaultColors} = {}) {
    this.size = size;
    this.colors = colors;
    this.hasHeader = hasHeader;
    this.toolbarHeight = toolbarHeight;
    this.tabsHeight = tabsHeight;
    this.sel = null; // {anchor, cursor, kind: 'cells' | 'rows' | 'columns' | 'all'}
    this.x = 0;
    this.y = 0;
    this.drag = null;
    this.hover = null; // {column, edge, sort} while the pointer is on a heading
    this.pointerAt = null;
    this.lastPress = null;
    this.zoom = 100; // percent: the size of rows, text and columns
    this.wheelZoom = 0;
    this.host = null; // what the host supports, set by the worker: {ticks, copy}
    this.notice = null; // a short message for the status bar, until the next tick
    this.copyText = null; // text waiting to be sent to the clipboard
    this.pasteWanted = null; // characters of the clipboard's text to ask the host for
    this.peek = {dismissed: false, scroll: 0, generation: 0, key: '', lines: null};
    this.measure = createCanvas(1, 1).getContext('2d');
    this.find = {open: false, focused: false, query: '', caret: 0, anchor: 0, preedit: null,
      items: [], keys: new Set(), current: -1, more: false};
    this.setTable(table);
  }

  /** Shows another table, with the column widths it had when `columns` is given. */
  setTable(table, columns) {
    this.table = table;
    this.columns = columns ?? fitColumns(table, this.measure, {hasHeader: this.hasHeader, sortable: this.canSort()});
    this.resetPeek();
  }

  // A view whose headings have a sort icon to click says so here.
  canSort() { return false; }

  /** Sorts by a column, from a click on its sort icon. */
  sortPointer() { return false; }

  // ---- zoom ----

  get rowHeight() {
    return Math.round(baseRowHeight * this.zoom / 100);
  }

  get fontSize() {
    return 11 * this.zoom / 100;
  }

  /** Space left and right of the text in a cell. */
  get pad() {
    return Math.round(9 * this.zoom / 100);
  }

  /** `120%` when the table is not at its normal size. */
  get zoomText() {
    return this.zoom === 100 ? null : this.zoom + '%';
  }

  setZoom(zoom) {
    const next = between(zoom, minZoom, maxZoom);
    if (next === this.zoom) return false;
    const {visibleWidth, visibleHeight} = this.layout();
    const rows = this.rowHeight;
    const scale = this.columns.scale;
    this.zoom = next;
    this.columns.scale = next / 100;
    // Keep what is in the middle of the view in the middle.
    this.scroll(
      Math.round((this.x + visibleWidth / 2) * this.columns.scale / scale - visibleWidth / 2),
      Math.round((this.y + visibleHeight / 2) * this.rowHeight / rows - visibleHeight / 2));
    this.drag = null;
    this.resetPeek();
    return true;
  }

  /** Ctrl and the wheel: one notch is 36 px, smooth scrolling adds up to a notch, up zooms in. */
  zoomByWheel(y) {
    this.wheelZoom += y;
    const steps = Math.trunc(this.wheelZoom / notch);
    if (!steps) return false;
    this.wheelZoom -= steps * notch;
    return this.setZoom(this.zoom + steps * zoomStep);
  }

  // ---- messages and the clipboard ----

  /** Shows a message in the status bar for a few seconds. */
  say(message) {
    this.notice = message;
  }

  // ---- links ----

  /** The row on screen that shows record `record` (from 0) of the file; -1 when none does. */
  displayRow(record) {
    return record;
  }

  /** The record of the file that the row on screen shows. */
  recordOf(row) {
    return this.table.sourceRow?.(row) ?? row;
  }

  /**
   * A link names a cell: `row=N&column=M`, counted from 1 as the row numbers on screen are, and
   * the column also by its letters. A row alone selects its first cell, a column alone selects the
   * cell of the row that is selected. A place the table does not have is said, and the view stays.
   */
  goto(target) {
    const record = positive(target.get('row'));
    const column = target.has('column') ? parseColumn(target.get('column')) : null;
    if ((target.has('row') && record === null) || (target.has('column') && column === null)) {
      this.say('链接中的行或列无法识别');
      return true;
    }
    if (record === null && column === null) {
      this.say('链接没有指向这个表格中的位置');
      return true;
    }
    const row = record === null ? this.selected?.row ?? this.firstRow : this.displayRow(record - 1);
    const at = column ?? this.selected?.column ?? 0;
    if (row < 0 || (record !== null && record > this.table.rowCount) || at >= this.table.columnCount) {
      this.say('这个表格没有链接指向的行或列');
      return true;
    }
    this.selectCells(row, at);
    this.reveal(row, at);
    return true;
  }

  /** Where the selection is, for a link to it. */
  location() {
    const cell = this.selected;
    return cell ? [['row', this.recordOf(cell.row) + 1], ['column', cell.column + 1]] : null;
  }

  /** Milliseconds until the message goes, for the host's timer. */
  wake() {
    return this.notice ? noticeMs : undefined;
  }

  tick() {
    if (!this.notice) return false;
    this.notice = null;
    return true;
  }

  /** How many characters of the clipboard's text the view asks the host for, once. */
  takePaste() {
    const wanted = this.pasteWanted;
    this.pasteWanted = null;
    return wanted ?? undefined;
  }

  /** The text to put on the clipboard, once. */
  takeCopy() {
    const text = this.copyText;
    this.copyText = null;
    return text ?? undefined;
  }

  /** The selection as tab-separated text, the way spreadsheets copy it; or null. */
  copySelection() {
    const range = this.range();
    if (!range || !this.host?.copy) return null;
    // A column or the whole table brings its heading along.
    const withHeading = this.hasHeader && (this.sel.kind === 'columns' || this.sel.kind === 'all');
    const lines = [];
    let bytes = 0;
    let rows = 0;
    const take = (first, count) => {
      for (const row of this.table.rows(first, count, range.c0, range.c1 + 1, copyCellLimit)) {
        const line = Array.from({length: range.c1 - range.c0 + 1}, (_, index) => spreadsheetCell(row[index] ?? '')).join('\t');
        bytes += Buffer.byteLength(line) + 1;
        if (bytes > copyLimit) return false;
        lines.push(line);
        rows++;
      }
      return true;
    };
    if (withHeading) take(0, 1);
    for (let row = range.r0; row <= range.r1; row += copyChunk) {
      if (!take(row, Math.min(copyChunk, range.r1 - row + 1))) break;
    }
    this.copyText = lines.join('\n');
    const size = dimensionsText(rows, range.c1 - range.c0 + 1);
    const wanted = range.r1 - range.r0 + 1 + (withHeading ? 1 : 0);
    this.say(rows < wanted ? `已复制前 ${size}（超出上限）` : `已复制 ${size}`);
    return this.copyText;
  }

  // ---- selection ----

  /** The active cell: where keys move from and what a formula bar shows. */
  get selected() {
    return this.sel?.cursor ?? null;
  }

  set selected(cell) {
    this.sel = cell ? {anchor: cell, cursor: cell, kind: 'cells'} : null;
    this.resetPeek();
  }

  /** The height of the row of headings. A view whose headings say more than a name makes it taller. */
  get headerHeight() {
    return this.rowHeight;
  }

  get firstRow() {
    return this.hasHeader && this.table.rowCount ? 1 : 0;
  }

  /** The selected rectangle `{r0, r1, c0, c1}`, whatever way it was chosen, or null. */
  range() {
    if (!this.sel) return null;
    const {anchor, cursor, kind} = this.sel;
    const lastRow = this.table.rowCount - 1;
    const lastColumn = this.table.columnCount - 1;
    let r0 = Math.min(anchor.row, cursor.row);
    let r1 = Math.max(anchor.row, cursor.row);
    let c0 = Math.min(anchor.column, cursor.column);
    let c1 = Math.max(anchor.column, cursor.column);
    if (kind === 'rows' || kind === 'all') [c0, c1] = [0, lastColumn];
    if (kind === 'columns' || kind === 'all') [r0, r1] = [this.firstRow, lastRow];
    return {r0, r1, c0, c1};
  }

  /** `5 行 × 3 列` for more than one cell, else null. */
  selectionSize() {
    const range = this.range();
    if (!range || (range.r0 === range.r1 && range.c0 === range.c1)) return null;
    return dimensionsText(range.r1 - range.r0 + 1, range.c1 - range.c0 + 1);
  }

  hasCells() {
    return this.table.rowCount > this.firstRow && this.table.columnCount > 0;
  }

  // With `extend` the corner the selection started from stays, whatever it was made of.
  selectCells(row, column, extend = false) {
    const cell = {row, column};
    this.sel = {anchor: extend && this.sel ? this.sel.anchor : cell, cursor: cell, kind: 'cells'};
    this.resetPeek();
  }

  selectRows(first, last, extend = false) {
    const anchor = {row: extend && this.sel ? this.sel.anchor.row : first, column: 0};
    this.sel = {anchor, cursor: {row: last, column: 0}, kind: 'rows'};
    this.resetPeek();
  }

  selectColumns(first, last, extend = false) {
    const row = this.firstRow;
    const anchor = {row, column: extend && this.sel ? this.sel.anchor.column : first};
    this.sel = {anchor, cursor: {row, column: last}, kind: 'columns'};
    this.resetPeek();
  }

  selectAll() {
    if (!this.hasCells()) return false;
    this.sel = {anchor: {row: this.firstRow, column: 0}, cursor: {row: this.firstRow, column: 0}, kind: 'all'};
    this.resetPeek();
    return true;
  }

  /** Moves the active cell, keeping the corner it started from when `extend` is set. */
  moveTo(row, column, extend) {
    const target = {
      row: between(row, this.firstRow, this.table.rowCount - 1),
      column: between(column, 0, this.table.columnCount - 1),
    };
    this.selectCells(target.row, target.column, extend);
    this.reveal(target.row, target.column);
  }

  resetPeek() {
    this.peek.dismissed = false;
    this.peek.scroll = 0;
    this.peek.generation++;
  }

  // ---- geometry ----

  get gutterWidth() {
    return Math.round(Math.max(42, 18 + 8 * String(Math.max(1, this.table.rowCount)).length) * this.zoom / 100);
  }

  layout() {
    const {width, height} = this.size;
    const tabs = Math.max(0, height - this.tabsHeight);
    const toolbar = Math.min(this.toolbarHeight, tabs);
    const top = Math.min(toolbar + this.headerHeight, tabs);
    const right = width;
    const bottom = Math.max(top, tabs);
    const left = Math.min(this.gutterWidth, right);
    const visibleWidth = right - left;
    const visibleHeight = bottom - top;
    const headerRows = this.firstRow;
    const dataRows = this.table.rowCount - headerRows;
    // The bars run over the content, which can be scrolled a bar's width further so that
    // nothing stays hidden under one.
    const contentWidth = this.columns.total + barSize;
    const contentHeight = dataRows * this.rowHeight + barSize;
    const both = contentWidth > visibleWidth && contentHeight > visibleHeight;
    const xBar = scrollbar(left, visibleWidth - (both ? barSize : 0), visibleWidth, contentWidth, this.x);
    const yBar = scrollbar(top, visibleHeight - (both ? barSize : 0), visibleHeight, contentHeight, this.y);
    return {toolbar, tabs, left, right, top, bottom, visibleWidth, visibleHeight,
      headerRows, dataRows, xBar, yBar};
  }

  scroll(x, y) {
    const {xBar, yBar} = this.layout();
    const nextX = clamp(x, xBar.range);
    const nextY = clamp(y, yBar.range);
    const changed = this.x !== nextX || this.y !== nextY;
    this.x = nextX;
    this.y = nextY;
    return changed;
  }

  resize(size) {
    this.size = size;
    this.drag = null;
    this.scroll(this.x, this.y);
  }

  reveal(row, column) {
    const {headerRows, visibleWidth, visibleHeight} = this.layout();
    const x = this.columns.left(column);
    const y = (row - headerRows) * this.rowHeight;
    const left = Math.min(x, Math.max(this.x, x + this.columns.width(column) - visibleWidth + barSize));
    const top = row < headerRows ? this.y : Math.min(y, Math.max(this.y, y + this.rowHeight - visibleHeight + barSize));
    return this.scroll(left, top);
  }

  // ---- find ----

  updateFind(reveal = true) {
    const find = this.find;
    const query = find.query.toLowerCase();
    find.items = [];
    find.more = false;
    if (find.open && query) {
      for (const match of this.table.find(query, matchLimit + 1)) {
        if (find.items.length === matchLimit) {
          find.more = true;
          break;
        }
        find.items.push(match);
      }
    }
    find.items.sort((a, b) => a.row - b.row || a.column - b.column);
    find.keys = new Set(find.items.map(({row, column}) => matchKey(row, column)));
    find.current = find.items.length ? 0 : -1;
    if (reveal && find.current >= 0) this.reveal(find.items[0].row, find.items[0].column);
  }

  nextMatch(direction) {
    const find = this.find;
    if (!find.items.length) return false;
    find.current = (find.current + direction + find.items.length) % find.items.length;
    const {row, column} = find.items[find.current];
    this.reveal(row, column);
    return true;
  }

  closeFind() {
    this.find.open = false;
    this.find.focused = false;
    this.find.preedit = null;
    this.updateFind();
    return true;
  }

  /** The selected part of the query as [start, end) in characters; empty when the caret is alone. */
  findRange() {
    const {caret, anchor} = this.find;
    return [Math.min(caret, anchor), Math.max(caret, anchor)];
  }

  findSelectAll() {
    this.find.anchor = 0;
    this.find.caret = Array.from(this.find.query).length;
  }

  /** Moves the caret, and the other end of the selection with it unless `extend` is set. */
  findMove(to, extend) {
    this.find.caret = between(to, 0, Array.from(this.find.query).length);
    if (!extend) this.find.anchor = this.find.caret;
  }

  /** Types `text` over the selection, as far as the 128 characters of a query allow. */
  findReplace(text) {
    const find = this.find;
    find.preedit = null;
    const chars = Array.from(find.query);
    const [start, end] = this.findRange();
    const room = Math.max(0, findLimit - (chars.length - (end - start)));
    const added = Array.from(text.replace(/[\r\n\t]+/g, ' ')).slice(0, room);
    chars.splice(start, end - start, ...added);
    find.caret = find.anchor = start + added.length;
    find.query = chars.join('');
    this.updateFind();
  }

  /** The selected part of the query goes on the clipboard, when the host takes copied text. */
  findCopy(cut) {
    const [start, end] = this.findRange();
    if (start === end) return;
    if (this.host?.copy) this.copyText = Array.from(this.find.query).slice(start, end).join('');
    if (cut) this.findReplace('');
  }

  findKey({key, ctrl, shift, alt, meta}) {
    const find = this.find;
    if (typeof key !== 'string') return false;
    if (find.focused && find.preedit) return true;
    const command = ctrl || meta;
    if (command && !alt && key.toLowerCase() === 'f') {
      find.open = true;
      find.focused = true;
      this.findSelectAll();
      this.updateFind();
      return true;
    }
    if (!find.open || alt) return false;
    if (command) {
      if (!find.focused) return false;
      switch (key.toLowerCase()) {
        case 'a': this.findSelectAll(); return true;
        case 'c': this.findCopy(false); return true;
        case 'x': this.findCopy(true); return true;
        case 'v':
          // The host answers with a paste event holding the clipboard's text.
          if (this.host?.paste) this.pasteWanted = findLimit;
          return true;
        default: return false;
      }
    }
    if (key === 'Escape') return this.closeFind();
    if (key === 'Enter' || (find.focused && ['ArrowUp', 'ArrowDown'].includes(key))) {
      this.nextMatch(shift || key === 'ArrowUp' ? -1 : 1);
      return true;
    }
    if (!find.focused) return false;
    const length = Array.from(find.query).length;
    const [start, end] = this.findRange();
    switch (key) {
      case 'Home': this.findMove(0, shift); return true;
      case 'End': this.findMove(length, shift); return true;
      // With a selection, an arrow ends it at the side it points to.
      case 'ArrowLeft': this.findMove(start < end && !shift ? start : find.caret - 1, shift); return true;
      case 'ArrowRight': this.findMove(start < end && !shift ? end : find.caret + 1, shift); return true;
      case 'Backspace':
      case 'Delete':
        if (start === end) {
          if (key === 'Backspace' ? start === 0 : end === length) return true;
          find.anchor = key === 'Backspace' ? start - 1 : end;
          find.caret = key === 'Backspace' ? start : end + 1;
        }
        this.findReplace('');
        return true;
    }
    if (Array.from(key).length === 1 && !/[\x00-\x1f\x7f]/.test(key)) {
      this.findReplace(key);
      return true;
    }
    return false;
  }
  // ---- keys ----

  handle(event) {
    if (event.kind === 'wheel' && Number.isFinite(event.x) && Number.isFinite(event.y)) {
      if ((event.ctrl || event.meta) && !event.alt) return this.zoomByWheel(event.y);
      this.wheelZoom = 0;
      const card = this.peekBox(this.layout());
      if (card?.scrollMax && this.pointerAt && this.inside(card, this.pointerAt.x, this.pointerAt.y)) {
        this.peek.scroll = between(this.peek.scroll - Math.sign(event.y) * 3, 0, card.scrollMax);
        return true;
      }
      return this.scroll(this.x - wheelDistance(event.x), this.y - wheelDistance(event.y));
    }
    if (event.kind === 'paste' && typeof event.text === 'string') {
      // Text from the clipboard goes into the Find box when that has the keyboard.
      if (!this.find.open || !this.find.focused) return false;
      this.findReplace(event.text);
      return true;
    }
    if (event.kind === 'key') {
      if (this.findKey(event)) return true;
      if (event.alt) return false;
      if (event.ctrl || event.meta) {
        // Zoom and copy; the other shortcuts with Ctrl work on the selection or belong to Loog.
        if (['+', '='].includes(event.key)) return this.setZoom(this.zoom + zoomStep);
        if (event.key === '-') return this.setZoom(this.zoom - zoomStep);
        if (event.key === '0') return this.setZoom(100);
        if (event.key?.toLowerCase() === 'c') return this.copySelection() !== null;
      }
      if (this.sel) {
        const handled = this.selectionKey(event);
        if (handled !== undefined) return handled;
      } else if ((event.ctrl || event.meta) && event.key?.toLowerCase() === 'a') {
        return this.selectAll();
      }
      if (event.ctrl || event.meta) return false;
      const page = Math.max(this.rowHeight, this.layout().visibleHeight - this.rowHeight);
      switch (event.key) {
        case 'ArrowLeft': return this.scroll(this.x - 136, this.y);
        case 'ArrowRight': return this.scroll(this.x + 136, this.y);
        case 'ArrowUp': return this.scroll(this.x, this.y - this.rowHeight);
        case 'ArrowDown': return this.scroll(this.x, this.y + this.rowHeight);
        case 'PageUp': return this.scroll(this.x, this.y - page);
        case 'PageDown': return this.scroll(this.x, this.y + page);
        case 'Home': return this.scroll(0, 0);
        case 'End': return this.scroll(this.x, Infinity);
      }
    }
    if (event.kind === 'pointer' && Number.isFinite(event.x) && Number.isFinite(event.y)) {
      return this.pointer(event);
    }
    return false;
  }

  /** Keys that work on the selection. Returns undefined for a key that is not one of them. */
  selectionKey({key, shift, ctrl, meta}) {
    const command = ctrl || meta;
    const {row, column} = this.sel.cursor;
    const lastRow = this.table.rowCount - 1;
    const lastColumn = this.table.columnCount - 1;
    const page = Math.max(1, Math.floor(this.layout().visibleHeight / this.rowHeight) - 1);
    const go = (nextRow, nextColumn, extend = shift) => {
      this.moveTo(nextRow, nextColumn, extend);
      return true;
    };
    switch (key) {
      case 'ArrowUp': return go(command ? this.firstRow : row - 1, column);
      case 'ArrowDown': return go(command ? lastRow : row + 1, column);
      case 'ArrowLeft': return go(row, command ? 0 : column - 1);
      case 'ArrowRight': return go(row, command ? lastColumn : column + 1);
      case 'Home': return go(command ? this.firstRow : row, 0);
      case 'End': return go(command ? lastRow : row, lastColumn);
      case 'PageUp': return go(row - page, column);
      case 'PageDown': return go(row + page, column);
      case 'Tab': return go(row, column + (shift ? -1 : 1), false);
      case 'Enter': return go(row + (shift ? -1 : 1), column, false);
      case 'Escape':
        if (this.peekVisible()) this.peek.dismissed = true;
        else this.sel = null;
        return true;
      case ' ':
        if (command) this.selectColumns(column, column);
        else if (shift) this.selectRows(row, row);
        else return undefined;
        return true;
      case 'a': case 'A':
        return command ? this.selectAll() : undefined;
    }
    return undefined;
  }

  // ---- pointer ----

  inside(box, x, y) {
    return x >= box.x && x < box.x + box.width && y >= box.y && y < box.y + box.height;
  }

  findBounds(grid) {
    const right = this.size.width - 8;
    const top = grid.toolbar + 7;
    const left = Math.max(8, right - 272);
    return {left, right, top, width: right - left, height: 27};
  }

  /** Only the focused editable part of the canvas registers for window text input. */
  textInput() {
    if (!this.find.open || !this.find.focused || this.size.width <= 28) return null;
    const {left, top, caret} = this.findTextLayout(this.layout());
    const y = top + 6;
    if (y >= this.size.height) return null;
    return {
      id: 'find', label: 'Find',
      caret: {x: Math.min(this.size.width, left + 10 + caret), y,
        height: Math.min(15, this.size.height - y)},
      onEdit: event => this.editFind(event),
    };
  }

  editFind({event, text, cursor}) {
    const find = this.find;
    if (!find.open || !find.focused) return false;
    if (event === 'preedit' && typeof text === 'string' && text) {
      const beforeCursor = Array.isArray(cursor) && Number.isInteger(cursor[1])
        ? Buffer.from(text).subarray(0, cursor[1]).toString('utf8')
        : text;
      find.preedit = {text, beforeCursor};
      return true;
    }
    if (event === 'commit' && typeof text === 'string' && text) {
      this.findReplace(text);
      return true;
    }
    if ((event === 'cancel' || (event === 'preedit' && text === '')) && find.preedit) {
      find.preedit = null;
      return true;
    }
    return false;
  }

  /** Where between the characters of the query a click at x puts the caret. */
  findCaretAt({left}, x) {
    const chars = Array.from(this.find.query);
    type(this.measure, 11);
    const origin = left + 10;
    let best = 0;
    let distance = Math.abs(x - origin);
    for (let index = 1; index <= chars.length; index++) {
      const at = Math.abs(x - origin - this.measure.measureText(chars.slice(0, index).join('')).width);
      if (at < distance) [best, distance] = [index, at];
    }
    return best;
  }

  findPointer(x, bounds, shift) {
    const {right} = bounds;
    if (x >= right - 19) return this.closeFind();
    if (x >= right - 38) return this.nextMatch(1);
    if (x >= right - 57) return this.nextMatch(-1);
    if (this.find.preedit) return false;
    // A second press close after the first selects the whole query; otherwise the caret goes
    // where the press is, and dragging selects.
    const now = Date.now();
    const double = this.lastFindPress && now - this.lastFindPress < doubleClick;
    this.lastFindPress = double ? null : now;
    this.find.focused = true;
    if (double) {
      this.findSelectAll();
      return true;
    }
    this.findMove(this.findCaretAt(bounds, x), shift);
    this.drag = {type: 'find'};
    return true;
  }
  /** The column whose border is within reach of x (a position on screen), or null. */
  edgeAt(grid, x) {
    const at = x - grid.left + this.x;
    const column = this.columns.indexAt(at);
    if (Math.abs(this.columns.left(column + 1) - at) <= edgeZone) return column;
    if (column > 0 && Math.abs(at - this.columns.left(column)) <= edgeZone) return column - 1;
    return null;
  }

  hoverAt(grid, x, y) {
    if (y < grid.toolbar || y >= grid.top || x < grid.left || x >= grid.right || !this.table.columnCount) return null;
    if (this.findAt(grid, x, y)) return null;
    const edge = this.edgeAt(grid, x);
    if (edge !== null) return {column: edge, edge: true, sort: false};
    const column = this.columns.indexAt(x - grid.left + this.x);
    return {column, edge: false, sort: this.onSortIcon(grid, column, x)};
  }

  findAt(grid, x, y) {
    if (!this.find.open) return null;
    const bounds = this.findBounds(grid);
    return x >= bounds.left && x < bounds.right && y >= bounds.top && y < bounds.top + bounds.height
      ? bounds : null;
  }

  cursorStyle() {
    if (this.drag) return this.drag.type === 'resize' ? 'resize-horizontal' : 'default';
    const point = this.pointerAt;
    return point && this.hoverAt(this.layout(), point.x, point.y)?.edge ? 'resize-horizontal' : 'default';
  }

  /** Width of the sort icon's button at the end of a heading. */
  get sortZone() {
    return Math.round(sortZone * this.zoom / 100);
  }

  /** Whether x is on the sort icon at the end of a heading that can sort. */
  onSortIcon(grid, column, x) {
    return this.canSort(column) && x >= grid.left + this.columns.left(column + 1) - this.x - this.sortZone;
  }

  /** The cell under a position; outside the cells it is the nearest one when `clampToGrid` is set. */
  cellAt(grid, x, y, clampToGrid) {
    const at = x - grid.left + this.x;
    const column = this.columns.indexAt(at);
    const row = Math.floor((y - grid.top + this.y) / this.rowHeight) + grid.headerRows;
    if (!clampToGrid && (x < grid.left || x >= grid.right || y < grid.top || y >= grid.bottom
      || at >= this.columns.total || row >= this.table.rowCount)) return null;
    return {
      row: between(row, grid.headerRows, this.table.rowCount - 1),
      column: between(column, 0, this.table.columnCount - 1),
    };
  }

  barAt(grid, x, y) {
    const {xBar, yBar} = grid;
    if (yBar.range && x >= grid.right - barSize && y >= grid.top && y < grid.top + yBar.length) return {horizontal: false, bar: yBar};
    if (xBar.range && y >= grid.bottom - barSize && x >= grid.left && x < grid.left + xBar.length) return {horizontal: true, bar: xBar};
    return null;
  }

  pointer({x, y, phase, button, shift = false}) {
    const grid = this.layout();
    this.pointerAt = {x, y};
    if (phase === 'up') {
      const finished = this.drag;
      this.drag = null;
      // The thumb goes back to its idle look and the expanded cell appears once the press ends.
      return finished !== null;
    }
    if (phase === 'move') {
      if (this.drag) return this.dragMove(grid, x, y);
      const hover = this.hoverAt(grid, x, y);
      const changed = hover?.column !== this.hover?.column || hover?.edge !== this.hover?.edge
        || hover?.sort !== this.hover?.sort;
      this.hover = hover;
      return changed;
    }
    if (phase !== 'down' || button !== 'primary') return false;
    this.drag = null;
    const find = this.findAt(grid, x, y);
    if (find) return this.findPointer(x, find, shift);
    const blurFind = this.find.focused;
    this.find.focused = false;
    this.find.preedit = null;
    const card = this.peekBox(grid);
    if (card && this.inside(card, x, y)) return blurFind;
    if (y >= grid.tabs) return (y < this.size.height && this.tabsPointer(x, grid)) || blurFind;
    if (y < grid.toolbar) return blurFind;
    const barHit = this.barAt(grid, x, y);
    if (barHit) return this.pressBar(grid, barHit, x, y) || blurFind;
    if (y < grid.top) return this.pressHeader(grid, x, shift) || blurFind;
    if (y >= grid.bottom) return blurFind;
    const row = Math.floor((y - grid.top + this.y) / this.rowHeight) + grid.headerRows;
    // With Shift held, a press extends the selection from the corner it started from.
    if (x < grid.left) {
      if (row >= this.table.rowCount) return blurFind;
      this.selectRows(row, row, shift);
      this.drag = {type: 'rows'};
      return true;
    }
    const cell = this.cellAt(grid, x, y, false);
    if (!cell) return blurFind;
    this.selectCells(cell.row, cell.column, shift);
    this.drag = {type: 'cells'};
    return true;
  }

  pressBar(grid, {horizontal, bar}, x, y) {
    if (!bar.travel || !bar.range) return false;
    const relative = (horizontal ? x : y) - bar.start - bar.offset;
    this.drag = {type: 'bar', horizontal, grab: relative >= 0 && relative <= bar.thumb ? relative : bar.thumb / 2};
    return this.dragScroll(grid, x, y) || true;
  }

  pressHeader(grid, x, shift) {
    if (x < grid.left) return this.selectAll();
    const edge = this.edgeAt(grid, x);
    if (edge !== null) {
      const now = Date.now();
      const last = this.lastPress;
      this.lastPress = {edge, time: now};
      if (last?.edge === edge && now - last.time < doubleClick) {
        this.fitToContent(grid, edge);
        this.lastPress = null;
      } else {
        this.drag = {type: 'resize', column: edge, x, width: this.columns.width(edge)};
      }
      return true;
    }
    const column = this.columns.indexAt(x - grid.left + this.x);
    if (column >= this.table.columnCount) return false;
    // The sort icon sorts; the rest of the heading selects the column.
    if (this.onSortIcon(grid, column, x)) return this.sortPointer(column);
    return this.headerPointer(column, shift);
  }

  /** Fits a column to its heading and the rows in view and just below. */
  fitToContent(grid, column) {
    const firstRow = Math.floor(this.y / this.rowHeight) + grid.headerRows;
    const width = fitColumn(this.table, this.measure, column, {
      hasHeader: this.hasHeader, sortable: this.canSort(), firstRow,
      count: Math.ceil(grid.visibleHeight / this.rowHeight) + 40,
    });
    this.columns.set(column, width * this.columns.scale);
    this.scroll(this.x, this.y);
  }

  dragMove(grid, x, y) {
    const drag = this.drag;
    if (drag.type === 'bar') return this.dragScroll(grid, x, y);
    if (drag.type === 'find') {
      const before = this.find.caret;
      this.find.caret = this.findCaretAt(this.findBounds(grid), x);
      return this.find.caret !== before;
    }
    if (drag.type === 'resize') {
      const changed = this.columns.set(drag.column, drag.width + x - drag.x);
      this.scroll(this.x, this.y);
      return changed;
    }
    // Choosing cells: past an edge of the grid the pointer scrolls it.
    const step = this.rowHeight;
    const scrolled = this.scroll(
      this.x + (x < grid.left ? -step : x >= grid.right - barSize ? step : 0),
      this.y + (y < grid.top ? -step : y >= grid.bottom - barSize ? step : 0));
    const cell = this.cellAt(this.layout(), x, y, true);
    const {anchor, cursor} = this.sel;
    const target = drag.type === 'rows' ? {row: cell.row, column: 0}
      : drag.type === 'columns' ? {row: anchor.row, column: cell.column} : cell;
    const moved = target.row !== cursor.row || target.column !== cursor.column;
    if (moved) this.sel = {...this.sel, cursor: target};
    if (moved) this.resetPeek();
    return moved || scrolled;
  }

  dragScroll(grid, x, y) {
    const {horizontal, grab} = this.drag;
    const bar = horizontal ? grid.xBar : grid.yBar;
    const offset = ((horizontal ? x : y) - bar.start - grab) / bar.travel * bar.range;
    return horizontal ? this.scroll(offset, this.y) : this.scroll(this.x, offset);
  }

  /** A heading was pressed away from its sort icon: select the column, or extend the selection to it. */
  headerPointer(column, extend = false) {
    this.selectColumns(column, column, extend);
    this.drag = {type: 'columns'};
    return true;
  }

  tabsPointer() { return false; }
  paintToolbar() {}
  paintTabs() {}

  // ---- the expanded cell ----

  /** The full text of a cell, as far as the table keeps it. */
  fullText(row, column) {
    return this.table.cellText?.(row, column) ?? '';
  }

  peekVisible() {
    return Boolean(this.peekBox(this.layout()));
  }

  /** The card showing the active cell in full, or null when the text fits its cell. */
  peekBox(grid) {
    const sel = this.sel;
    if (!sel || sel.kind !== 'cells' || this.peek.dismissed || this.drag?.type === 'cells') return null;
    const {row, column} = sel.cursor;
    if (sel.anchor.row !== row || sel.anchor.column !== column || row >= this.table.rowCount) return null;
    const cellLeft = grid.left + this.columns.left(column) - this.x;
    const cellWidth = this.columns.width(column);
    const cellTop = grid.top + (row - grid.headerRows) * this.rowHeight - this.y;
    if (cellTop + this.rowHeight <= grid.top || cellTop >= grid.bottom || cellLeft + cellWidth <= grid.left || cellLeft >= grid.right) return null;
    const size = this.fontSize;
    const lineHeight = Math.round(LINE * this.zoom / 100);
    const padding = Math.round(PADDING * this.zoom / 100);
    const maxWidth = Math.min(Math.max(cellWidth, Math.round(320 * this.zoom / 100)), 560, grid.visibleWidth - 8);
    const wrapWidth = maxWidth - padding * 2 - SCROLL_GUTTER;
    if (wrapWidth < 1) return null;
    const key = `${this.peek.generation}:${wrapWidth}:${size}`;
    if (this.peek.key !== key) {
      const value = this.fullText(row, column);
      const lines = value ? wrapLines(this.measure, value, wrapWidth, size) : [];
      this.peek.lines = lines;
      this.peek.textWidth = lines.reduce((width, line) => Math.max(width, this.measure.measureText(line).width), 0);
      this.peek.key = key;
    }
    const {lines, textWidth} = this.peek;
    if (!lines.length || (lines.length === 1 && textWidth <= cellWidth - this.pad * 2)) return null;
    const below = grid.bottom - (cellTop + this.rowHeight) - 6;
    const above = cellTop - grid.top - 6;
    const wantsHeight = lines.length * lineHeight + padding * 2;
    const placeBelow = below >= Math.min(wantsHeight, 120) || below >= above;
    const room = Math.max(lineHeight * 3 + padding * 2, placeBelow ? below : above);
    const shown = between(Math.floor((room - padding * 2) / lineHeight), 1, Math.min(14, lines.length));
    const height = shown * lineHeight + padding * 2;
    const scrollMax = lines.length - shown;
    const width = Math.min(maxWidth, Math.ceil(textWidth) + padding * 2 + (scrollMax ? SCROLL_GUTTER : 0));
    const x = between(cellLeft, grid.left + 4, Math.max(grid.left + 4, grid.right - width - 4));
    const y = placeBelow ? cellTop + this.rowHeight + 3 : cellTop - 3 - height;
    this.peek.scroll = between(this.peek.scroll, 0, scrollMax);
    return {x, y: between(y, grid.top, Math.max(grid.top, grid.bottom - height)), width, height, lines, shown,
      scrollMax, size, lineHeight, padding};
  }

  // ---- drawing ----

  visibleColumns(grid) {
    const {columns} = this;
    if (!columns.count) return [0, 0];
    return [columns.indexAt(this.x), Math.min(columns.count, columns.indexAt(this.x + grid.visibleWidth) + 1)];
  }

  /** One line of text; a line break inside the cell is drawn as a small icon. */
  paintText(context, color, value, x, y, width) {
    const parts = value.replace(/\t/g, '  ').split(/\r\n|\r|\n/);
    if (parts.length === 1) {
      text(context, color, parts[0], x, y, width);
      return;
    }
    const scale = this.zoom / 100;
    let cursor = x;
    const end = x + width;
    for (let index = 0; index < parts.length && cursor < end - 6 * scale; index++) {
      if (parts[index]) {
        const used = Math.min(context.measureText(parts[index]).width, end - cursor);
        text(context, color, parts[index], cursor, y, end - cursor);
        cursor += used + 4;
      }
      if (index < parts.length - 1 && cursor + 10 * scale <= end) {
        drawIcon(context, 'return', cursor + 5 * scale, y, this.colors.dim, 1.2, scale);
        cursor += 14 * scale;
      }
    }
  }

  paintCell(context, row, column, x, y, width, label) {
    const {colors} = this;
    const current = this.find.items[this.find.current];
    const currentMatch = current?.row === row && current.column === column;
    const cursor = this.sel?.cursor;
    const active = cursor?.row === row && cursor.column === column;
    const range = this.rangeNow;
    const chosen = range && row >= range.r0 && row <= range.r1 && column >= range.c0 && column <= range.c1;
    const found = this.find.keys.has(matchKey(row, column));
    let ink = colors.text;
    if (found) {
      fill(context, currentMatch ? colors.currentMatch : colors.match, x + 1, y, width - 1, this.rowHeight - 1);
      ink = currentMatch ? colors.currentMatchText : colors.matchText;
    } else if (chosen) {
      const several = range && (range.r0 !== range.r1 || range.c0 !== range.c1);
      fill(context, active && several ? colors.activeSelected : colors.selected, x + 1, y, width - 1, this.rowHeight - 1);
      ink = active && several ? colors.activeSelectedText : colors.selectedText;
    }
    if (currentMatch || active) {
      context.strokeStyle = currentMatch ? colors.warning : colors.accent;
      context.lineWidth = 1;
      context.strokeRect(x + .5, y + .5, width - 1, this.rowHeight - 1);
    }
    const numeric = label.trim() !== '' && Number.isFinite(Number(label));
    context.textAlign = numeric ? 'right' : 'left';
    const pad = this.pad;
    this.paintText(context, ink, label, numeric ? x + width - pad : x + pad,
      y + this.rowHeight / 2, width - pad * 2);
    context.textAlign = 'left';
    return found || chosen ? ink : null;
  }

  /** A heading's text in its cell; `middle` is the vertical centre of the row of headings. */
  paintHeading(context, {x, middle, room, chosen, heading}) {
    const {colors} = this;
    context.textAlign = 'left';
    text(context, chosen ? colors.accentSurfaceText : colors.text, heading, x + this.pad, middle, room);
  }

  paintHeader(context, grid) {
    const {colors} = this;
    const {toolbar, left, right, top, visibleWidth, headerRows} = grid;
    const [first, last] = this.visibleColumns(grid);
    const headings = headerRows ? this.table.rows(0, 1, first, last)[0] : [];
    const range = this.rangeNow;
    const height = top - toolbar;
    const middle = (toolbar + top) / 2;
    fill(context, colors.header, 0, toolbar, right, height);
    fill(context, colors.chrome, 0, toolbar, left, height);
    type(context, this.fontSize);
    if (headerRows) text(context, colors.muted, '#', 11, middle, left - 13);
    context.save();
    context.beginPath();
    context.rect(left, toolbar, visibleWidth, height);
    context.clip();
    type(context, this.fontSize, 600);
    const pad = this.pad;
    const zone = this.sortZone;
    for (let column = first; column < last; column++) {
      const x = left + this.columns.left(column) - this.x;
      const width = this.columns.width(column);
      const chosen = range && column >= range.c0 && column <= range.c1;
      const hovered = this.hover?.column === column;
      fill(context, colors.grid, x, toolbar, 1, height);
      if (chosen) fill(context, colors.accentSurface, x + 1, toolbar, width - 1, height);
      else if (hovered) fill(context, colors.hover, x + 1, toolbar, width - 1, height);
      const sortable = this.canSort(column);
      const sorted = this.sortColumn === column;
      const room = width - pad - (sortable ? zone : pad);
      if (headerRows) {
        this.paintHeading(context, {column, x, width, middle, room, chosen, heading: headings[column - first] || columnLabel(column)});
      } else {
        context.textAlign = 'center';
        text(context, chosen ? colors.accentSurfaceText : colors.muted, columnLabel(column), x + width / 2, middle, width - pad * 1.3);
      }
      context.textAlign = 'left';
      if (sortable) {
        // The icon is the button for sorting: faint at rest, brighter under the pointer, accent while sorted.
        const over = hovered && this.hover.sort;
        const iconX = x + width - zone / 2 - 1;
        if (over) {
          const size = Math.max(0, Math.min(zone - 3, height - 6));
          context.fillStyle = colors.hoverRaised;
          roundRect(context, iconX - size / 2, middle - size / 2, size, size, 4);
          context.fill();
        }
        drawIcon(context, sorted && this.sortDirection === -1 ? 'sort-down' : 'sort-up', iconX, middle,
          sorted ? colors.accent : over ? colors.text : colors.disabled, 1.4, this.zoom / 100);
      }
    }
    if (this.hover?.edge) {
      const x = left + this.columns.left(this.hover.column + 1) - this.x;
      fill(context, colors.accent, x - 1, toolbar, 2, height);
    }
    context.restore();
    fill(context, colors.line, 0, top - 1, right, 1);
  }

  paintGrid(context, grid) {
    const {colors} = this;
    const {left, right, top, visibleWidth, visibleHeight, headerRows} = grid;
    const [firstColumn, lastColumn] = this.visibleColumns(grid);
    const firstRow = Math.floor(this.y / this.rowHeight) + headerRows;
    const rowCount = Math.ceil((this.y + visibleHeight) / this.rowHeight) + headerRows - firstRow;
    const rows = this.table.rows(firstRow, rowCount, firstColumn, lastColumn);
    const range = this.rangeNow;
    context.save();
    context.beginPath();
    context.rect(0, top, right, visibleHeight);
    context.clip();
    type(context, this.fontSize);
    for (let index = 0; index < rows.length; index++) {
      const row = firstRow + index;
      const y = top + (row - headerRows) * this.rowHeight - this.y;
      const active = range && row >= range.r0 && row <= range.r1;
      fill(context, (row - headerRows) % 2 === 0 ? colors.surface : colors.row, 0, y, right, this.rowHeight);
      fill(context, active ? colors.accentSurface : colors.chrome, 0, y, left, this.rowHeight);
      fill(context, colors.grid, 0, y + this.rowHeight - 1, right, 1);
      context.textAlign = 'right';
      text(context, active ? colors.accentSurfaceText : colors.muted, (this.table.sourceRow?.(row) ?? row) + 1,
        left - 7, y + this.rowHeight / 2, left - 11);
    }
    context.textAlign = 'left';
    context.beginPath();
    context.rect(left, top, visibleWidth, visibleHeight);
    context.clip();
    for (let column = firstColumn; column < lastColumn; column++) {
      const x = left + this.columns.left(column) - this.x;
      const width = this.columns.width(column);
      fill(context, colors.grid, x, top, 1, visibleHeight);
      for (let index = 0; index < rows.length; index++) {
        const y = top + (firstRow + index - headerRows) * this.rowHeight - this.y;
        this.paintCell(context, firstRow + index, column, x, y, width, rows[index][column - firstColumn] ?? '');
      }
    }
    if (range && (range.r0 !== range.r1 || range.c0 !== range.c1)) {
      const x0 = left + this.columns.left(range.c0) - this.x;
      const x1 = left + this.columns.left(range.c1 + 1) - this.x;
      const y0 = top + (range.r0 - headerRows) * this.rowHeight - this.y;
      const y1 = top + (range.r1 + 1 - headerRows) * this.rowHeight - this.y;
      context.strokeStyle = colors.accent;
      context.lineWidth = 1;
      context.strokeRect(x0 + .5, y0 + .5, x1 - x0 - 1, y1 - y0 - 1);
    }
    context.restore();
  }

  findTextLayout(grid) {
    const bounds = this.findBounds(grid);
    const {query, caret, current, items, more, preedit} = this.find;
    const count = query ? `${current + 1} / ${items.length}${more ? '+' : ''}` : '';
    type(this.measure, 11);
    const measure = value => this.measure.measureText(value).width;
    const countWidth = count ? measure(count) + 8 : 0;
    const inputWidth = Math.max(0, bounds.width - 69 - countWidth);
    const chars = Array.from(query);
    const [start, end] = this.findRange();
    const prefix = index => chars.slice(0, index).join('');
    const position = value => Math.min(inputWidth, measure(value));
    const from = prefix(start);
    return {
      ...bounds, count, countWidth, inputWidth,
      displayed: preedit ? from + preedit.text + chars.slice(end).join('') : query,
      selection: !preedit && start < end ? [position(from), position(prefix(end))] : null,
      underline: preedit ? [position(from), position(from + preedit.text)] : null,
      caret: position(preedit ? from + preedit.beforeCursor : prefix(caret)),
    };
  }

  paintFind(context, grid) {
    const {colors} = this;
    const {left, right, top, width, height, count, countWidth, inputWidth,
      displayed, selection, underline, caret} = this.findTextLayout(grid);
    if (width <= 0) return;
    const {focused} = this.find;
    const y = top + height / 2;
    fill(context, colors.header, left, top, width, height);
    context.strokeStyle = focused ? colors.focusBorder : colors.line;
    context.lineWidth = 1;
    context.strokeRect(left + .5, top + .5, width - 1, height - 1);
    type(context, 11);
    if (focused && selection) {
      const [from, to] = selection;
      fill(context, colors.selected, left + 10 + from, top + 5, to - from + 1, 17);
    }
    inputText(context, colors, displayed, 'Find', left + 10, y, inputWidth, focused ? selection : null);
    if (underline) {
      const [from, to] = underline;
      fill(context, colors.accent, left + 10 + from, top + 21, to - from, 1);
    }
    if (focused && !selection && inputWidth > 0) {
      fill(context, colors.accent, left + 10 + caret, top + 6, 1, 15);
    }
    context.textAlign = 'right';
    text(context, colors.muted, count, right - 59, y, countWidth);
    context.textAlign = 'left';
    for (const [offset, icon] of [[48, 'up'], [29, 'down'], [10, 'close']]) {
      if (right - offset >= left + 5) drawIcon(context, icon, right - offset, y, colors.muted);
    }
  }

  paint() {
    const {colors} = this;
    const {width, height} = this.size;
    const grid = this.layout();
    const {toolbar, top, right, bottom, xBar, yBar} = grid;
    const context = createCanvas(width, height).getContext('2d');
    this.rangeNow = this.range();
    fill(context, colors.surface, 0, 0, width, height);
    this.paintToolbar(context, grid);
    if (this.table.rowCount && top > toolbar) {
      this.paintHeader(context, grid);
      this.paintGrid(context, grid);
    } else if (!this.table.rowCount) {
      type(context);
      text(context, colors.muted, 'No rows', 12, toolbar + 18, width - 24);
    }
    this.paintTabs(context, grid);
    // The bars and the expanded cell lie over the content.
    paintThumb(context, yBar, true, right, this.drag?.type === 'bar' && !this.drag.horizontal, colors);
    paintThumb(context, xBar, false, bottom, this.drag?.type === 'bar' && this.drag.horizontal, colors);
    const card = this.table.rowCount ? this.peekBox(grid) : null;
    if (card) paintPeek(context, card, this.peek.scroll, colors);
    if (this.find.open) this.paintFind(context, grid);
    return context.getImageData(0, 0, width, height).data;
  }
}
