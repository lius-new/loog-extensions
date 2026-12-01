const checkpointInterval = 128;
const comma = ','.charCodeAt(0);
const tab = '\t'.charCodeAt(0);
const quote = '"'.charCodeAt(0);
const lineFeed = '\n'.charCodeAt(0);
const carriageReturn = '\r'.charCodeAt(0);

export function decode(bytes) {
  let encoding = 'utf-8';
  if (bytes[0] === 0xff && bytes[1] === 0xfe) encoding = 'utf-16le';
  if (bytes[0] === 0xfe && bytes[1] === 0xff) encoding = 'utf-16be';
  try {
    const text = new TextDecoder(encoding, {fatal: true}).decode(bytes);
    if (text.includes('\0')) throw new Error('Unexpected NUL character');
    return text;
  } catch {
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

  rows(firstRow, count, firstColumn, lastColumn) {
    if (firstRow >= this.rowCount || count <= 0) return [];
    const block = Math.floor(firstRow / checkpointInterval);
    let row = block * checkpointInterval;
    let offset = this.checkpoints[block];
    const end = Math.min(firstRow + count, this.rowCount);
    const visible = [];
    for (; row < end; row++) {
      const cells = [];
      const collect = row < firstRow ? undefined : (column, first, last, quoted) => {
        if (column < firstColumn || column >= lastColumn) return;
        // Bound text shaping for oversized fields. The record index tracks their full length.
        const value = this.text.slice(first, Math.min(last, first + 1024));
        cells.push((quoted ? value.replaceAll('""', '"') : value) + (last - first > 1024 ? '…' : ''));
      };
      offset = readRecord(this.text, offset, this.delimiter, row, collect).next;
      if (collect) visible.push(cells);
    }
    return visible;
  }
}
