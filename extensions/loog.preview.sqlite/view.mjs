// The window of a SQLite preview: a navigator on the left, a header over the page, the page itself
// (the Overview as cards or a diagram, or a table as data or as its structure) and the record panel
// beside the table. It routes the keys and the pointer to the part they are for, and keeps the way back.
import {createCanvas, ImageData} from '@napi-rs/canvas';
import {colors as defaultColors, fill, text, type, withAlpha} from './chrome.mjs';
import {Diagram} from './diagram.mjs';
import {SqliteGrid} from './grid.mjs';
import {Header, headerHeight, Menu} from './header.mjs';
import {drawIcon} from './icons.mjs';
import {Navigator, navMax, navMin, navWidth} from './navigator.mjs';
import {Overview} from './overview.mjs';
import {RecordPanel} from './panel.mjs';
import {Schema} from './schema.mjs';
import {dimensionsText, readOnlyStatus} from './table-view.mjs';
import {countText, inside, number, sqliteColors} from './ui.mjs';

const noticeHeight = 28; // the bar that says a write-ahead log sits beside the file
const narrowBelow = 720; // a window narrower than this has no navigator and shows the panel as a sheet
const panelWidth = 320;
const minPage = 320; // the room the page keeps when the navigator is dragged wide
const dividerGrab = {before: 1, after: 4}; // the strip around the navigator's right edge that takes a drag
const countDelay = 30; // ms between two table counts
const noticeMs = 2500;
const flashMs = 1800; // how long a column stays lit after a press on it in the navigator

export class SqliteView {
  constructor(database, size, file = {name: '', size: 0}, colors = defaultColors) {
    this.size = size;
    this.database = database;
    this.overview = new Overview(database, file);
    this.navigator = new Navigator();
    this.navigator.file = {name: file.name, size: file.size, version: this.overview.facts.version};
    this.header = new Header();
    this.menu = new Menu();
    this.record = new RecordPanel(database);
    this.diagram = new Diagram(database, this.overview);
    this.schema = new Schema(database, this.overview);
    this.grid = new SqliteGrid(database, {width: 0, height: 0}, {
      record: row => this.openRecord(row),
      changed: () => this.closePanel(),
    });
    this.colors = colors;
    this.themeChanged();
    this.page = {t: null, ov: 'cards', sub: 'data'}; // t is the table or view shown; null is the Overview; ov is 'cards' or 'map'
    this.history = [];
    this.panelOpen = false;
    this.panelRow = null; // the row of the grid the panel was last opened for
    this.pointerAt = null;
    this.navWidth = navWidth; // dragged by the divider on the navigator's right edge
    this.dividerHover = false;
    this.dividerDrag = null; // {grab}: the pointer's distance from the edge when the press began
    this.notice = null;
    this.flashing = false; // a column is lit, in the grid and in the navigator
    this.flashAt = 0;
    this.copyText = null;
    this.pasteWanted = null;
    this.hostSupport = null;
    this.fit();
  }

  themeChanged() {
    this.uiColors = sqliteColors(this.colors);
    this.grid.colors = this.uiColors;
  }

  get host() {
    return this.hostSupport;
  }

  set host(value) {
    this.hostSupport = value;
    this.grid.host = value;
  }

  get objects() {
    return this.database.objects;
  }

  dispose() {
    this.database.close();
  }

  // ---- layout ----

  /** Where the parts are, for the window as it is now. */
  layout() {
    const {width, height} = this.size;
    const bar = this.overview.wal ? noticeHeight : 0;
    const narrow = width < narrowBelow;
    const table = this.page.t !== null && this.page.sub === 'data';
    const open = this.panelOpen && table;
    const sheet = open && narrow;
    const side = open && !narrow ? panelWidth : 0;
    // The navigator is as wide as it was dragged to, but leaves the page its minimum.
    const nav = narrow ? 0 : Math.max(navMin, Math.min(this.navWidth, navMax, width - side - minPage));
    const bodyHeight = Math.max(0, height - bar);
    const main = {x: nav, y: bar, width: Math.max(0, width - nav - side), height: bodyHeight};
    const content = {x: main.x, y: main.y + headerHeight, width: main.width, height: Math.max(0, main.height - headerHeight)};
    const sheetHeight = Math.round(bodyHeight * 0.56);
    return {
      narrow, bar,
      nav: {x: 0, y: bar, width: nav, height: bodyHeight},
      main, content,
      panel: sheet ? {x: main.x, y: height - sheetHeight, width: main.width, height: sheetHeight}
        : {x: main.x + main.width, y: bar, width: side, height: bodyHeight},
      showPanel: open, sheet,
    };
  }

