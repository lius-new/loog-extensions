// Column widths of a table: fitted to the content when the table opens, changed by dragging
// a header border, and turned into positions for drawing and hit testing. Widths are kept
// at 100% zoom; `scale` turns them into what is on screen.
import {type} from './chrome.mjs';

export const DEFAULT_WIDTH = 136;
export const MIN_WIDTH = 40;
export const MAX_WIDTH = 1200;
const fitMin = 64;
const fitMax = 320;
const padding = 18; // 9 px on each side of the text
const sortRoom = 26; // the sort icon's button at the end of a heading
const sampleRows = 100;
const sampleColumns = 512; // later columns keep the default width
const sampleChars = 64; // a long text only needs to be as wide as the limit

export class Columns {
  constructor(count, width = DEFAULT_WIDTH) {
    this.widths = new Float32Array(count).fill(width);
    this.offsets = null;
    this.scale = 1;
  }

  get count() {
    return this.widths.length;
  }

  /** Where a column starts on screen, counted from the first one. */
  left(index) {
    return Math.round(this.positions()[Math.min(index, this.count)] * this.scale);
  }

  width(index) {
    return index < 0 || index >= this.count ? Math.round(DEFAULT_WIDTH * this.scale) : this.left(index + 1) - this.left(index);
  }

  get total() {
    return this.left(this.count);
  }

  /** Sets the width a column has on screen. */
  set(index, shown) {
    const next = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, Math.round(shown / this.scale)));
    if (index < 0 || index >= this.count || next === this.widths[index]) return false;
    this.widths[index] = next;
    this.offsets = null;
    return true;
  }

  /** The column at a distance from the start on screen; the last one for a distance past the end. */
  indexAt(x) {
    const offsets = this.positions();
    const at = x / this.scale;
    let low = 0;
    let high = Math.max(0, this.count - 1);
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (offsets[middle] <= at) low = middle;
      else high = middle - 1;
    }
    return low;
  }

  positions() {
    if (!this.offsets) {
      this.offsets = new Float64Array(this.count + 1);
      for (let index = 0; index < this.count; index++) this.offsets[index + 1] = this.offsets[index] + this.widths[index];
    }
    return this.offsets;
  }
}

/** The widest of the texts, as a column width. `heading` texts are bold and make room for the sort icon. */
function wanted(context, values, heading, sortable) {
  let widest = 0;
  for (const value of values) {
    if (!value) continue;
    widest = Math.max(widest, context.measureText(String(value).slice(0, sampleChars).replace(/[\r\n\t]+/g, ' ')).width);
  }
  return widest + padding + (heading && sortable ? sortRoom : 0);
}

/** Fits every column to a sample of the first rows and the heading. */
export function fitColumns(table, context, {hasHeader, sortable}) {
  const columns = new Columns(table.columnCount);
  const count = Math.min(table.columnCount, sampleColumns);
  if (!count || !table.rowCount) return columns;
  const rows = table.rows(0, Math.min(table.rowCount, sampleRows + 1), 0, count);
  for (let column = 0; column < count; column++) {
    type(context, 11);
    let width = wanted(context, rows.slice(hasHeader ? 1 : 0).map(row => row[column]), false, false);
    if (hasHeader) {
      type(context, 11, 600);
      width = Math.max(width, wanted(context, [rows[0]?.[column]], true, sortable));
    }
    columns.widths[column] = Math.max(fitMin, Math.min(fitMax, Math.ceil(width)));
  }
  columns.offsets = null;
  return columns;
}

/** The width at 100% that fits one column to the heading and the rows from `firstRow`, as far as `count`. */
export function fitColumn(table, context, column, {hasHeader, sortable, firstRow, count}) {
  const rows = table.rows(firstRow, count, column, column + 1);
  type(context, 11);
  let width = wanted(context, rows.map(row => row[0]), false, false);
  if (hasHeader) {
    type(context, 11, 600);
    width = Math.max(width, wanted(context, [table.rows(0, 1, column, column + 1)[0]?.[0]], true, sortable));
  }
  return Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, Math.ceil(width)));
}
