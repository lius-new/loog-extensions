import {parse_zip, utils as xlsx} from 'xlsx';
import yauzl from 'yauzl';
import {openZip} from './zip.mjs';

const maxXmlBytes = 128 * 1024 * 1024;
const maxParts = 4096;
const contentTypesPath = '[content_types].xml';
const xlsxContentType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml';

async function readParts(source) {
  const head = source.read(0, 4);
  if (head.length < 4 || head.readUInt32LE(0) !== 0x04034b50) {
    throw new Error('Open an unencrypted .xlsx workbook to preview it.');
  }
  const archive = await openZip(yauzl, source);
  try {
    if (archive.entryCount > maxParts) throw new Error('The workbook contains too many parts to preview.');
    const files = Object.create(null);
    let totalSize = 0;
    for await (const entry of archive.eachEntry()) {
      const name = entry.fileName.toLowerCase();
      if (!name.endsWith('.xml') && !name.endsWith('.rels')) continue;
      if (Object.hasOwn(files, name)) throw new Error('The workbook contains duplicate parts.');
      totalSize += entry.uncompressedSize;
      if (totalSize > maxXmlBytes) throw new Error('The workbook exceeds the 128 MiB limit for expanded XML.');
      const stream = await archive.openReadStreamPromise(entry);
      const content = Buffer.allocUnsafe(entry.uncompressedSize);
      let offset = 0;
      for await (const chunk of stream) {
        if (offset + chunk.length > content.length) throw new Error('Invalid workbook part size.');
        offset += chunk.copy(content, offset);
      }
      if (offset !== content.length) throw new Error('Incomplete workbook part.');
      files[name] = {name, content, type: 2};
    }
    if (!files[contentTypesPath]?.content.includes(xlsxContentType)) throw new Error('This file is not an .xlsx workbook.');
    return {files};
  } finally {
    archive.close();
  }
}

function cellText(cell, limit = 1024) {
  if (!cell) return '';
  if (cell.f && (cell.v == null || cell.t === 'z')) return '=' + cell.f;
  if (cell.t === 'b') return cell.v ? 'TRUE' : 'FALSE';
  return String(cell.w ?? cell.v ?? '').slice(0, limit);
}

class Worksheet {
  constructor(sheet) {
    this.sheet = sheet;
    const end = sheet['!ref'] ? xlsx.decode_range(sheet['!ref']).e : {r: -1, c: -1};
    const empty = end.r === 0 && end.c === 0 && !Object.hasOwn(sheet, 'A1');
    this.rowCount = empty ? 0 : Math.max(0, Math.min(1_048_576, end.r + 1));
    this.columnCount = empty ? 0 : Math.max(0, Math.min(16_384, end.c + 1));
  }

  rows(firstRow, count, firstColumn, lastColumn, limit = 1024) {
    const visible = [];
    const stop = Math.min(firstRow + count, this.rowCount);
    for (let row = firstRow; row < stop; row++) {
      const cells = [];
      for (let col = firstColumn; col < lastColumn; col++) {
        cells.push(cellText(this.sheet[xlsx.encode_cell({r: row, c: col})], limit));
      }
      visible.push(cells);
    }
    return visible;
  }

  /** A cell with far more of a long text than the table draws, for the expanded view. */
  cellText(row, column) {
    return cellText(this.sheet[xlsx.encode_cell({r: row, c: column})], 20_000);
  }

  formula({row, column}) {
    const cell = this.sheet[xlsx.encode_cell({r: row, c: column})];
    return cell?.f ? '=' + cell.f : cellText(cell);
  }

  *find(query) {
    // Sparse sheets may declare a very large rectangle with few populated cells.
    for (const address in this.sheet) {
      if (!/^[A-Z]+[1-9]\d*$/.test(address)) continue;
      const value = cellText(this.sheet[address]);
      if (value && value.toLowerCase().includes(query)) {
        const {r: row, c: column} = xlsx.decode_cell(address);
        yield {row, column};
      }
    }
  }
}

export class Workbook {
  /** Reads the parts that hold the data from a preview source; the rest of the file stays on disk. */
  static async open(source) {
    const archive = await readParts(source);
    const metadata = parse_zip(archive, {sheets: [], cellHTML: false});
    const sheets = metadata.SheetNames.map((name, index) => ({name, index}))
      .filter(({index}) => !metadata.Workbook?.Sheets?.[index]?.Hidden);
    if (!sheets.length) throw new Error('The workbook has no visible worksheets.');
    return new Workbook(archive, sheets);
  }

  constructor(archive, sheets) {
    this.archive = archive;
    this.sheets = sheets;
  }

  worksheet(position) {
    const {name, index} = this.sheets[position];
    const workbook = parse_zip(this.archive, {sheets: [index], cellHTML: false, nodim: true, sheetStubs: true});
    const sheet = workbook.Sheets?.[name];
    if (!sheet) throw new Error(`Could not read worksheet “${name}”.`);
    return new Worksheet(sheet);
  }
}