  /** Gives the grid the room the page has, and returns the layout. */
  fit() {
    const layout = this.layout();
    const {width, height} = layout.content;
    if (this.grid.size.width !== width || this.grid.size.height !== height) this.grid.resize({width, height});
    return layout;
  }

  resize(size) {
    this.size = size;
    this.menu.close();
    this.fit();
  }

  /** The area a pointer position is in: 'panel', 'nav', 'header', 'content' or null. */
  regionAt(x, y, layout) {
    if (layout.showPanel && inside(layout.panel, x, y)) return 'panel';
    if (inside(layout.nav, x, y)) return 'nav';
    if (inside({x: layout.main.x, y: layout.main.y, width: layout.main.width, height: headerHeight}, x, y)) return 'header';
    if (inside(layout.content, x, y)) return 'content';
    return null;
  }

  local(event, box) {
    return {...event, x: event.x - box.x, y: event.y - box.y};
  }

  // ---- what is shown ----

  /** The page as the header and the navigator know it: the name of the table, or null for the Overview. */
  get current() {
    return this.page.t;
  }

  entries() {
    return this.overview.entries.map(entry => ({
      name: entry.name, type: entry.type, count: this.overview.rowsText(entry), details: () => this.overview.details(entry.name),
    }));
  }

  /** Lights a column's heading and its row in the navigator for a moment. */
  startFlash(table, column) {
    this.navigator.flash = {table, column};
    this.flashing = this.grid.flashColumn(column);
    this.flashAt = Date.now();
    if (!this.flashing) this.navigator.flash = null;
  }

  /** The milliseconds a lit column has left, or undefined when none is lit. */
  flashLeft() {
    return this.flashing ? Math.max(1, flashMs - (Date.now() - this.flashAt)) : undefined;
  }

  endFlash() {
    const was = this.flashing === true;
    this.flashing = false;
    this.navigator.flash = null;
    return this.grid.clearFlash() || was;
  }

  /** A press on a column in the navigator: its table at that column, lit. */
  showColumn(table, column) {
    if (this.page.t !== table || this.page.sub !== 'data') {
      this.history = [];
      this.open(table, {push: false});
    }
    this.startFlash(table, column);
    return true;
  }

  say(message) {
    this.notice = message;
  }

  /** The table that has been read whole says how many rows it has. */
  learnCount() {
    const {grid} = this;
    if (this.page.t !== null && grid.name === this.page.t && !grid.applied && grid.table.total !== undefined) {
      this.overview.setCount(grid.name, grid.table.total);
    }
  }

  snapshot() {
    return {t: this.page.t, ov: this.page.ov, sub: this.page.sub, grid: this.page.t === null ? null : this.grid.capture()};
  }

  /** Shows a table, or with `null` the Overview. Without `push` it does not become a step Back can return to. */
  open(name, {push = true, filter, sort} = {}) {
    if (push) this.history.push(this.snapshot());
    this.menu.close();
    this.endFlash();
    this.navigator.auto = name; // the table shown opens out in the navigator
    if (name === null) {
      if (this.page.t !== null) this.grid.leave();
      this.page = {...this.page, t: null};
      this.closePanel();
      return true;
    }
    this.page = {...this.page, t: name, sub: 'data'};
    this.closePanel();
    this.grid.show(name, {filter, sort});
    this.learnCount();
    this.fit();
    return true;
  }

  /** A press in the navigator: the history starts again from there. */
  navigate(name) {
    this.history = [];
    return this.open(name, {push: false});
  }

