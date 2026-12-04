import {SSF} from 'xlsx';
import {inflateEntry, SpoolWriter} from './spool.mjs';

// A worksheet is read where it lies. Opening it writes the XML out once (see `Spool`) and notes
// where every 128th row starts. What is on screen is parsed from those rows on demand, so the
// memory a sheet takes does not grow with its size.

const EMPTY = Buffer.alloc(0);
const blockRows = 128;
const blockShift = 7;
const maxBlocks = 6;
const readSize = 256 * 1024;
const maxFormatted = 50_000;
const maxStrings = 4096;

const isSeparator = byte => byte === 0x20 || byte === 0x3e || byte === 0x2f || byte === 0x09 || byte === 0x0a || byte === 0x0d;

const entities = {lt: '<', gt: '>', amp: '&', quot: '"', apos: "'"};
function character(code) {
  try {
    return String.fromCodePoint(code);
  } catch {
    return '';
  }
}

/** The text of an XML value: entities, and the `_x000D_` escapes of a character XML cannot hold. */
export function unescapeXml(text) {
  if (!text.includes('&') && !text.includes('_x')) return text;
  return text
    .replace(/&(?:#x([0-9a-fA-F]+)|#(\d+)|(lt|gt|amp|quot|apos));/g,
      (_, hex, decimal, name) => hex ? character(parseInt(hex, 16)) : decimal ? character(+decimal) : entities[name])
    .replace(/_x([0-9A-Fa-f]{4})_/g, (_, code) => String.fromCharCode(parseInt(code, 16)));
}

/** The text of a shared or inline string: plain, or the runs of rich text without phonetic guides. */
export function stringText(xml) {
  const plain = xml.replace(/<(?:\w+:)?rPh\b[\s\S]*?<\/(?:\w+:)?rPh>/g, '');
  let text = '';
  for (const match of plain.matchAll(/<(?:\w+:)?t\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?t>)/g)) text += match[1] ?? '';
  return unescapeXml(text);
}

function columnIndex(letters) {
  let index = 0;
  for (let i = 0; i < letters.length; i++) index = index * 26 + letters.charCodeAt(i) - 64;
  return index - 1;
}

function columnName(index) {
  let name = '';
  for (let number = index + 1; number > 0; number = Math.floor((number - 1) / 26)) name = String.fromCharCode(65 + (number - 1) % 26) + name;
  return name;
}

const maxColumn = 16_383;
const maxRow = 1_048_576;
const referencePattern = new RegExp([
  '"(?:[^"]|"")*"', // a string
  "'(?:[^']|'')*'", // a sheet name
  '(?<![\\w.$])(?<cp>\\$?)(?<cl>[A-Z]{1,3})(?<rp>\\$?)(?<rd>\\d{1,7})(?![\\w(])', // a cell
  '(?<![\\w.$])(?<ap>\\$?)(?<al>[A-Z]{1,3}):(?<bp>\\$?)(?<bl>[A-Z]{1,3})(?![\\w(.])', // whole columns
  '(?<![\\w.$])(?<xp>\\$?)(?<xd>\\d{1,7}):(?<yp>\\$?)(?<yd>\\d{1,7})(?![\\w.(])', // whole rows
].join('|'), 'g');

/**
 * A shared formula as it reads in a cell `rows` and `columns` away from the one that holds its
 * text: every reference that is not pinned with `$` moves along, as when a formula is filled down.
 */
export function shiftFormula(formula, rows, columns) {
  if (!rows && !columns) return formula;
  const letters = (pinned, name) => pinned ? name : columnName(columnIndex(name) + columns);
  const digits = (pinned, number) => pinned ? number : String(Number(number) + rows);
  return formula.replace(referencePattern, (match, ...rest) => {
    const g = rest.at(-1);
    if (g.cl !== undefined) {
      const moved = columnIndex(g.cl) + (g.cp ? 0 : columns);
      const line = Number(g.rd) + (g.rp ? 0 : rows);
      if (moved < 0 || moved > maxColumn || line < 1 || line > maxRow) return match;
      return g.cp + letters(g.cp, g.cl) + g.rp + digits(g.rp, g.rd);
    }
    if (g.al !== undefined) return `${g.ap}${letters(g.ap, g.al)}:${g.bp}${letters(g.bp, g.bl)}`;
    if (g.xd !== undefined) return `${g.xp}${digits(g.xp, g.xd)}:${g.yp}${digits(g.yp, g.yd)}`;
    return match; // a string or a sheet name
  });
}

