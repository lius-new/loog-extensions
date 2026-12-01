import {createCanvas} from '@napi-rs/canvas';
import {colors, fill, text, type} from './chrome.mjs';

const rowHeight = 26;
const columnWidth = 136;
const gutterWidth = 42;
const scrollbarSize = 10;
const clamp = (value, max) => Math.max(0, Math.min(value, max));
const matchLimit = 10_000;
const matchKey = (row, column) => `${row}:${column}`;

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

export function dimensionsText(rows, columns) {
  return `${rows.toLocaleString('zh-CN')} 行 × ${columns.toLocaleString('zh-CN')} 列`;
}

function scrollbar(start, length, content, offset) {
  const range = Math.max(0, content - length);
  const thumb = Math.min(length, Math.max(24, length * (length / Math.max(content, 1))));
  const travel = length - thumb;
  return {start, length, range, thumb, travel, offset: range ? travel * offset / range : 0};
}

export class TableView {
  constructor(table, size, {hasHeader = false, toolbarHeight = 0, tabsHeight = 0} = {}) {
    this.table = table;
    this.size = size;
    this.hasHeader = hasHeader;
    this.toolbarHeight = toolbarHeight;
    this.tabsHeight = tabsHeight;
    this.selected = null;
    this.x = 0;
    this.y = 0;
    this.drag = null;
    this.find = {open: false, focused: false, query: '', caret: 0, selected: false,
      items: [], keys: new Set(), current: -1, more: false};
  }