  back() {
    const snap = this.history.pop();
    if (!snap) return false;
    this.menu.close();
    this.endFlash();
    this.navigator.auto = snap.t;
    this.page = {t: snap.t, ov: snap.ov, sub: snap.sub};
    this.closePanel();
    if (snap.t !== null) {
      this.grid.show(snap.t, {filter: snap.grid.filter, sort: snap.grid.sort});
      this.fit();
      if (snap.grid.row) this.grid.selectRow(snap.grid.row);
      this.grid.scroll(this.grid.x, snap.grid.y);
    }
    return true;
  }

  // ---- the record panel ----

  /** Shows a row of the grid in the panel. */
  openRecord(row) {
    const record = this.page.t !== null && this.page.sub === 'data' ? this.grid.table.record?.(row) : null;
    if (!record) return false;
    this.record.open(this.grid.name, record, {row, grid: true});
    this.panelOpen = true;
    this.panelRow = row;
    this.fit();
    return true;
  }

  closePanel() {
    if (!this.panelOpen) return false;
    this.panelOpen = false;
    this.panelRow = null;
    this.fit();
    return true;
  }

  /** The panel follows the selection: another row of the grid starts its trail again. */
  syncPanel() {
    if (!this.panelOpen) return false;
    const row = this.grid.selectedRow();
    return row !== null && row !== this.panelRow && this.openRecord(row);
  }

  /** Shows a record in its table, selected, with the panel open on it. */
  showInTable(entry, push = true) {
    const {table, record} = entry;
    if (!this.objects.some(object => object.name === table)) return false;
    if (entry.grid && this.page.t === table && this.page.sub === 'data') {
      this.grid.selectRow(entry.row, true);
      return true;
    }
    let position;
    try {
      position = this.database.position(table, record);
    } catch (error) {
      this.say(error.message);
      return true;
    }
    if (position === null) {
      this.say('This row has no place of its own in the table.');
      return true;
    }
    // Position counts rows in the table's own order, so the table is shown without filter or sort.
    this.open(table, {push, filter: '', sort: null});
    this.grid.selectRow(position + 1, true);
    this.openRecord(position + 1);
    return true;
  }

  // ---- links ----

  /**
   * A link names a table and, in it, a row and a column: `table=orders&row=12&column=status`. The row is
   * the rowid, which does not change when the rows are sorted or filtered, so a table without rowids
   * (and a view) can be linked to only by its name and a column. A table or view the database does not
   * have, or a row or column the table does not have, is said, and the view shows what it could find.
   */
  goto(target) {
    const name = target.get('table');
    if (name === undefined) {
      this.say('链接没有指向这个数据库中的表');
      return true;
    }
    if (!this.objects.some(object => object.name === name)) {
      this.say('数据库中没有名为“' + name + '”的表');
      return true;
    }
    let rowid = null;
    if (target.has('row')) {
      const text = target.get('row');
      rowid = /^-?\d{1,19}$/.test(text) ? BigInt(text) : null;
      if (rowid === null || rowid < -(2n ** 63n) || rowid >= 2n ** 63n) {
        this.say('链接中的行号无法识别');
        return true;
      }
    }
    this.open(name, {filter: '', sort: null});
    const columns = this.grid.table.columns;
    let column = -1;
    if (target.has('column')) {
      column = columns.findIndex(item => item.name === target.get('column'));
      if (column < 0) this.say('表 ' + name + ' 没有列“' + target.get('column') + '”');
    }
    if (rowid === null) {
      if (column >= 0) {
        this.grid.selectColumns(column, column);
        this.grid.reveal(0, column);
      }
      return true;
    }
    if (!this.database.describe(name).rowid) {
      this.say('这个表没有行号，链接只能指向表或列');
    } else if (!this.database.hasRow(name, rowid)) {
      this.say('表 ' + name + ' 中没有行号为 ' + rowid + ' 的行');
    } else {
      const row = this.database.position(name, {rowid}) + 1;
      this.grid.selectRow(row, true);
      if (column >= 0) this.grid.selectCells(row, column);
      this.openRecord(row);
    }
    return true;
  }