function rootPrefix(chunk, name) {
  const match = new RegExp(`<(?:([A-Za-z_][\\w.-]*):)?${name}[\\s>]`).exec(chunk.latin1Slice(0, Math.min(chunk.length, 4096)));
  return match?.[1] ? match[1] + ':' : '';
}

/** Finds where the rows start while a worksheet is written out, and how far its cells reach. */
class RowScanner {
  constructor(prefix) {
    this.prefix = prefix;
    this.rowOpen = Buffer.from(`<${prefix}row`);
    this.cellOpen = Buffer.from(`<${prefix}c`);
    this.sheetEnd = Buffer.from(`</${prefix}sheetData>`);
    this.formulaOpen = Buffer.from(`<${prefix}f`);
    this.sharedMark = Buffer.from('t="shared"');
    /** The cell that holds the text of each shared formula, by its number: where it is and where it lies. */
    this.shared = new Map();
    this.carry = EMPTY;
    this.base = 0; // where the first byte of `carry` lies in the part
    this.rowIsOpen = false; // `carry` starts with the tag of a row that has not ended
    this.last = 0;
    this.blockOffset = [];
    this.blockRow = [];
    this.rowCount = 0;
    this.columnCount = 0;
  }

  feed(chunk) {
    const data = this.carry.length ? Buffer.concat([this.carry, chunk]) : chunk;
    let current = this.rowIsOpen ? 0 : -1;
    let position = this.rowIsOpen ? 1 : 0;
    for (;;) {
      const at = data.indexOf(this.rowOpen, position);
      if (at < 0) break;
      const next = at + this.rowOpen.length;
      // The byte after the name tells `<row>` from `<rowBreaks>`; it may arrive with the next chunk.
      if (next >= data.length) break;
      position = at + 1;
      if (!isSeparator(data[next])) continue;
      if (current >= 0) this.close(data, current, at);
      current = at;
    }
    const keep = current >= 0 ? current : Math.max(0, data.length - this.rowOpen.length);
    this.noteShared(data, keep);
    this.rowIsOpen = current >= 0;
    this.carry = data.subarray(keep);
    this.base += keep;
  }

  finish() {
    if (!this.rowIsOpen) return;
    const end = this.carry.indexOf(this.sheetEnd);
    this.close(this.carry, 0, end < 0 ? this.carry.length : end);
    this.noteShared(this.carry, this.carry.length);
    this.rowIsOpen = false;
  }

