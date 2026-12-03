const checkpointInterval = 128;
const comma = ','.charCodeAt(0);
const tab = '\t'.charCodeAt(0);
const quote = '"'.charCodeAt(0);
const lineFeed = '\n'.charCodeAt(0);
const carriageReturn = '\r'.charCodeAt(0);
const sortLimit = 250_000;
const cellLimit = 1024; // characters of a cell the table draws
const expandedLimit = 20_000; // characters of a cell the expanded view wraps

export function encodingOf(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf-16le';
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return 'utf-16be';
  return 'utf-8';
}

export function decode(bytes, encoding = encodingOf(bytes)) {
  try {
    const text = new TextDecoder(encoding, {fatal: true}).decode(bytes);
    if (text.includes('\0')) throw new Error('Unexpected NUL character');
    return text;
  } catch (error) {
    // The table is still read into one string, which V8 caps at about half a gigabyte.
    // Say so rather than blaming the encoding.
    if (error.code === 'ERR_STRING_TOO_LONG' || error instanceof RangeError) throw new Error('The table preview cannot read a file this large yet.');
    throw new Error('Save the table as UTF-8 or UTF-16 with a byte-order mark to preview it.');
  }
}

function readRecord(text, start, delimiter, row, visit) {
  let cursor = start;
  let columns = 0;
  for (;;) {
    let first = cursor;
    let last;
    const quoted = text.charCodeAt(cursor) === quote;
    if (quoted) {
      first = ++cursor;
      for (;;) {
        last = text.indexOf('"', cursor);
        if (last < 0) throw new Error(`Unclosed quoted cell in row ${row + 1}.`);
        cursor = last + 1;
        if (text.charCodeAt(cursor) !== quote) break;
        cursor++;
      }
      // Permit padding after a closing quote without consuming a tab separator.
      while (text[cursor] === ' ' || (delimiter !== tab && text[cursor] === '\t')) cursor++;
    } else {
      while (cursor < text.length) {
        const char = text.charCodeAt(cursor);
        if (char === delimiter || char === lineFeed || char === carriageReturn) break;
        cursor++;
      }
      last = cursor;
    }
    visit?.(columns, first, last, quoted);
    columns++;
    const next = text.charCodeAt(cursor);
    if (next === delimiter) {
      cursor++;
      continue;
    }
    if (next === carriageReturn) cursor += text.charCodeAt(cursor + 1) === lineFeed ? 2 : 1;
    else if (next === lineFeed) cursor++;
    else if (cursor < text.length) throw new Error(`Unexpected text after a quoted cell in row ${row + 1}.`);
    return {next: cursor, columns};
  }
}

// Keep the source and sparse record offsets. Only visible cells materialize strings.
export class DelimitedTable {
  constructor(text, format) {
    this.text = text;
    this.delimiter = format === 'tsv' ? tab : comma;
    this.checkpoints = [];
    this.order = null;
    this.rowCount = 0;
    this.columnCount = 0;
    let offset = 0;
    while (offset < text.length) {
      if (this.rowCount % checkpointInterval === 0) this.checkpoints.push(offset);
      const record = readRecord(text, offset, this.delimiter, this.rowCount);
      this.columnCount = Math.max(this.columnCount, record.columns);
      offset = record.next;
      this.rowCount++;
    }
  }

  /** The cells of some rows, each cut to `limit` characters (what the table draws, by default). */
  rows(firstRow, count, firstColumn, lastColumn, limit = cellLimit) {
    if (firstRow >= this.rowCount || count <= 0) return [];
    const end = Math.min(firstRow + count, this.rowCount);
    if (this.order) {
      const visible = [];
      for (let row = firstRow; row < end; row++) {
        const entry = row === 0 ? {offset: 0, row} : this.order[row - 1];
        visible.push(this.readCells(entry.offset, entry.row, firstColumn, lastColumn, limit).cells);
      }
      return visible;
    }
    const block = Math.floor(firstRow / checkpointInterval);
    let row = block * checkpointInterval;
    let offset = this.checkpoints[block];
    const visible = [];
    for (; row < end; row++) {
      if (row < firstRow) offset = readRecord(this.text, offset, this.delimiter, row).next;
      else {
        const {cells, next} = this.readCells(offset, row, firstColumn, lastColumn, limit);
        visible.push(cells);
        offset = next;
      }
    }
    return visible;
  }

  readCells(offset, row, firstColumn, lastColumn, limit = cellLimit) {
    const cells = [];
    const {next} = readRecord(this.text, offset, this.delimiter, row, (column, first, last, quoted) => {
      if (column < firstColumn || column >= lastColumn) return;
      // Bound text shaping for oversized fields. The record index tracks their full length.
      const value = this.text.slice(first, Math.min(last, first + limit));
      cells.push((quoted ? value.replaceAll('""', '"') : value) + (last - first > limit ? '…' : ''));
    });
    return {cells, next};
  }

  /** One cell with far more of a long text than the table draws, for the expanded view. */
  cellText(row, column) {
    if (row < 0 || row >= this.rowCount) return '';
    let offset;
    if (this.order && row > 0) offset = this.order[row - 1].offset;
    else {
      const block = Math.floor(row / checkpointInterval);
      offset = this.checkpoints[block];
      for (let at = block * checkpointInterval; at < row; at++) offset = readRecord(this.text, offset, this.delimiter, at).next;
    }
    return this.readCells(offset, row, column, column + 1, expandedLimit).cells[0] ?? '';
  }

  /** Whether the headings can sort the rows. */
  get sortable() {
    return this.rowCount >= 3 && this.rowCount - 1 <= sortLimit;
  }

  sourceRow(row) {
    return this.order?.[row - 1]?.row ?? row;
  }

  sort(column, direction) {
    if (!this.sortable) return false;
    const order = [];
    let offset = readRecord(this.text, 0, this.delimiter, 0).next;
    for (let row = 1; row < this.rowCount; row++) {
      const {cells, next} = this.readCells(offset, row, column, column + 1);
      const value = cells[0] ?? '';
      const numeric = value.trim() ? Number(value) : NaN;
      order.push({row, offset, value, numeric, isNumber: Number.isFinite(numeric)});
      offset = next;
    }
    const collator = new Intl.Collator(undefined, {numeric: true, sensitivity: 'base'});
    order.sort((a, b) => {
      const comparison = a.isNumber !== b.isNumber ? Number(b.isNumber) - Number(a.isNumber)
        : a.isNumber ? a.numeric - b.numeric : collator.compare(a.value, b.value);
      return direction * comparison || a.row - b.row;
    });
    this.order = order.map(({row, offset}) => ({row, offset}));
    return true;
  }

  *find(query, limit = Infinity) {
    let offset = 0;
    let matches = 0;
    for (let row = 0; row < this.rowCount && matches < limit; row++) {
      const sourceRow = this.sourceRow(row);
      const start = this.order?.[row - 1]?.offset ?? offset;
      const columns = [];
      offset = readRecord(this.text, start, this.delimiter, sourceRow, (column, first, last, quoted) => {
        if (matches >= limit) return;
        const raw = this.text.slice(first, last);
        const value = quoted ? raw.replaceAll('""', '"') : raw;
        if (value.toLowerCase().includes(query)) {
          columns.push(column);
          matches++;
        }
      }).next;
      for (const column of columns) yield {row, column};
    }
  }
}
