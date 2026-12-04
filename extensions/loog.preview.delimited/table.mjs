const checkpointInterval = 128;
const chunkSize = 256 * 1024;
const comma = ','.charCodeAt(0);
const tab = '\t'.charCodeAt(0);
const quote = '"'.charCodeAt(0);
const lineFeed = '\n'.charCodeAt(0);
const carriageReturn = '\r'.charCodeAt(0);
const sortLimit = 250_000;
const blockScanLimit = 1 << 20; // code units of a block Find reads whole to rule it out
const cellLimit = 1024; // characters of a cell the table draws
const expandedLimit = 20_000; // characters of a cell the expanded view wraps
const encodingError = 'Save the table as UTF-8 or UTF-16 with a byte-order mark to preview it.';

function encodingOf(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf-16le';
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return 'utf-16be';
  return 'utf-8';
}

// The delimiters and quotes are ASCII. Scan UTF-8 as bytes and UTF-16 as code units so
// record offsets always point into the file. Decode cell text only when a caller needs it.
class FileText {
  constructor(source) {
    this.source = source;
    this.chunks = new Map();
    const first = source.read(0, chunkSize);
    this.encoding = encodingOf(first);
    this.unitSize = this.encoding === 'utf-8' ? 1 : 2;
    if (source.length % this.unitSize) throw new Error(encodingError);
    this.length = source.length / this.unitSize;
    this.start = this.unitSize === 2 ? 1
      : first[0] === 0xef && first[1] === 0xbb && first[2] === 0xbf ? 3 : 0;
    this.validator = new TextDecoder(this.encoding, {fatal: true});
    this.current = this.store(0, first);
  }

  validate(bytes, stream) {
    let decoded;
    try {
      decoded = this.validator.decode(bytes, {stream});
    } catch {
      throw new Error(encodingError);
    }
    if (decoded.includes('\0')) throw new Error(encodingError);
  }

  finishIndex() {
    this.validate(undefined, false);
    this.validator = null;
  }

  store(start, bytes) {
    if (this.validator) this.validate(bytes, true);
    const units = this.encoding === 'utf-16be' ? Buffer.from(bytes).swap16() : bytes;
    const text = units.toString(this.unitSize === 1 ? 'latin1' : 'utf16le');
    const chunk = {start, end: start + text.length, bytes, text};
    if (this.chunks.size === 4) this.chunks.delete(this.chunks.keys().next().value);
    this.chunks.set(start, chunk);
    return chunk;
  }

  chunkAt(offset) {
    if (offset >= this.current.start && offset < this.current.end) return this.current;
    const byte = offset * this.unitSize;
    const begin = byte - byte % chunkSize;
    const start = begin / this.unitSize;
    this.current = this.chunks.get(start) ?? this.store(start, this.source.read(begin, chunkSize));
    return this.current;
  }

  codeAt(offset) {
    if (offset >= this.length) return NaN;
    const chunk = this.chunkAt(offset);
    return chunk.text.charCodeAt(offset - chunk.start);
  }

  next(offset, pattern) {
    while (offset < this.length) {
      const chunk = this.chunkAt(offset);
      pattern.lastIndex = offset - chunk.start;
      if (pattern.test(chunk.text)) return chunk.start + pattern.lastIndex - 1;
      offset = chunk.end;
    }
    return this.length;
  }

  /** The code units from `first` to `last` as they lie in the file: bytes as Latin-1 for UTF-8. */
  raw(first, last) {
    let text = '';
    while (first < last) {
      const chunk = this.chunkAt(first);
      const end = Math.min(last, chunk.end);
      text += chunk.text.slice(first - chunk.start, end - chunk.start);
      first = end;
    }
    return text;
  }

  *strings(first, last) {
    const decoder = new TextDecoder(this.encoding, {fatal: true, ignoreBOM: true});
    while (first < last) {
      const chunk = this.chunkAt(first);
      const end = Math.min(last, chunk.end);
      const bytes = chunk.bytes.subarray((first - chunk.start) * this.unitSize, (end - chunk.start) * this.unitSize);
      yield decoder.decode(bytes, {stream: end < last});
      first = end;
    }
  }
}