  /** The table, and the row and column the selection is on, for a link to them. */
  location() {
    const {t, sub} = this.page;
    if (t === null) return null;
    const pairs = [['table', t]];
    if (sub !== 'data') return pairs;
    const sel = this.grid.sel;
    const row = this.grid.selectedRow();
    if (row !== null) {
      const key = [t, this.grid.applied, JSON.stringify(this.grid.sort), row].join('|');
      if (this.placeKey !== key) {
        this.placeKey = key;
        this.placeRow = this.grid.table.rowidOf(row);
      }
      if (this.placeRow !== null) pairs.push(['row', String(this.placeRow)]);
    }
    const single = sel && sel.anchor.column === sel.cursor.column && (sel.kind === 'columns' || (sel.kind === 'cells' && sel.anchor.row === sel.cursor.row));
    const name = single ? this.grid.table.columns[sel.cursor.column]?.name : undefined;
    if (name !== undefined) pairs.push(['column', name]);
    return pairs;
  }

  /** What the panel asked the view to do. */
  act(result) {
    const {action} = result;
    if (!action) return result.redraw;
    switch (action.type) {
      case 'close': return this.closePanel();
      case 'show': return this.showInTable(action.entry);
      case 'filter': return this.open(action.table, {filter: action.filter, sort: null});
    }
    return result.redraw;
  }

  // ---- the menus ----

  headerState(layout) {
    const {t, ov, sub} = this.page;
    const back = this.history.length ? this.history.at(-1).t ?? 'Overview' : null;
    if (t === null) {
      return {back, icon: 'database', name: this.overview.name || 'SQLite', count: '', narrow: layout.narrow, menu: false,
        switch: [{id: 'ov:cards', label: 'Cards'}, {id: 'ov:map', label: 'Diagram'}], selected: `ov:${ov}`};
    }
    const entry = this.overview.entry(t);
    let count = '';
    if (sub === 'data') {
      const shown = number(this.grid.table.total ?? 0);
      const whole = this.overview.rowsText(entry);
      // A view has no count of its own, and a table that was opened has just been counted.
      count = !this.grid.applied || !whole ? `${whole || shown} rows` : `${shown} of ${whole} rows`;
    }
    return {back, icon: entry.type === 'view' ? 'view' : 'table', name: t, count, narrow: layout.narrow, menu: true,
      switch: [{id: 'sub:data', label: 'Data'}, {id: 'sub:schema', label: 'Schema'}], selected: `sub:${sub}`};
  }

  showTablesMenu(layout) {
    const items = [{id: 'page:', label: 'Overview', selected: this.page.t === null}];
    for (const entry of this.overview.entries) {
      items.push({id: `page:${entry.name}`, label: entry.name, hint: this.overview.rowsText(entry), selected: this.page.t === entry.name});
    }
    this.menu.show('tables', items, {x: layout.main.x + 10, y: layout.main.y + headerHeight - 4, align: 'left'});
  }

  showMoreMenu(layout) {
    this.menu.show('more', [{id: 'copy-sql', label: 'Copy CREATE statement'}, {id: 'copy-tsv', label: 'Copy rows as TSV'}],
      {x: layout.main.x + layout.main.width - 10, y: layout.main.y + headerHeight - 4, align: 'right'});
  }

  runMenu(id) {
    this.menu.close();
    if (id.startsWith('page:')) return this.navigate(id.slice(5) || null);
    if (!this.host?.copy) {
      this.say('This window cannot copy.');
      return true;
    }
    if (id === 'copy-sql') {
      this.copyText = this.database.sql(this.page.t);
      this.say('已复制 CREATE 语句');
      return true;
    }
    if (id === 'copy-tsv') {
      this.grid.selectAll();
      this.grid.copySelection();
      return true;
    }
    return false;
  }

  runHeader(id, layout) {
    if (id === 'back') return this.back();
    if (id === 'title') {
      if (this.menu.kind === 'tables') return this.menu.close();
      this.menu.close();
      this.showTablesMenu(layout);
      return true;
    }
    if (id === 'more') {
      if (this.menu.kind === 'more') return this.menu.close();
      this.menu.close();
      this.showMoreMenu(layout);
      return true;
    }
    this.menu.close();
    if (id.startsWith('ov:')) {
      this.page = {...this.page, ov: id.slice(3)};
      return true;
    }
    if (id.startsWith('sub:')) {
      this.page = {...this.page, sub: id.slice(4)};
      if (this.page.sub === 'schema') {
        this.closePanel();
        this.schema.show(this.page.t);
      }
      this.fit();
      return true;
    }
    return false;
  }