  layout() {
    const {width, height} = this.size;
    const tabs = Math.max(0, height - this.tabsHeight);
    const toolbar = Math.min(this.toolbarHeight, tabs);
    const top = Math.min(toolbar + rowHeight, tabs);
    const right = Math.max(0, width - scrollbarSize);
    const bottom = Math.max(top, tabs - scrollbarSize);
    const left = Math.min(gutterWidth, right);
    const visibleWidth = right - left;
    const visibleHeight = bottom - top;
    const headerRows = this.hasHeader && this.table.rowCount ? 1 : 0;
    const dataRows = this.table.rowCount - headerRows;
    const xBar = scrollbar(left, visibleWidth, this.table.columnCount * columnWidth, this.x);
    const yBar = scrollbar(top, visibleHeight, dataRows * rowHeight, this.y);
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
    const x = column * columnWidth;
    const y = (row - headerRows) * rowHeight;
    const left = Math.min(x, Math.max(this.x, x + columnWidth - visibleWidth));
    const top = row < headerRows ? this.y : Math.min(y, Math.max(this.y, y + rowHeight - visibleHeight));
    return this.scroll(left, top);
  }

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
    this.updateFind();
    return true;
  }

  findKey({key, ctrl, shift, alt, meta}) {
    const find = this.find;
    if (typeof key !== 'string') return false;
    if ((ctrl || meta) && !alt && key.toLowerCase() === 'f') {
      find.open = true;
      find.focused = true;
      find.selected = Boolean(find.query);
      this.updateFind();
      return true;
    }
    if (!find.open || alt) return false;
    if (ctrl || meta) {
      if (!find.focused || key.toLowerCase() !== 'a') return false;
      find.selected = Boolean(find.query);
      return true;
    }
    if (key === 'Escape') return this.closeFind();
    if (key === 'Enter' || (find.focused && ['ArrowUp', 'ArrowDown'].includes(key))) {
      this.nextMatch(shift || key === 'ArrowUp' ? -1 : 1);
      return true;
    }
    if (!find.focused) return false;
    const chars = Array.from(find.query);
    const caret = find.caret;
    const position = {Home: 0, End: chars.length, ArrowLeft: caret - 1, ArrowRight: caret + 1};
    if (Object.hasOwn(position, key)) {
      find.caret = clamp(position[key], chars.length);
      find.selected = false;
      return true;
    }
    const insert = Array.from(key).length === 1 && !/[\x00-\x1f\x7f]/.test(key);
    if (!insert && key !== 'Backspace' && key !== 'Delete') return false;
    if (find.selected) {
      chars.length = 0;
      find.caret = 0;
    }
    if (insert && chars.length < 128) chars.splice(find.caret++, 0, key);
    else if (key === 'Backspace' && find.caret > 0) chars.splice(--find.caret, 1);
    else if (key === 'Delete') chars.splice(find.caret, 1);
    find.query = chars.join('');
    find.selected = false;
    this.updateFind();
    return true;
  }

  handle(event) {
    if (event.kind === 'wheel' && Number.isFinite(event.x) && Number.isFinite(event.y)) {
      return this.scroll(this.x - event.x, this.y - event.y);
    }
    if (event.kind === 'key') {
      if (this.findKey(event)) return true;
      if (event.ctrl || event.alt || event.meta) return false;
      const page = Math.max(rowHeight, this.layout().visibleHeight - rowHeight);
      switch (event.key) {
        case 'ArrowLeft': return this.scroll(this.x - columnWidth, this.y);
        case 'ArrowRight': return this.scroll(this.x + columnWidth, this.y);
        case 'ArrowUp': return this.scroll(this.x, this.y - rowHeight);
        case 'ArrowDown': return this.scroll(this.x, this.y + rowHeight);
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

  findBounds(grid) {
    const right = this.size.width - 8;
    const top = grid.toolbar + 7;
    const left = Math.max(8, right - 272);
    return {left, right, top, width: right - left, height: 27};
  }

  findPointer(x, {right}) {
    const previous = right - 57;
    if (x >= right - 19) return this.closeFind();
    if (x >= right - 38) return this.nextMatch(1);
    if (x >= previous) return this.nextMatch(-1);
    this.find.focused = true;
    this.find.selected = false;
    this.find.caret = Array.from(this.find.query).length;
    return true;
  }

  pointer({x, y, phase, button}) {
    const grid = this.layout();
    if (phase === 'up') {
      this.drag = null;
      return false;
    }
    if (phase === 'down' && button === 'primary') {
      this.drag = null;
      if (this.find.open) {
        const bounds = this.findBounds(grid);
        if (x >= bounds.left && x < bounds.right && y >= bounds.top && y < bounds.top + bounds.height) {
          return this.findPointer(x, bounds);
        }
      }
      const blurFind = this.find.focused;
      this.find.focused = false;
      if (y >= grid.tabs) return (y < this.size.height && this.tabsPointer(x, grid)) || blurFind;
      if (y < grid.toolbar) return blurFind;
      const column = Math.floor((x - grid.left + this.x) / columnWidth);
      if (x >= grid.left && x < grid.right && column < this.table.columnCount) {
        if (y < grid.top) return this.headerPointer(column) || blurFind;
        if (y < grid.bottom) {
          const row = Math.floor((y - grid.top + this.y) / rowHeight) + grid.headerRows;
          if (row < this.table.rowCount) {
            this.selected = {row, column};
            return true;
          }
        }
      }
      const horizontal = y >= grid.bottom && x >= grid.left && x < grid.right;
      const vertical = x >= grid.right && y >= grid.top && y < grid.bottom;
      if (!horizontal && !vertical) return blurFind;
      const bar = horizontal ? grid.xBar : grid.yBar;
      const coordinate = horizontal ? x : y;
      if (!bar.travel || !bar.range) return blurFind;
      const relative = coordinate - bar.start - bar.offset;
      this.drag = {horizontal, grab: relative >= 0 && relative <= bar.thumb ? relative : bar.thumb / 2};
      return this.dragScroll(grid, x, y) || blurFind;
    }
    return phase === 'move' && this.drag ? this.dragScroll(grid, x, y) : false;
  }

  dragScroll(grid, x, y) {
    const {horizontal, grab} = this.drag;
    const bar = horizontal ? grid.xBar : grid.yBar;
    const offset = ((horizontal ? x : y) - bar.start - grab) / bar.travel * bar.range;
    return horizontal ? this.scroll(offset, this.y) : this.scroll(this.x, offset);
  }

  headerPointer() { return false; }
  tabsPointer() { return false; }
  paintToolbar() {}
  paintTabs() {}

  visibleColumns(grid) {
    return [Math.floor(this.x / columnWidth),
      Math.min(this.table.columnCount, Math.ceil((this.x + grid.visibleWidth) / columnWidth))];
  }

  paintCell(context, row, column, x, y, label, heading = false) {
    const current = this.find.items[this.find.current];
    const currentMatch = current?.row === row && current.column === column;
    const selected = this.selected?.row === row && this.selected.column === column && !heading;
    const found = this.find.keys.has(matchKey(row, column));
    if (found || selected) {
      const fillColor = currentMatch ? '#775628' : found ? '#493b26' : colors.selected;
      fill(context, fillColor, x + 1, y, columnWidth - 1, rowHeight - 1);
    }
    if (currentMatch || selected) {
      context.strokeStyle = currentMatch ? '#e1a94f' : colors.accent;
      context.lineWidth = 1;
      context.strokeRect(x + .5, y + .5, columnWidth - 1, rowHeight - 1);
    }
    const sortMark = heading && this.sortColumn === column ? (this.sortDirection === 1 ? '↑' : '↓') : '';
    const numeric = !heading && label.trim() !== '' && Number.isFinite(Number(label));
    context.textAlign = numeric ? 'right' : 'left';
    text(context, found ? '#ffe5af' : colors.text, label, numeric ? x + columnWidth - 9 : x + 9,
      y + rowHeight / 2, columnWidth - (sortMark ? 32 : 18));
    context.textAlign = 'left';
    if (sortMark) text(context, colors.accent, sortMark, x + columnWidth - 18, y + rowHeight / 2, 12);
  }

  paintHeader(context, grid) {
    const {toolbar, left, right, top, visibleWidth, headerRows} = grid;
    const [first, last] = this.visibleColumns(grid);
    const headings = headerRows ? this.table.rows(0, 1, first, last)[0] : [];
    fill(context, colors.header, 0, toolbar, right, top - toolbar);
    fill(context, colors.chrome, 0, toolbar, left, top - toolbar);
    if (headerRows) text(context, colors.muted, '#', 11, (toolbar + top) / 2, left - 13);
    context.save();
    context.beginPath();
    context.rect(left, toolbar, visibleWidth, top - toolbar);
    context.clip();
    type(context, 11, 600);
    for (let column = first; column < last; column++) {
      const x = left + column * columnWidth - this.x;
      fill(context, colors.grid, x, toolbar, 1, top - toolbar);
      if (headerRows) this.paintCell(context, 0, column, x, toolbar, headings[column - first] || columnLabel(column), true);
      else {
        const active = this.selected?.column === column;
        if (active) fill(context, colors.accentSurface, x + 1, toolbar, columnWidth - 1, top - toolbar);
        context.textAlign = 'center';
        text(context, active ? colors.accent : colors.muted, columnLabel(column), x + columnWidth / 2,
          (toolbar + top) / 2, columnWidth - 12);
      }
    }
    context.restore();
    fill(context, colors.line, 0, top - 1, right, 1);
  }

  paintGrid(context, grid) {
    const {left, right, top, visibleWidth, visibleHeight, headerRows} = grid;
    const [firstColumn, lastColumn] = this.visibleColumns(grid);
    const firstRow = Math.floor(this.y / rowHeight) + headerRows;
    const rowCount = Math.ceil((this.y + visibleHeight) / rowHeight) + headerRows - firstRow;
    const rows = this.table.rows(firstRow, rowCount, firstColumn, lastColumn);
    context.save();
    context.beginPath();
    context.rect(0, top, right, visibleHeight);
    context.clip();
    type(context, 11);
    for (let index = 0; index < rows.length; index++) {
      const row = firstRow + index;
      const y = top + (row - headerRows) * rowHeight - this.y;
      const active = this.selected?.row === row;
      fill(context, (row - headerRows) % 2 === 0 ? colors.surface : colors.row, 0, y, right, rowHeight);
      fill(context, active ? colors.accentSurface : colors.chrome, 0, y, left, rowHeight);
      fill(context, colors.grid, 0, y + rowHeight - 1, right, 1);
      context.textAlign = 'right';
      text(context, active ? colors.accent : colors.muted, (this.table.sourceRow?.(row) ?? row) + 1,
        left - 7, y + rowHeight / 2, left - 11);
    }
    context.textAlign = 'left';
    context.beginPath();
    context.rect(left, top, visibleWidth, visibleHeight);
    context.clip();
    for (let column = firstColumn; column < lastColumn; column++) {
      const x = left + column * columnWidth - this.x;
      fill(context, colors.grid, x, top, 1, visibleHeight);
      for (let index = 0; index < rows.length; index++) {
        const y = top + (firstRow + index - headerRows) * rowHeight - this.y;
        this.paintCell(context, firstRow + index, column, x, y, rows[index][column - firstColumn] ?? '');
      }
    }
    context.restore();
  }

  paintFind(context, grid) {
    const {left, right, top, width, height} = this.findBounds(grid);
    if (width <= 0) return;
    const {query, caret, current, items, more, focused, selected} = this.find;
    const y = top + height / 2;
    fill(context, colors.header, left, top, width, height);
    context.strokeStyle = focused ? '#353846' : colors.line;
    context.lineWidth = 1;
    context.strokeRect(left + .5, top + .5, width - 1, height - 1);
    type(context, 11);
    const count = query ? `${current + 1} / ${items.length}${more ? '+' : ''}` : '';
    const countWidth = count ? context.measureText(count).width + 8 : 0;
    const inputWidth = Math.max(0, width - 69 - countWidth);
    if (focused && selected) fill(context, colors.selected, left + 9, top + 5,
      Math.min(inputWidth + 1, context.measureText(query).width + 2), 17);
    text(context, query ? colors.text : colors.dim, query || 'Find', left + 10, y, inputWidth);
    if (focused && !selected && inputWidth > 0) {
      const cursor = Math.min(inputWidth, context.measureText(Array.from(query).slice(0, caret).join('')).width);
      fill(context, colors.accent, left + 10 + cursor, top + 6, 1, 15);
    }
    context.textAlign = 'right';
    text(context, colors.muted, count, right - 59, y, countWidth);
    context.textAlign = 'center';
    for (const [offset, mark] of [[48, '⌃'], [29, '⌄'], [10, '×']]) {
      if (right - offset >= left + 5) text(context, colors.muted, mark, right - offset, y, 15);
    }
    context.textAlign = 'left';
  }

  paint() {
    const {width, height} = this.size;
    const grid = this.layout();
    const {toolbar, tabs, left, right, top, bottom, visibleHeight, xBar, yBar} = grid;
    const context = createCanvas(width, height).getContext('2d');
    fill(context, colors.surface, 0, 0, width, height);
    this.paintToolbar(context, grid);
    if (this.table.rowCount && top > toolbar) {
      this.paintHeader(context, grid);
      this.paintGrid(context, grid);
    } else if (!this.table.rowCount) {
      type(context);
      text(context, colors.muted, 'No rows', 12, toolbar + 18, width - 24);
    }
    fill(context, colors.chrome, right, top, width - right, visibleHeight);
    fill(context, colors.chrome, 0, bottom, width, tabs - bottom);
    if (yBar.range && yBar.length) fill(context, colors.scrollbar, right + 3, top + yBar.offset, 4, yBar.thumb);
    if (xBar.range && xBar.length) fill(context, colors.scrollbar, left + xBar.offset, bottom + 3, xBar.thumb, 4);
    this.paintTabs(context, grid);
    if (this.find.open) this.paintFind(context, grid);
    return context.getImageData(0, 0, width, height).data;
  }
}
