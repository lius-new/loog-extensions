import {parse_zip} from 'xlsx';
import yauzl from 'yauzl';
import {SharedStrings, Worksheet} from './sheet.mjs';
import {defaultMemoryLimit} from './spool.mjs';
import {openZip} from './zip.mjs';

const contentTypesPath = '[content_types].xml';
const xlsxContentType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml';
/** Parts that describe a worksheet's contents, which are not read when only the workbook is. */
const ignoredParts = /^(?:[^/]+\/)*(?:drawings|charts|chartsheets|tables|pivottables|pivotcache|diagrams|ctrlprops|embeddings|media|printersettings|worksheets)\//;
/** A part larger than this is not read with the rest. */
const maxSmallPart = 16 * 1024 * 1024;
/** Worksheets kept as a copy on disk; the least recently shown ones are given up and read again if asked for. */
const keptOnDisk = 2;
/** Worksheets kept in memory, as bytes of XML. */
const keptInMemory = 256 * 1024 * 1024;

/** A part that is small by nature: read whole. A worksheet or the shared strings never go through here. */
async function readPart(archive, entry) {
  const stream = await archive.openReadStreamPromise(entry);
  const content = Buffer.allocUnsafe(entry.uncompressedSize);
  let offset = 0;
  for await (const chunk of stream) {
    if (offset + chunk.length > content.length) throw new Error('Invalid workbook part size.');
    offset += chunk.copy(content, offset);
  }
  if (offset !== content.length) throw new Error('Incomplete workbook part.');
  return {name: entry.fileName.toLowerCase(), content, type: 2};
}

function relationships(part) {
  const result = [];
  for (const [tag] of (part?.content.toString('utf8') ?? '').matchAll(/<(?:\w+:)?Relationship\b[^>]*>/g)) {
    const attribute = name => new RegExp(`\\b${name}=["']([^"']*)["']`).exec(tag)?.[1];
    result.push({id: attribute('Id'), type: attribute('Type') ?? '', target: attribute('Target') ?? '', external: attribute('TargetMode') === 'External'});
  }
  return result;
}

/** The path of a relationship's target inside the archive, in lower case. */
function resolve(directory, target) {
  const parts = target.startsWith('/') ? [] : directory.split('/').filter(Boolean);
  for (const part of target.split('/')) {
    if (part === '..') parts.pop();
    else if (part && part !== '.') parts.push(part);
  }
  return parts.join('/').toLowerCase();
}

const directoryOf = path => path.slice(0, path.lastIndexOf('/') + 1);
const isType = (relation, name) => relation.type.endsWith('/' + name);

export class Workbook {
  /**
   * Reads what describes the workbook: its sheets, number formats and the places of its parts.
   * The worksheets and the shared strings are read when a sheet is shown. Nothing is held that
   * grows with the size of the file, and no size is refused.
   */
  static async open(source, {memoryLimit = defaultMemoryLimit} = {}) {
    const head = source.read(0, 4);
    if (head.length < 4 || head.readUInt32LE(0) !== 0x04034b50) {
      throw new Error('Open an unencrypted .xlsx workbook to preview it.');
    }
    // The archive stays open: worksheets are read from it when they are shown.
    const archive = await openZip(yauzl, source, {autoClose: false});
    try {
      const entries = new Map();
      for await (const entry of archive.eachEntry()) {
        const name = entry.fileName.toLowerCase();
        if (entries.has(name)) throw new Error('The workbook contains duplicate parts.');
        entries.set(name, entry);
      }
      const files = Object.create(null);
      const read = async name => {
        const entry = entries.get(name);
        if (!entry || files[name]) return files[name];
        return files[name] = await readPart(archive, entry);
      };
      const contentTypes = await read(contentTypesPath);
      if (!contentTypes?.content.includes(xlsxContentType)) throw new Error('This file is not an .xlsx workbook.');
      const document = relationships(await read('_rels/.rels')).find(relation => isType(relation, 'officeDocument'));
      const workbookPath = document ? resolve('', document.target) : 'xl/workbook.xml';
      const relationsPath = `${directoryOf(workbookPath)}_rels/${workbookPath.slice(workbookPath.lastIndexOf('/') + 1)}.rels`;
      await read(workbookPath);
      const relations = relationships(await read(relationsPath)).filter(relation => !relation.external);
      const stringsRelation = relations.find(relation => isType(relation, 'sharedStrings'));
      const stringsPath = stringsRelation && resolve(directoryOf(workbookPath), stringsRelation.target);
      const sheetPaths = new Set(relations.filter(relation => isType(relation, 'worksheet'))
        .map(relation => resolve(directoryOf(workbookPath), relation.target)));
      // SheetJS looks for every part the content types name, so it is given them all, except the
      // ones that are large by nature or only matter to a worksheet it is told not to read. The
      // shared strings are given as an empty table: they are read when a worksheet is.
      for (const [name, entry] of entries) {
        if (!/\.(?:xml|rels)$/.test(name) || files[name] || sheetPaths.has(name)) continue;
        if (name === stringsPath) files[name] = {name, content: Buffer.from('<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="0" uniqueCount="0"/>'), type: 2};
        else if (ignoredParts.test(name) || entry.uncompressedSize > maxSmallPart) continue;
        else await read(name);
      }
      const metadata = parse_zip({files}, {sheets: [], cellHTML: false});
      const sheets = [];
      (metadata.Workbook?.Sheets ?? []).forEach(({name, id, Hidden}, index) => {
        if (Hidden) return;
        const relation = relations.find(candidate => candidate.id === id);
        const path = relation && isType(relation, 'worksheet') ? resolve(directoryOf(workbookPath), relation.target) : null;
        // A chart or dialog sheet has no cells; it is shown as an empty sheet.
        sheets.push({name, index, entry: path ? entries.get(path) : undefined});
      });
      if (!sheets.length) throw new Error('The workbook has no visible worksheets.');
      const context = {
        strings: null,
        numberFormats: Array.isArray(metadata.Styles?.CellXf) ? metadata.Styles.CellXf.map(format => format?.numFmtId ?? 0) : [],
        date1904: Boolean(metadata.Workbook?.WBProps?.date1904),
      };
      return new Workbook(archive, sheets, context, stringsPath && entries.get(stringsPath), memoryLimit);
    } catch (error) {
      archive.close();
      throw error;
    }
  }