  // ---- timers: the counts come one table at a time, and a message goes after a while ----

  wake() {
    const wanted = [this.grid.wake(), this.notice ? noticeMs : undefined, this.overview.pending > 0 ? countDelay : undefined,
      this.flashLeft(), this.navigator.tipWait(), this.onCards() ? this.overview.tipWait() : undefined]
      .filter(value => value !== undefined);
    return wanted.length ? Math.min(...wanted) : undefined;
  }

  tick() {
    let changed = this.grid.tick();
    if (this.notice) {
      this.notice = null;
      changed = true;
    }
    if (this.overview.countNext()) changed = true;
    if (this.flashing && this.flashLeft() <= 1 && this.endFlash()) changed = true;
    if (this.navigator.tipTick()) changed = true;
    if (this.onCards() && this.overview.tipTick()) changed = true;
    return changed;
  }

  /** Whether the Overview is showing its cards, whose names can be cut off. */
  onCards() {
    return this.page.t === null && this.page.ov === 'cards';
  }

  takeCopy() {
    const own = this.copyText;
    this.copyText = null;
    return this.grid.takeCopy() ?? own ?? undefined;
  }

  takePaste() {
    const own = this.pasteWanted;
    this.pasteWanted = null;
    return this.grid.takePaste() ?? own ?? undefined;
  }

  status() {
    const {t, sub, ov} = this.page;
    if (t === null) {
      const tables = this.objects.filter(object => object.type === 'table').length;
      const labels = ['概览', `${tables} 张表`];
      if (this.objects.length > tables) labels.push(`${this.objects.length - tables} 个视图`);
      if (ov === 'map') labels.push('关系图');
      return readOnlyStatus('SQLite', labels.join(' · '));
    }
    if (sub === 'schema') return readOnlyStatus('SQLite', `${t} · 结构${this.notice ? ' · ' + this.notice : ''}`);
    const labels = this.grid.labels(dimensionsText);
    if (this.notice) labels.push(this.notice);
    return readOnlyStatus('SQLite', labels.join(' · '));
  }

  // ---- text input: the filter box of the table ----

  textInput() {
    if (this.page.t === null || this.page.sub !== 'data') return null;
    const input = this.grid.textInput();
    if (!input) return null;
    const {content} = this.layout();
    return {...input, caret: {...input.caret, x: input.caret.x + content.x, y: input.caret.y + content.y}};
  }

  /** Whether a point is on the divider between the navigator and the page. */
  onDivider(x, y, layout) {
    return layout.nav.width > 0 && y >= layout.nav.y && y < layout.nav.y + layout.nav.height
      && x >= layout.nav.width - dividerGrab.before && x < layout.nav.width + dividerGrab.after;
  }

  cursorStyle() {
    if (this.dividerDrag || (this.dividerHover && !this.menu.open)) return 'resize-horizontal';
    return this.page.t !== null && this.page.sub === 'data' ? this.grid.cursorStyle() : 'default';
  }

  // ---- keys and the wheel ----

  handle(event) {
    if (event.kind === 'pointer' && Number.isFinite(event.x) && Number.isFinite(event.y)) return this.pointer(event);
    const layout = this.layout();
    if (event.kind === 'key' && !event.alt && event.key === 'Escape' && this.menu.open) return this.menu.close();
    if (event.kind === 'key' && event.alt && event.key === 'ArrowLeft') return this.back();
    const at = this.pointerAt;
    if (event.kind === 'wheel' && Number.isFinite(event.x) && Number.isFinite(event.y)) {
      const region = at ? this.regionAt(at.x, at.y, layout) : 'content';
      if (this.menu.open && this.menu.insideBox(this.size, at?.x ?? 0, at?.y ?? 0)) return this.menu.wheel(this.size, event.y);
      if (region === 'panel') return this.record.wheel(event.y, layout.panel);
      if (region === 'nav') return this.navigator.wheel(event.y, layout.nav, this.entries());
      if (region === 'header') return false;
    }
    return this.handlePage(event, layout);
  }