const quotedEnd = /"/g;

function readRecord(text, start, delimiter, fieldEnd, row, visit) {
  let cursor = start;
  let columns = 0;
  for (;;) {
    let first = cursor;
    let last;
    const quoted = text.codeAt(cursor) === quote;
    if (quoted) {
      first = ++cursor;
      for (;;) {
        last = text.next(cursor, quotedEnd);
        if (last === text.length) throw new Error(`Unclosed quoted cell in row ${row + 1}.`);
        cursor = last + 1;
        if (text.codeAt(cursor) !== quote) break;
        cursor++;
      }
      // Permit padding after a closing quote without consuming a tab separator.
      let char = text.codeAt(cursor);
      while (char === 32 || (delimiter !== tab && char === tab)) char = text.codeAt(++cursor);
    } else {
      last = cursor = text.next(cursor, fieldEnd);
    }
    visit?.(columns, first, last, quoted);
    columns++;
    const next = text.codeAt(cursor);
    if (next === delimiter) {
      cursor++;
      continue;
    }
    if (next === carriageReturn) cursor += text.codeAt(cursor + 1) === lineFeed ? 2 : 1;
    else if (next === lineFeed) cursor++;
    else if (cursor < text.length) throw new Error(`Unexpected text after a quoted cell in row ${row + 1}.`);
    return {next: cursor, columns};
  }
}

function cellPrefix(strings, quoted, limit) {
  let text = '';
  let clipped = false;
  for (const part of strings) {
    const remaining = limit - text.length;
    text += part.slice(0, remaining);
    if (part.length > remaining) {
      clipped = true;
      break;
    }
  }
  return (quoted ? text.replaceAll('""', '"') : text) + (clipped ? '…' : '');
}

function* unquote(strings) {
  let carry = '';
  for (const part of strings) {
    const text = carry + part;
    let last = text.length;
    while (text[last - 1] === '"') last--;
    carry = (text.length - last) % 2 ? '"' : '';
    yield text.slice(0, text.length - carry.length).replaceAll('""', '"');
  }
}

function searchTail(tail, text, query) {
  if (tail === null) return null;
  const value = tail + text;
  return value.includes(query) ? null : value.slice(Math.max(0, value.length - query.length + 1));
}

function matchesCell(strings, quoted, query) {
  if (!query) return true;
  const parts = quoted ? unquote(strings) : strings;
  const first = parts.next().value ?? '';
  const second = parts.next();
  if (second.done) return first.toLowerCase().includes(query);

  // Retain the overlap needed to find a match across chunks. A trailing Greek sigma can
  // lowercase differently depending on the next cased letter. Track both results until
  // the next non-ignorable character determines which one applies.
  let tail = '';
  let alternate;
  let previousCased = false;
  let text = first;
  let nextPart = second;
  for (;;) {
    const next = text.match(/[^\p{Case_Ignorable}]/u)?.[0];
    if (next !== undefined && alternate !== undefined) {
      if (/\p{Cased}/u.test(next)) tail = alternate;
      alternate = undefined;
    }
    const context = previousCased ? 'A' : '';
    const lower = (context + text).toLowerCase().slice(context.length);
    const last = text.match(/([^\p{Case_Ignorable}])\p{Case_Ignorable}*$/u)?.[1];
    if (last === undefined && alternate !== undefined) {
      alternate = searchTail(alternate, lower, query);
    } else if (last === 'Σ') {
      const followed = (context + text + 'A').toLowerCase().slice(context.length, -1);
      if (followed !== lower) alternate = searchTail(tail, followed, query);
    }
    tail = searchTail(tail, lower, query);
    if (last !== undefined) previousCased = /\p{Cased}/u.test(last);
    if (tail === null && (alternate === undefined || alternate === null)) return true;
    if (nextPart.done) return tail === null;
    text = nextPart.value;
    nextPart = parts.next();
  }
}