  /** Notes the shared formulas whose text starts before `to`; the cells that use them carry only their number. */
  noteShared(data, to) {
    for (let at = data.indexOf(this.sharedMark); at >= 0 && at < to; at = data.indexOf(this.sharedMark, at + 1)) {
      const end = data.indexOf(0x3e, at);
      // A cell that only names its formula has a tag that ends at once.
      if (end < 0 || end >= to || data[end - 1] === 0x2f) continue;
      const start = data.lastIndexOf(this.formulaOpen, at);
      if (start < 0) continue;
      const tag = data.latin1Slice(start, end + 1);
      const cell = /\bref=["']([A-Z]+\d+)/.exec(tag)?.[1];
      const number = /\bsi=["'](\d+)/.exec(tag)?.[1];
      if (cell && number !== undefined) this.shared.set(Number(number), {offset: this.base + start, cell});
    }
  }

  close(data, start, end) {
    const tagEnd = data.indexOf(0x3e, start);
    if (tagEnd < 0 || tagEnd >= end) return;
    const tag = data.latin1Slice(start, tagEnd + 1);
    const number = /\br=["'](\d+)["']/.exec(tag)?.[1] ?? this.last + 1;
    this.last = Number(number);
    const block = (this.last - 1) >> blockShift;
    if (block < 0) return;
    if (this.blockOffset[block] === undefined) {
      this.blockOffset[block] = this.base + start;
      this.blockRow[block] = this.last;
    }
    if (tag.charCodeAt(tag.length - 2) === 0x2f) return;
    const column = this.lastColumn(data, tagEnd + 1, end);
    if (column < 0) return;
    this.rowCount = Math.max(this.rowCount, this.last);
    this.columnCount = Math.max(this.columnCount, column + 1);
  }

  /** The column of the last cell between `from` and `to`, or -1 when there is none. */
  lastColumn(data, from, to) {
    let at = to > 0 ? data.lastIndexOf(this.cellOpen, to - 1) : -1;
    while (at >= from) {
      if (isSeparator(data[at + this.cellOpen.length])) {
        const tag = data.latin1Slice(at, data.indexOf(0x3e, at) + 1);
        const letters = /\br=["']([A-Z]+)/.exec(tag)?.[1];
        if (letters) return columnIndex(letters);
        // A cell may leave out its address; then it follows the one before it.
        let count = 0;
        for (let next = data.indexOf(this.cellOpen, from); next >= 0 && next < to; next = data.indexOf(this.cellOpen, next + 1)) {
          if (isSeparator(data[next + this.cellOpen.length])) count++;
        }
        return count - 1;
      }
      if (at === 0) break;
      at = data.lastIndexOf(this.cellOpen, at - 1);
    }
    return -1;
  }
}

/** The strings every worksheet shares, found by where each `<si>` starts and read when asked for. */
export class SharedStrings {
  static async open(archive, entry, memoryLimit) {
    const writer = new SpoolWriter(memoryLimit);
    let offsets = new Float64Array(1 << 12);
    let count = 0;
    let open;
    let carry = EMPTY;
    let base = 0;
    try {
      await inflateEntry(archive, entry, chunk => {
        open ??= Buffer.from(`<${rootPrefix(chunk, 'sst')}si`);
        const data = carry.length ? Buffer.concat([carry, chunk]) : chunk;
        let position = 0;
        for (;;) {
          const at = data.indexOf(open, position);
          if (at < 0) {
            position = Math.max(position, data.length - open.length);
            break;
          }
          if (at + open.length >= data.length) {
            position = at;
            break;
          }
          position = at + 1;
          if (!isSeparator(data[at + open.length])) continue;
          if (count === offsets.length) {
            const larger = new Float64Array(offsets.length * 2);
            larger.set(offsets);
            offsets = larger;
          }
          offsets[count++] = base + at;
        }
        carry = data.subarray(position);
        base += position;
        writer.write(chunk);
      });
    } catch (error) {
      writer.abort();
      throw error;
    }
    return new SharedStrings(writer.finish(), offsets, count);
  }

  constructor(spool, offsets, count) {
    this.spool = spool;
    this.offsets = offsets;
    this.count = count;
    this.cache = new Map();
  }

  get(index) {
    if (!(index >= 0 && index < this.count)) return '';
    const known = this.cache.get(index);
    if (known !== undefined) return known;
    const end = index + 1 < this.count ? this.offsets[index + 1] : this.spool.length;
    const text = stringText(this.spool.read(this.offsets[index], end - this.offsets[index]).toString('utf8'));
    if (this.cache.size >= maxStrings) this.cache.delete(this.cache.keys().next().value);
    this.cache.set(index, text);
    return text;
  }

  /**
   * The indexes of the strings that show `query` (in lower case), as a cell would. Every string is
   * read once, in order and in large reads, without going through the cache. The answer for the
   * latest query is kept, for a find that asks again when it is stepped through.
   */
  matching(query) {
    if (this.latest?.query === query) return this.latest.found;
    const found = new Set();
    let window = EMPTY;
    let windowStart = 0;
    for (let index = 0; index < this.count; index++) {
      const start = this.offsets[index];
      const end = index + 1 < this.count ? this.offsets[index + 1] : this.spool.length;
      if (start < windowStart || end > windowStart + window.length) {
        windowStart = start;
        window = this.spool.read(start, Math.max(end - start, 1 << 20));
      }
      const text = stringText(window.toString('utf8', start - windowStart, end - windowStart));
      if (text.slice(0, 1024).toLowerCase().includes(query)) found.add(index);
    }
    this.latest = {query, found};
    return found;
  }

  close() {
    this.spool.close();
    this.cache.clear();
    this.latest = null;
  }
}

/** One row, cut into its cells; a cell is read from its XML only when its text is wanted. */
class Row {
  constructor(sheet, xml) {
    this.sheet = sheet;
    this.xml = xml;
    this.columns = [];
    this.starts = [];
    this.ends = [];
    this.shown = new Map();
    sheet.forEachCell(xml, (start, tagEnd, end, column) => {
      this.columns.push(column);
      this.starts.push(start);
      this.ends.push(end);
    });
  }

  /** The position of a column among the cells, or -1 when the row has none there. */
  find(column) {
    let low = 0;
    let high = this.columns.length - 1;
    while (low <= high) {
      const middle = (low + high) >> 1;
      if (this.columns[middle] < column) low = middle + 1;
      else if (this.columns[middle] > column) high = middle - 1;
      else return middle;
    }
    return -1;
  }

  /** The text of the cells from `first` up to `last`, each cut to `limit` characters. */
  texts(first, last, limit) {
    const cells = new Array(Math.max(0, last - first)).fill('');
    let low = 0;
    let high = this.columns.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (this.columns[middle] < first) low = middle + 1;
      else high = middle;
    }
    for (let index = low; index < this.columns.length && this.columns[index] < last; index++) {
      cells[this.columns[index] - first] = this.text(index, limit);
    }
    return cells;
  }

  text(index, limit) {
    let text = this.shown.get(index);
    if (text === undefined) {
      text = this.sheet.display(this.cell(index));
      this.shown.set(index, text);
    }
    return text.length > limit ? text.slice(0, limit) : text;
  }

  cell(index) {
    return this.sheet.readCell(this.xml.slice(this.starts[index], this.ends[index]));
  }
}

const typeAttribute = /\bt=["']([^"']*)["']/;
const styleAttribute = /\bs=["'](\d+)["']/;

/** A worksheet of a workbook: its size, and the text of the cells that are asked for. */
export class Worksheet {
  /** `context`: `strings` (shared strings or null), `numberFormats` (per cell style), `date1904`. */
  static async open(archive, entry, context, memoryLimit) {
    const writer = new SpoolWriter(memoryLimit);
    let scanner;
    try {
      await inflateEntry(archive, entry, chunk => {
        scanner ??= new RowScanner(rootPrefix(chunk, 'worksheet'));
        scanner.feed(chunk);
        writer.write(chunk);
      });
      scanner?.finish();
    } catch (error) {
      writer.abort();
      throw error;
    }
    return new Worksheet(writer.finish(), scanner, context);
  }

  static empty() {
    return new Worksheet(null, null, null);
  }

  constructor(spool, scanner, context) {
    this.spool = spool;
    this.scanner = scanner;
    this.context = context;
    this.rowCount = scanner?.rowCount ?? 0;
    this.columnCount = scanner?.columnCount ?? 0;
    this.blocks = new Map();
    this.formatted = new Map();
    if (!scanner) return;
    const prefix = scanner.prefix;
    this.rowClose = Buffer.from(`</${prefix}row>`);
    this.cellOpen = `<${prefix}c`;
    this.cellClose = `</${prefix}c>`;
    this.valueOpen = `<${prefix}v>`;
    this.valueClose = `</${prefix}v>`;
    this.alphabetic = new Map();
    this.valuePattern = new RegExp(`<${prefix}v(?:\\s[^>]*)?>([\\s\\S]*?)</${prefix}v>`);
    this.formulaPattern = new RegExp(`<${prefix}f((?:\\s[^>]*?)?)(?:/>|>([\\s\\S]*?)</${prefix}f>)`);
    this.sharedTexts = new Map();
    this.inlinePattern = new RegExp(`<${prefix}is(?:\\s[^>]*)?>([\\s\\S]*?)</${prefix}is>`);
  }

  /** Bytes this worksheet holds in memory, or on disk when `onDisk`. */
  get size() {
    return this.spool?.length ?? 0;
  }

  get onDisk() {
    return Boolean(this.spool?.onDisk);
  }

  /** The row elements from the byte `offset` on, as XML text with the number they carry. */
  * rowElements(offset, firstNumber) {
    const {spool} = this;
    const open = this.scanner.rowOpen;
    const close = this.rowClose;
    let last = firstNumber - 1;
    let buffer = EMPTY;
    let base = offset;
    let position = 0;
    let ended = false;
    const more = () => {
      const chunk = spool.read(base + buffer.length, readSize);
      if (!chunk.length) {
        ended = true;
        return;
      }
      buffer = Buffer.concat([buffer.subarray(position), chunk]);
      base += position;
      position = 0;
    };
    for (;;) {
      const at = buffer.indexOf(open, position);
      if (at < 0 || at + open.length >= buffer.length) {
        if (ended) return;
        position = at < 0 ? Math.max(position, buffer.length - open.length) : at;
        more();
        continue;
      }
      if (!isSeparator(buffer[at + open.length])) {
        position = at + 1;
        continue;
      }
      const tagEnd = buffer.indexOf(0x3e, at);
      let end = -1;
      if (tagEnd >= 0) {
        if (buffer[tagEnd - 1] === 0x2f) end = tagEnd + 1;
        else {
          const found = buffer.indexOf(close, tagEnd);
          if (found >= 0) end = found + close.length;
        }
      }
      if (end < 0) {
        if (ended) return;
        position = at;
        more();
        continue;
      }
      const number = /\br=["'](\d+)["']/.exec(buffer.latin1Slice(at, tagEnd + 1))?.[1];
      last = number ? Number(number) : last + 1;
      position = end;
      yield {number: last, xml: buffer.toString('utf8', at, end)};
    }
  }

  /**
   * Calls `visit(start, tagEnd, end, column)` for each cell of a row's XML: where its tag starts
   * and ends, where the cell ends, and its zero-based column. This is the hot path of every scan,
   * so it only looks for the tags it needs, with no pattern to match.
   */
  forEachCell(xml, visit) {
    const open = this.cellOpen;
    let position = xml.indexOf('>') + 1;
    let column = -1;
    for (;;) {
      const start = xml.indexOf(open, position);
      if (start < 0) return;
      const after = xml.charCodeAt(start + open.length);
      if (!(after === 0x20 || after === 0x3e || after === 0x2f || after === 0x09 || after === 0x0a || after === 0x0d)) {
        position = start + 1;
        continue;
      }
      const tagEnd = xml.indexOf('>', start);
      if (tagEnd < 0) return;
      let end = tagEnd + 1;
      if (xml.charCodeAt(tagEnd - 1) !== 0x2f) {
        const close = xml.indexOf(this.cellClose, tagEnd);
        if (close < 0) return;
        end = close + this.cellClose.length;
      }
      const at = xml.indexOf(' r="', start);
      let letters = -1;
      if (at >= 0 && at < tagEnd) {
        letters = 0;
        for (let i = at + 4; i < tagEnd; i++) {
          const code = xml.charCodeAt(i) - 64;
          if (code < 1 || code > 26) break;
          letters = letters * 26 + code;
        }
      } else {
        const quoted = /\br='([A-Z]+)/.exec(xml.slice(start, tagEnd))?.[1];
        if (quoted) letters = columnIndex(quoted) + 1;
      }
      column = letters > 0 ? letters - 1 : column + 1;
      visit(start, tagEnd, end, column);
      position = end;
    }
  }

  /** The rows of one block of 128, by their zero-based number. */
  block(index) {
    const known = this.blocks.get(index);
    if (known) {
      this.blocks.delete(index);
      this.blocks.set(index, known);
      return known;
    }
    const rows = new Map();
    const offset = this.scanner.blockOffset[index];
    if (offset !== undefined) {
      const lastRow = (index + 1) * blockRows;
      for (const {number, xml} of this.rowElements(offset, this.scanner.blockRow[index])) {
        if (number > lastRow) break;
        if (number > index * blockRows) rows.set(number - 1, new Row(this, xml));
      }
    }
    if (this.blocks.size >= maxBlocks) this.blocks.delete(this.blocks.keys().next().value);
    this.blocks.set(index, rows);
    return rows;
  }

  row(number) {
    return this.scanner && number >= 0 ? this.block(number >> blockShift).get(number) : undefined;
  }

  rows(firstRow, count, firstColumn, lastColumn, limit = 1024) {
    const visible = [];
    const stop = Math.min(firstRow + count, this.rowCount);
    for (let number = Math.max(0, firstRow); number < stop; number++) {
      const row = this.row(number);
      visible.push(row ? row.texts(firstColumn, lastColumn, limit) : new Array(Math.max(0, lastColumn - firstColumn)).fill(''));
    }
    return visible;
  }

  /** A cell with far more of a long text than the table draws, for the expanded view. */
  cellText(row, column) {
    const found = this.row(row);
    const index = found?.find(column) ?? -1;
    return index < 0 ? '' : found.text(index, 20_000);
  }

  formula({row, column}) {
    const found = this.row(row);
    const index = found?.find(column) ?? -1;
    if (index < 0) return '';
    const cell = found.cell(index);
    const formula = cell.formula ?? (cell.shared === undefined ? undefined : this.sharedFormula(cell.shared, row, column));
    return formula ? '=' + formula : found.text(index, 1024);
  }

  /**
   * The cells whose text has `query` in it (in lower case), in reading order. A scan reads every
   * cell, so most cells are ruled out without formatting them: a text cell by the shared strings
   * that hold the query, a number by the characters its format can show.
   */
  * find(query) {
    if (!this.scanner) return;
    const first = this.scanner.blockOffset.findIndex(offset => offset !== undefined);
    if (first < 0) return;
    const {strings, numberFormats} = this.context;
    const matching = strings?.matching(query);
    // A query with a letter, a quote or the like cannot be found in what a plain number shows.
    const skipsNumbers = /[^\d\s.,%+\-()$/:eE]/.test(query);
    const {valueOpen, valueClose} = this;
    const found = [];
    let xml;
    let hit = false;
    const visit = (start, tagEnd, end) => {
      if (xml.charCodeAt(tagEnd - 1) === 0x2f) return;
      let type = 'n';
      const typeAt = xml.indexOf(' t="', start);
      if (typeAt >= 0 && typeAt < tagEnd) type = xml.slice(typeAt + 4, xml.indexOf('"', typeAt + 4));
      let format = 0;
      const styleAt = xml.indexOf(' s="', start);
      if (styleAt >= 0 && styleAt < tagEnd) format = numberFormats[parseInt(xml.slice(styleAt + 4, tagEnd), 10)] ?? 0;
      const valueAt = xml.indexOf(valueOpen, tagEnd);
      if (valueAt >= 0 && valueAt < end && (type === 's' || type === 'n')) {
        const value = xml.slice(valueAt + valueOpen.length, xml.indexOf(valueClose, valueAt));
        if (type === 's' && (format === 0 || format === 49)) {
          hit = matching?.has(parseInt(value, 10)) ?? false;
          return;
        }
        if (type === 'n' && skipsNumbers && !this.canShowLetters(format)) return;
      }
      const text = this.display(this.readCell(xml.slice(start, end)));
      hit = text !== '' && text.slice(0, 1024).toLowerCase().includes(query);
    };
    for (const {number, xml: rowXml} of this.rowElements(this.scanner.blockOffset[first], this.scanner.blockRow[first])) {
      xml = rowXml;
      this.forEachCell(rowXml, (start, tagEnd, end, column) => {
        hit = false;
        visit(start, tagEnd, end);
        if (hit) found.push({row: number - 1, column});
      });
      if (found.length) yield* found.splice(0);
    }
  }

  /** Whether a number in this format can show something other than digits and their punctuation. */
  canShowLetters(format) {
    let shows = this.alphabetic.get(format);
    if (shows === undefined) {
      const code = format === 0 ? 'General' : SSF.get_table()[format];
      // Dates, text between quotes, escaped characters, colors and conditions all show letters.
      shows = typeof code !== 'string' || /["\\[*@\u0080-\uffff]|[A-DF-Za-df-z]/.test(code.replace(/General/g, ''));
      this.alphabetic.set(format, shows);
    }
    return shows;
  }

  /** What a cell's XML says: its type, style, value and formula. */
  readCell(xml) {
    const open = xml.slice(0, xml.indexOf('>') + 1);
    const type = typeAttribute.exec(open)?.[1];
    const style = styleAttribute.exec(open)?.[1];
    const value = this.valuePattern.exec(xml)?.[1];
    const [, attributes = '', formula] = this.formulaPattern.exec(xml) ?? [];
    return {
      type,
      format: style === undefined ? 0 : this.context.numberFormats[+style] ?? 0,
      value,
      formula: formula ? unescapeXml(formula) : undefined,
      // A cell that uses a shared formula names it and leaves the text to the cell that holds it.
      shared: !formula && /\bt=["']shared["']/.test(attributes) ? Number(/\bsi=["'](\d+)/.exec(attributes)?.[1]) : undefined,
      xml,
    };
  }

  /** The text of a formula that a cell shares with others, as it reads in the cell at `row` and `column`. */
  sharedFormula(number, row, column) {
    const holder = this.scanner.shared.get(number);
    if (!holder) return undefined;
    let text = this.sharedTexts.get(number);
    if (text === undefined) {
      const window = this.spool.read(holder.offset, 64 * 1024).toString('utf8');
      text = unescapeXml(new RegExp(`^<${this.cellOpen.slice(1, -1)}f[^>]*>([\\s\\S]*?)</`).exec(window)?.[1] ?? '');
      this.sharedTexts.set(number, text);
    }
    const [, letters, digits] = /^([A-Z]+)(\d+)$/.exec(holder.cell);
    return text && shiftFormula(text, row - (Number(digits) - 1), column - columnIndex(letters));
  }

  /** The text a cell shows, formatted as its style says. */
  display({type = 'n', format, value, formula, xml}) {
    // A formula that has no result yet is shown as the formula. An empty text result is empty.
    const missing = value === undefined || (value === '' && type !== 'str');
    if (missing && type !== 'inlineStr') return formula ? '=' + formula : '';
    switch (type) {
      case 'n': return this.number(format, value);
      case 's': return this.words(format, this.context.strings?.get(parseInt(value, 10)) ?? '');
      case 'str': return this.words(format, unescapeXml(value ?? ''));
      case 'inlineStr': return this.words(format, stringText(this.inlinePattern.exec(xml)?.[1] ?? ''));
      case 'b': return value === '1' || value === 'true' ? 'TRUE' : 'FALSE';
      case 'e': return unescapeXml(value);
      case 'd': return this.number(format, dateNumber(value, this.context.date1904));
      default: return unescapeXml(value ?? '');
    }
  }

  number(format, raw) {
    const number = typeof raw === 'number' ? raw : parseFloat(raw);
    if (Number.isNaN(number)) return '';
    if (format === 0 && Number.isInteger(number) && Math.abs(number) < 2 ** 31) return String(number);
    const key = format + ' ' + raw;
    let text = this.formatted.get(key);
    if (text === undefined) {
      try {
        if (SSF.get_table()[format] == null) SSF.load('General', format);
        text = SSF.format(format, number, {date1904: this.context.date1904});
      } catch {
        text = String(number);
      }
      if (this.formatted.size >= maxFormatted) this.formatted.clear();
      this.formatted.set(key, text);
    }
    return text;
  }

  words(format, text) {
    if (format === 0) return text;
    try {
      return String(SSF.format(format, text, {date1904: this.context.date1904}));
    } catch {
      return text;
    }
  }

  close() {
    this.spool?.close();
    this.blocks.clear();
    this.formatted.clear();
  }
}

/** The serial date of an ISO 8601 text, as a spreadsheet counts days. */
function dateNumber(text, date1904) {
  const zoned = /(?:Z|[+-]\d\d:?\d\d)$/.test(text);
  const time = Date.parse(text.length <= 10 ? text + 'T00:00:00Z' : zoned ? text : text + 'Z');
  return time / 86_400_000 + 25_569 - (date1904 ? 1462 : 0);
}