  constructor(archive, sheets, context, stringsEntry, memoryLimit) {
    this.archive = archive;
    this.sheets = sheets;
    this.context = context;
    this.stringsEntry = stringsEntry;
    this.memoryLimit = memoryLimit;
    this.worksheets = new Map(); // position -> worksheet, the least recently used first
    this.loading = new Map();
    this.strings = null;
    this.closed = false;
  }

  /** The worksheet at a position if it is ready, without reading anything. */
  loaded(position) {
    const worksheet = this.worksheets.get(position);
    if (worksheet) {
      this.worksheets.delete(position);
      this.worksheets.set(position, worksheet);
    }
    return worksheet;
  }

  /** The worksheet at a position, read when it has not been before. */
  load(position) {
    const ready = this.loaded(position);
    if (ready) return Promise.resolve(ready);
    if (!this.sheets[position]) return Promise.reject(new RangeError('There is no such worksheet.'));
    let pending = this.loading.get(position);
    if (!pending) {
      pending = this.read(position).finally(() => this.loading.delete(position));
      this.loading.set(position, pending);
    }
    return pending;
  }

  async read(position) {
    const {entry} = this.sheets[position];
    if (!this.strings && this.stringsEntry) {
      this.strings = await SharedStrings.open(this.archive, this.stringsEntry, this.memoryLimit);
      this.context.strings = this.strings;
    }
    const worksheet = entry ? await Worksheet.open(this.archive, entry, this.context, this.memoryLimit) : Worksheet.empty();
    if (this.closed) {
      worksheet.close();
      throw new Error('The workbook is closed.');
    }
    this.worksheets.set(position, worksheet);
    this.release(worksheet);
    return worksheet;
  }

  /** Gives up the copies of the worksheets that were shown longest ago, beyond what is kept. */
  release(newest) {
    const entries = [...this.worksheets];
    let onDisk = entries.filter(([, worksheet]) => worksheet.onDisk).length;
    let inMemory = entries.reduce((total, [, worksheet]) => total + (worksheet.onDisk ? 0 : worksheet.size), 0);
    for (const [position, worksheet] of entries) {
      if (onDisk <= keptOnDisk && inMemory <= keptInMemory) break;
      if (worksheet === newest) continue;
      if (worksheet.onDisk ? onDisk <= keptOnDisk : inMemory <= keptInMemory) continue;
      if (worksheet.onDisk) onDisk--;
      else inMemory -= worksheet.size;
      worksheet.close();
      this.worksheets.delete(position);
    }
  }

  close() {
    this.closed = true;
    for (const worksheet of this.worksheets.values()) worksheet.close();
    this.worksheets.clear();
    this.strings?.close();
    this.archive.close();
  }
}