  handlePage(event, layout) {
    const {t, ov, sub} = this.page;
    const size = {width: layout.content.width, height: layout.content.height};
    if (t === null) {
      if (ov === 'map') {
        if (event.kind === 'key' && event.key === 'Escape' && this.diagram.clearSelection()) return true;
        const at = this.pointerAt ? {x: this.pointerAt.x - layout.content.x, y: this.pointerAt.y - layout.content.y} : null;
        return this.diagram.handle(event, size, at);
      }
      return this.overview.handle(event, size);
    }
    if (sub === 'schema') return this.schema.handle(event, size);
    // Escape closes the panel once nothing in the table is using it.
    if (event.kind === 'key' && event.key === 'Escape' && !event.alt && this.panelOpen && !this.grid.find.open
      && !this.grid.filter.focused && !this.grid.peekVisible()) return this.closePanel();
    const changed = this.grid.handle(event);
    this.learnCount();
    return this.syncPanel() || changed;
  }

  // ---- the pointer ----

  /** The owner of a press that is still going: whatever the pointer does next goes to it. */
  dragOwner() {
    if (this.record.drag) return 'panel';
    if (this.navigator.drag) return 'nav';
    if (this.grid.drag || this.overview.drag || this.diagram.drag || this.schema.drag) return 'content';
    return null;
  }

  /** What was hovered before is let go of, except in the area the pointer is in now. */
  clearHovers(region) {
    let changed = false;
    if (region !== 'header' && this.header.hover !== null) {
      this.header.hover = null;
      changed = true;
    }
    if (region !== 'nav' && this.navigator.hover !== undefined) {
      this.navigator.hover = undefined;
      changed = true;
    }
    if (region !== 'panel' && this.record.hover !== null) {
      this.record.hover = null;
      changed = true;
    }
    if (region !== 'content') {
      for (const part of [this.overview, this.schema, this.diagram]) {
        if (part.hover !== null) {
          part.hover = null;
          changed = true;
        }
      }
    }
    return changed;
  }

  pointer(event) {
    const {x, y, phase} = event;
    this.pointerAt = {x, y};
    const layout = this.layout();
    if (this.menu.open) {
      if (phase === 'move') return this.menu.move(this.size, x, y);
      if (phase === 'down') {
        const id = this.menu.hitAt(this.size, x, y);
        // The button that opened the menu closes it again; any other press elsewhere only closes it.
        if (id) return this.runMenu(id);
        const header = this.header.hitAt(this.header.layout(layout.main.width, this.headerState(layout)), x - layout.main.x, y - layout.main.y);
        if (!header || (header !== 'more' && header !== 'title')) {
          this.menu.close();
          return true;
        }
      } else return false;
    }
    if (this.dividerDrag) {
      if (phase === 'up') {
        this.dividerDrag = null;
        this.dividerHover = this.onDivider(x, y, layout);
      } else if (phase === 'move') this.navWidth = Math.max(navMin, Math.min(navMax, Math.round(x - this.dividerDrag.grab)));
      return true;
    }
    const onDivider = !this.dragOwner() && this.onDivider(x, y, layout);
    if (phase === 'move' && onDivider !== this.dividerHover) {
      this.dividerHover = onDivider;
      this.clearHovers(null);
      return true;
    }
    if (onDivider && phase === 'down' && event.button === 'primary') {
      this.dividerDrag = {grab: x - layout.nav.width};
      this.clearHovers(null);
      return true;
    }
    const region = this.dragOwner() ?? this.regionAt(x, y, layout);
    let changed = phase === 'move' ? this.clearHovers(region) : false;
    if (phase === 'down' && region !== 'content') changed = this.blurGrid() || changed;
    switch (region) {
      case 'nav': {
        const result = this.navigator.pointer(this.local(event, layout.nav), layout.nav, this.entries());
        if (result.page !== undefined) return this.navigate(result.page);
        if (result.column) return this.showColumn(result.column.table, result.column.name);
        return result.redraw || changed;
      }
      case 'header': {
        const state = this.headerState(layout);
        const box = {x: layout.main.x, y: layout.main.y};
        const id = this.header.hitAt(this.header.layout(layout.main.width, state), x - box.x, y - box.y);
        if (phase === 'move') {
          const moved = id !== this.header.hover;
          this.header.hover = id;
          return moved || changed;
        }
        if (phase === 'down' && event.button === 'primary' && id) return this.runHeader(id, layout);
        return changed;
      }
      case 'panel': {
        this.pointerAt = {x, y};
        return this.act(this.record.pointer(event, layout.panel)) || changed;
      }
      case 'content':
        return this.pointerContent(event, layout) || changed;
    }
    return changed;
  }

