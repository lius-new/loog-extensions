import {createCanvas} from '@napi-rs/canvas';

const rowHeight = 28;
const columnWidth = 168;
const gutterWidth = 58;
const scrollbarSize = 12;
const font = '"Segoe UI", "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", sans-serif';
const colors = {
  background: '#1e242d', toolbar: '#171c24', header: '#2a3546', headerText: '#e7efff',
  even: '#232b36', odd: '#1f2732', gutter: '#1a212b', grid: '#364254',
  text: '#e0e7f2', muted: '#aebdd0', accent: '#b6d2ff', thumb: '#576c86',
};
const clamp = (value, max) => Math.max(0, Math.min(value, max));

function columnLabel(index) {
  let label = '';
  for (let value = index + 1; value > 0; value = Math.floor((value - 1) / 26)) {
    label = String.fromCharCode(65 + (value - 1) % 26) + label;
  }
  return label;
}

function fill(context, color, x, y, width, height) {
  context.fillStyle = color;
  context.fillRect(x, y, width, height);
}

function text(context, color, value, x, y, width) {
  if (width <= 0) return;
  const label = String(value).replace(/\r\n|\r|\n/g, ' ↵ ').replace(/\t/g, ' ⇥ ');
  let display = label;
  if (context.measureText(label).width > width) {
    let lo = 0;
    let hi = label.length;
    while (lo < hi) {
      const middle = Math.ceil((lo + hi) / 2);
      if (context.measureText(label.slice(0, middle) + '…').width <= width) lo = middle;
      else hi = middle - 1;
    }
    display = label.slice(0, lo) + '…';
  }
  context.fillStyle = color;
  context.fillText(display, x, y, width);
}

function scrollbar(start, length, content, offset) {
  const range = Math.max(0, content - length);
  const thumb = Math.min(length, Math.max(24, length * (length / Math.max(content, 1))));
  const travel = length - thumb;
  return {start, length, range, thumb, travel, offset: range ? travel * offset / range : 0};
}

export class TableView {
  constructor(table, format, size) {
    this.table = table;
    this.format = format;
    this.size = size;
    this.hasHeader = true;
    this.x = 0;
    this.y = 0;
    this.drag = null;
  }