// Keep a few file chunks and sparse record offsets. Only requested cells materialize strings.
export class DelimitedTable {
  constructor(source, format) {
    const text = this.text = new FileText(source);
    this.encoding = text.encoding;
    this.delimiter = format === 'tsv' ? tab : comma;
    this.fieldEnd = format === 'tsv' ? /[\t\r\n]/g : /[,\r\n]/g;
    this.checkpoints = [];
    this.order = null;
    this.rowCount = 0;
    this.columnCount = 0;
    let offset = text.start;
    while (offset < text.length) {
      if (this.rowCount % checkpointInterval === 0) this.checkpoints.push(offset);
      const record = this.readRecord(offset, this.rowCount);
      this.columnCount = Math.max(this.columnCount, record.columns);
      offset = record.next;
      this.rowCount++;
    }
    text.finishIndex();
  }

  readRecord(offset, row, visit) {
    return readRecord(this.text, offset, this.delimiter, this.fieldEnd, row, visit);
  }

  /** The cells of some rows, each cut to `limit` characters (what the table draws, by default). */
  rows(firstRow, count, firstColumn, lastColumn, limit = cellLimit) {
    if (firstRow >= this.rowCount || count <= 0) return [];
    const end = Math.min(firstRow + count, this.rowCount);
    if (this.order) {
      const visible = [];
      for (let row = firstRow; row < end; row++) {
        const entry = row === 0 ? {offset: this.text.start, row} : this.order[row - 1];
        visible.push(this.readCells(entry.offset, entry.row, firstColumn, lastColumn, limit).cells);
      }
      return visible;
    }
    const block = Math.floor(firstRow / checkpointInterval);
    let row = block * checkpointInterval;
    let offset = this.checkpoints[block];
    const visible = [];
    for (; row < end; row++) {
      if (row < firstRow) offset = this.readRecord(offset, row).next;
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
    const {next} = this.readRecord(offset, row, (column, first, last, quoted) => {
      if (column < firstColumn || column >= lastColumn) return;
      // Bound text shaping for oversized fields. The record index tracks their full length.
      cells.push(cellPrefix(this.text.strings(first, last), quoted, limit));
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
      for (let at = block * checkpointInterval; at < row; at++) offset = this.readRecord(offset, at).next;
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
    let offset = this.readRecord(this.text.start, 0).next;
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

  /**
   * Whether a block of rows can hold a cell that matches `query`, judged from the text as it
   * lies in the file. Only an ASCII query without a quote is judged: its match is then one run
   * of the raw text, since a quoted cell shows its text unchanged apart from doubled quotes.
   * The two characters that lowercase to ASCII, U+212A (k) and U+0130 (i), are not ASCII in
   * the raw text, so a block with any non-ASCII text is kept for a query that has k or i.
   */
  blockMayMatch(block, query) {
    const first = this.checkpoints[block];
    const last = this.checkpoints[block + 1] ?? this.text.length;
    if (last - first > blockScanLimit) return true;
    const raw = this.text.raw(first, last);
    if (raw.toLowerCase().includes(query)) return true;
    return /[ki]/.test(query) && /[^\x00-\x7f]/.test(raw);
  }

  *find(query, limit = Infinity) {
    let offset = this.text.start;
    let matches = 0;
    const byBlock = !this.order && /^[\x00-\x7f]+$/.test(query) && !query.includes('"');
    for (let row = 0; row < this.rowCount && matches < limit; row++) {
      if (byBlock && row % checkpointInterval === 0) {
        const block = row / checkpointInterval;
        if (!this.blockMayMatch(block, query)) {
          row += checkpointInterval - 1;
          offset = this.checkpoints[block + 1] ?? this.text.length;
          continue;
        }
      }
      const sourceRow = this.sourceRow(row);
      const start = this.order?.[row - 1]?.offset ?? offset;
      const columns = [];
      offset = this.readRecord(start, sourceRow, (column, first, last, quoted) => {
        if (matches >= limit) return;
        if (matchesCell(this.text.strings(first, last), quoted, query)) {
          columns.push(column);
          matches++;
        }
      }).next;
      for (const column of columns) yield {row, column};
    }
  }
}