  /** The filter box and Find lose the keyboard when the press is elsewhere. */
  blurGrid() {
    const grid = this.grid;
    const had = grid.filter.blur() || grid.find.focused;
    grid.find.focused = false;
    grid.find.preedit = null;
    return Boolean(had);
  }

  pointerContent(event, layout) {
    const {t, ov, sub} = this.page;
    const box = layout.content;
    const local = this.local(event, box);
    const size = {width: box.width, height: box.height};
    if (t === null) {
      const result = ov === 'map' ? this.diagram.pointer(local, size) : this.overview.pointer(local, size);
      if (result.open !== undefined && result.open !== null) return this.open(result.open);
      return result.redraw;
    }
    if (sub === 'schema') {
      const result = this.schema.pointer(local, size);
      if (result.open) return this.open(result.open);
      return result.redraw;
    }
    const changed = this.grid.pointer(local);
    this.learnCount();
    return this.syncPanel() || changed;
  }

  // ---- drawing ----

  paint() {
    const {width, height} = this.size;
    const colors = this.uiColors;
    const layout = this.fit();
    const context = createCanvas(width, height).getContext('2d');
    fill(context, colors.surface, 0, 0, width, height);
    if (layout.bar) this.paintNotice(context, width, colors);
    if (layout.nav.width) {
      context.save();
      context.translate(layout.nav.x, layout.nav.y);
      this.navigator.paint(context, layout.nav, this.entries(), this.page.t, colors);
      context.restore();
    }
    context.save();
    context.translate(layout.main.x, layout.main.y);
    this.header.paint(context, layout.main.width, this.headerState(layout), colors);
    context.restore();
    this.paintPage(context, layout, colors);
    // Hovering only changes the cursor; the divider takes the accent colour while it is held.
    if (layout.nav.width && this.dividerDrag) fill(context, colors.accent, layout.nav.width - 1, layout.nav.y, 2, layout.nav.height);
    if (layout.showPanel) this.record.paint(context, layout.panel, colors);
    if (layout.sheet) fill(context, colors.line, layout.panel.x, layout.panel.y, layout.panel.width, 1);
    if (!this.menu.open && !this.dividerDrag) {
      if (layout.nav.width) this.navigator.paintTip(context, layout.nav, this.size, colors);
      if (this.onCards()) this.overview.paintTip(context, layout.content, this.size, colors);
    }
    this.menu.paint(context, this.size, colors);
    return context.getImageData(0, 0, width, height).data;
  }

  paintNotice(context, width, colors) {
    fill(context, withAlpha(colors.warning, .08), 0, 0, width, noticeHeight);
    fill(context, colors.line, 0, noticeHeight - 1, width, 1);
    drawIcon(context, 'warning', 20, noticeHeight / 2, colors.warning, 1.3, 0.95);
    type(context, 11);
    context.textAlign = 'left';
    text(context, colors.muted, `Showing the database file only. ${this.overview.name}-wal sits next to it and holds newer changes that are not included.`,
      36, noticeHeight / 2, width - 48);
  }

  paintPage(context, layout, colors) {
    const {t, ov, sub} = this.page;
    const box = layout.content;
    const size = {width: box.width, height: box.height};
    if (!box.width || !box.height) return;
    if (t !== null && sub === 'data') {
      const data = this.grid.paint();
      context.putImageData(new ImageData(new Uint8ClampedArray(data), box.width, box.height), box.x, box.y);
      return;
    }
    context.save();
    context.translate(box.x, box.y);
    context.beginPath();
    context.rect(0, 0, box.width, box.height);
    context.clip();
    if (t === null) (ov === 'map' ? this.diagram : this.overview).paint(context, size, colors);
    else this.schema.paint(context, size, colors);
    context.restore();
  }
}

export {countText};