  layout() {
    const {width, height} = this.size;
    const toolbar = Math.min(42, height);
    const header = Math.min(32, height - toolbar);
    const right = Math.max(0, width - scrollbarSize);
    const bottom = Math.max(toolbar + header, height - scrollbarSize);
    const left = Math.min(gutterWidth, right);
    const top = toolbar + header;
    const visibleWidth = right - left;
    const visibleHeight = bottom - top;
    const headerRows = this.hasHeader && this.table.rowCount ? 1 : 0;
    const dataRows = this.table.rowCount - headerRows;
    const xBar = scrollbar(left, visibleWidth, this.table.columnCount * columnWidth, this.x);
    const yBar = scrollbar(top, visibleHeight, dataRows * rowHeight, this.y);
    const button = Math.min(168, Math.max(24, width - 16));
    return {toolbar, left, right, top, bottom, visibleWidth, visibleHeight,
      headerRows, dataRows, xBar, yBar, button, buttonLeft: Math.max(0, width - button - 8)};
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

  handle(event) {
    if (event.kind === 'wheel' && Number.isFinite(event.x) && Number.isFinite(event.y)) {
      return this.scroll(this.x - event.x, this.y - event.y);
    }
    if (event.kind === 'key' && !event.ctrl && !event.alt && !event.meta) {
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
    if (event.kind === 'pointer' && Number.isFinite(event.x) && Number.isFinite(event.y))
      return this.pointer(event);
    return false;
  }

  pointer({x, y, phase, button}) {
    const grid = this.layout();
    if (phase === 'up') {
      this.drag = null;
      return false;
    }
    if (phase === 'down' && button === 'primary') {
      this.drag = null;
      if (this.table.rowCount && x >= grid.buttonLeft && x < grid.buttonLeft + grid.button &&
          y >= 7 && y < grid.toolbar - 7) {
        this.hasHeader = !this.hasHeader;
        this.scroll(this.x, 0);
        return true;
      }
      const horizontal = y >= grid.bottom && x >= grid.left && x < grid.right;
      const vertical = x >= grid.right && y >= grid.top && y < grid.bottom;
      if (!horizontal && !vertical) return false;
      const bar = horizontal ? grid.xBar : grid.yBar;
      const coordinate = horizontal ? x : y;
      if (!bar.travel || !bar.range) return false;
      const relative = coordinate - bar.start - bar.offset;
      this.drag = {horizontal, grab: relative >= 0 && relative <= bar.thumb ? relative : bar.thumb / 2};
    }
    if (!this.drag) return false;
    const {horizontal, grab} = this.drag;
    const bar = horizontal ? grid.xBar : grid.yBar;
    const offset = ((horizontal ? x : y) - bar.start - grab) / bar.travel * bar.range;
    return horizontal ? this.scroll(offset, this.y) : this.scroll(this.x, offset);
  }

  paint() {
    const {width, height} = this.size;
    const {toolbar, left, right, top, bottom, visibleWidth, visibleHeight,
      headerRows, dataRows, xBar, yBar, button, buttonLeft} = this.layout();
    const context = createCanvas(width, height).getContext('2d');
    fill(context, colors.background, 0, 0, width, height);
    fill(context, colors.toolbar, 0, 0, width, toolbar);
    context.font = `13px ${font}`;
    context.textBaseline = 'middle';
    text(context, colors.text,
      `${this.format.toUpperCase()}  ·  ${dataRows.toLocaleString('en-US')} rows  ·  ${this.table.columnCount.toLocaleString('en-US')} columns`,
      12, toolbar / 2, buttonLeft - 22);
    if (this.table.rowCount && toolbar >= 26) {
      fill(context, colors.header, buttonLeft, 7, button, toolbar - 14);
      fill(context, this.hasHeader ? colors.accent : colors.thumb, buttonLeft + 8, Math.floor(toolbar / 2) - 4, 8, 8);
      text(context, colors.headerText, 'First row as headers', buttonLeft + 23, toolbar / 2, button - 29);
    }
    if (this.table.rowCount === 0) {
      text(context, colors.muted, 'No rows', 12, toolbar + 18, width - 24);
      return context.getImageData(0, 0, width, height).data;
    }

    const firstColumn = Math.floor(this.x / columnWidth);
    const lastColumn = Math.min(this.table.columnCount, Math.ceil((this.x + visibleWidth) / columnWidth));
    const firstRow = Math.floor(this.y / rowHeight);
    const rowCount = Math.ceil((this.y + visibleHeight) / rowHeight) - firstRow;
    const rows = this.table.rows(firstRow + headerRows, rowCount, firstColumn, lastColumn);
    const headings = headerRows ? this.table.rows(0, 1, firstColumn, lastColumn)[0] : [];
    fill(context, colors.header, 0, toolbar, right, top - toolbar);
    text(context, colors.muted, '#', 12, (toolbar + top) / 2, left - 14);
    context.save();
    context.beginPath();
    context.rect(left, toolbar, visibleWidth, top - toolbar);
    context.clip();
    for (let column = firstColumn; column < lastColumn; column++) {
      const x = left + column * columnWidth - this.x;
      fill(context, colors.grid, x, toolbar, 1, top - toolbar);
      text(context, colors.headerText, headings[column - firstColumn] || columnLabel(column),
        x + 10, (toolbar + top) / 2, columnWidth - 20);
    }
    context.restore();

    context.save();
    context.beginPath();
    context.rect(0, top, right, visibleHeight);
    context.clip();
    for (let index = 0; index < rows.length; index++) {
      const row = firstRow + index;
      const y = top + row * rowHeight - this.y;
      fill(context, row % 2 === 0 ? colors.even : colors.odd, 0, y, right, rowHeight);
      fill(context, colors.gutter, 0, y, left, rowHeight);
      fill(context, colors.grid, 0, y + rowHeight - 1, right, 1);
      text(context, colors.muted, row + 1, 9, y + rowHeight / 2, left - 14);
    }
    context.beginPath();
    context.rect(left, top, visibleWidth, visibleHeight);
    context.clip();
    for (let column = firstColumn; column < lastColumn; column++) {
      const x = left + column * columnWidth - this.x;
      fill(context, colors.grid, x, top, 1, visibleHeight);
      for (let index = 0; index < rows.length; index++) {
        const y = top + (firstRow + index) * rowHeight - this.y;
        text(context, colors.text, rows[index][column - firstColumn] ?? '',
          x + 10, y + rowHeight / 2, columnWidth - 20);
      }
    }
    context.restore();

    fill(context, colors.toolbar, right, top, width - right, visibleHeight);
    fill(context, colors.toolbar, 0, bottom, width, height - bottom);
    if (yBar.range && yBar.length) fill(context, colors.thumb, right + 3, top + yBar.offset, 6, yBar.thumb);
    if (xBar.range && xBar.length) fill(context, colors.thumb, left + xBar.offset, bottom + 3, xBar.thumb, 6);
    return context.getImageData(0, 0, width, height).data;
  }
}
