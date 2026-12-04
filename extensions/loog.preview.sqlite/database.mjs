// Reads a SQLite file with the engine that is bundled in the Node runtime. The file is opened
// read-only by path and never loaded whole: a table is read in blocks of rows as they are
// scrolled to, and counting, filtering and sorting are done by SQLite itself.
import fs from 'node:fs';
import {DatabaseSync} from 'node:sqlite';

const magic = Buffer.from('SQLite format 3\0', 'latin1');
const blockRows = 200; // rows read at a time for drawing
const maxBlocks = 24; // blocks kept while scrolling back and forth
const cellLimit = 1024; // characters of a cell the table draws
const expandedLimit = 20_000; // characters of a cell the expanded card wraps
const recordLimit = 4000; // characters of a cell the record panel keeps
const sampleLimit = 60; // characters of a cell the Overview's cards keep
const words = /\b(and|or|not|is|like|glob|in|between|null|match|regexp|collate|case|exists|select|true|false)\b/i;
// Words and numbers only, without an operator or a quote: something typed to be searched for, not evaluated.
const plain = /^[^\s=<>!()'",;*+/&|~^-][^=<>!()'",;*+/&|~^]*$/;

export const quote = name => '"' + String(name).replaceAll('"', '""') + '"';

/** Whether what was typed in the filter box is a search for text rather than a condition. */
export function isPlainSearch(input) {
  const value = input.trim();
  return value !== '' && plain.test(value) && !words.test(value);
}

/**
 * Looks through a condition for what SQLite would quietly accept and read differently: a `;`, which ends
 * the statement and drops what follows, and a `)` with no `(` before it, which would close the
 * parenthesis that holds the condition. Quotes and comments are skipped. Returns a message or null.
 */
export function checkCondition(input) {
  let depth = 0;
  for (let index = 0; index < input.length; index++) {
    const character = input[index];
    if (character === "'" || character === '"' || character === '`' || character === '[') {
      const close = character === '[' ? ']' : character;
      for (index++; index < input.length && input[index] !== close; index++);
      // A doubled quote is one more quote inside the text, which the next round of the loop reads as a new one.
    } else if (character === '-' && input[index + 1] === '-') {
      while (index < input.length && input[index] !== '\n') index++;
    } else if (character === '/' && input[index + 1] === '*') {
      const end = input.indexOf('*/', index + 2);
      index = end < 0 ? input.length : end + 1;
    } else if (character === ';') {
      return 'A filter is one condition. Remove the “;”.';
    } else if (character === '(') {
      depth++;
    } else if (character === ')' && --depth < 0) {
      return 'There is a “)” without a “(” before it.';
    }
  }
  return null;
}

function describe(error) {
  const message = String(error?.message ?? error);
  if (/not a database|encrypted/i.test(message)) return 'This file is not a SQLite database.';
  return message;
}

function display(value, kind) {
  switch (kind) {
    case 'null': return 'NULL';
    case 'integer': return String(value);
    case 'real': return Number.isFinite(value) ? String(value) : value > 0 ? 'Inf' : value < 0 ? '-Inf' : 'NaN';
    case 'blob': return `BLOB · ${Number(value).toLocaleString('en-US')} bytes`;
    default: return String(value);
  }
}

/** The columns to read: a text cut to `?LIMIT` characters, a blob as its size, and each value's SQLite type. */
function selectList(columns) {
  return columns.map((column, index) => {
    const id = quote(column.name);
    return `CASE typeof(${id}) WHEN 'text' THEN substr(${id}, 1, ?LIMIT) WHEN 'blob' THEN length(${id}) ELSE ${id} END AS v${index}, typeof(${id}) AS t${index}`;
  }).join(', ');
}

/** One row of the select above as display text and types. */
function cellsOf(row, count, limit) {
  const values = [];
  const kinds = [];
  for (let column = 0; column < count; column++) {
    const kind = row[`t${column}`];
    let value = display(row[`v${column}`], kind);
    // A text longer than the limit is cut and says so.
    if (kind === 'text' && value.length > limit) value = value.slice(0, limit) + '…';
    values.push(value);
    kinds.push(kind);
  }
  return {values, kinds};
}

export class Database {
  constructor(path) {
    this.path = path;
    try {
      this.db = new DatabaseSync(path, {readOnly: true});
      this.objects = this.db.prepare(
        `SELECT name, type FROM sqlite_schema WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'
         ORDER BY type = 'view', name COLLATE NOCASE`).all().map(({name, type}) => ({name, type}));
    } catch (error) {
      this.db?.close();
      throw new Error(describe(error));
    }
  }

  /**
   * What a table or view is made of: its columns, key columns, whether rows can be ordered by rowid,
   * its foreign keys, and the columns that start an index (so a lookup by them is quick).
   */
  describe(name) {
    this.infos ??= new Map();
    let info = this.infos.get(name);
    if (info) return info;
    const columns = this.db.prepare(`PRAGMA table_xinfo(${quote(name)})`).all()
      .filter(column => column.hidden !== 1)
      .map(({name: columnName, type, notnull, pk}) => ({name: columnName, type, notnull: Boolean(notnull), key: pk}));
    let rowid = true;
    try {
      this.db.prepare(`SELECT rowid FROM ${quote(name)} LIMIT 0`).all();
    } catch {
      rowid = false;
    }
    const keys = new Map();
    for (const row of this.db.prepare(`PRAGMA foreign_key_list(${quote(name)})`).all()) {
      const key = keys.get(row.id) ?? {table: row.table, from: [], to: []};
      key.from[row.seq] = row.from;
      key.to[row.seq] = row.to;
      keys.set(row.id, key);
    }
    const leading = new Set();
    for (const {name: index} of this.db.prepare(`PRAGMA index_list(${quote(name)})`).all()) {
      const first = this.db.prepare(`PRAGMA index_info(${quote(index)})`).all().find(column => column.seqno === 0);
      if (first?.name) leading.add(first.name);
    }
    // A single INTEGER PRIMARY KEY is the rowid itself, and has no index of its own.
    const primary = columns.filter(column => column.key);
    if (primary.length === 1) leading.add(primary[0].name);
    info = {columns, rowid, foreignKeys: [...keys.values()], indexed: leading,
      key: primary.sort((a, b) => a.key - b.key).map(column => column.name)};
    this.infos.set(name, info);
    return info;
  }

  /** The foreign keys between the tables, as {from, columns, to, toColumns}. A key to a missing table is left out. */
  edges() {
    if (this.relations) return this.relations;
    const names = new Set(this.objects.map(object => object.name));
    this.relations = [];
    for (const {name, type} of this.objects) {
      if (type !== 'table') continue;
      for (const key of this.describe(name).foreignKeys) {
        if (!names.has(key.table)) continue;
        // A key that names no column points at the primary key of the other table.
        const toColumns = key.to.every(Boolean) ? key.to : this.describe(key.table).key;
        if (toColumns.length === key.from.length) this.relations.push({from: name, columns: key.from, to: key.table, toColumns});
      }
    }
    return this.relations;
  }

  /** What the file says about itself. */
  facts() {
    const get = name => Object.values(this.db.prepare(`PRAGMA ${name}`).get() ?? {})[0];
    return {version: Object.values(this.db.prepare('SELECT sqlite_version()').get())[0],
      pageSize: get('page_size'), encoding: get('encoding'), journal: get('journal_mode')};
  }

  /** Whether a write-ahead log with changes sits next to the file: those changes are not in what is read. */
  hasWal() {
    try {
      return fs.statSync(this.path + '-wal').size > 0;
    } catch {
      return false;
    }
  }

  /** The CREATE statements of a table or view, and of its indexes and triggers. */
  sql(name) {
    const rows = this.db.prepare(
      `SELECT sql FROM sqlite_schema WHERE tbl_name = ? AND sql IS NOT NULL ORDER BY type IN ('table', 'view') DESC, name`).all(name);
    return rows.map(row => row.sql.trim() + ';').join('\n');
  }

  /** The indexes of a table: {name, columns, unique, automatic}. */
  indexes(name) {
    return this.db.prepare(`PRAGMA index_list(${quote(name)})`).all().map(index => ({
      name: index.name, unique: Boolean(index.unique), automatic: index.origin !== 'c',
      columns: this.db.prepare(`PRAGMA index_info(${quote(index.name)})`).all().map(column => column.name ?? '(expression)'),
    }));
  }

  /** The triggers of a table: {name, when}, as in `after insert`. A view's triggers are listed too. */
  triggers(name) {
    this.triggerList ??= this.db.prepare(`SELECT name, tbl_name AS owner, sql FROM sqlite_schema WHERE type = 'trigger' ORDER BY name COLLATE NOCASE`).all();
    return this.triggerList.filter(trigger => trigger.owner === name).map(trigger => ({
      name: trigger.name, when: /\b(before|after|instead\s+of)\s+(insert|update|delete)\b/i.exec(trigger.sql ?? '')?.slice(1, 3).join(' ').toLowerCase().replace(/\s+/g, ' ') ?? '',
    }));
  }

  /** The first rows of a table or view for the Overview's cards, as display text; [] when it cannot be read. */
  sample(name, count = 3) {
    try {
      const {columns} = this.describe(name);
      if (!columns.length) return {columns, rows: [], kinds: []};
      const statement = this.db.prepare(`SELECT ${selectList(columns).replaceAll('?LIMIT', String(sampleLimit + 1))} FROM ${quote(name)} LIMIT ${count}`);
      statement.setReadBigInts(true);
      const cells = statement.all().map(row => cellsOf(row, columns.length, sampleLimit));
      return {columns, rows: cells.map(row => row.values), kinds: cells.map(row => row.kinds)};
    } catch {
      return {columns: [], rows: [], kinds: []};
    }
  }

  /** How many indexes the tables have, those the engine makes for a key or UNIQUE included. */
  indexCount() {
    let total = 0;
    for (const {name, type} of this.objects) {
      if (type === 'table') total += this.db.prepare(`PRAGMA index_list(${quote(name)})`).all().length;
    }
    return total;
  }

  /** A quick guess of the rows in a table, the largest rowid; null where that is not known. */
  estimate(name) {
    if (!this.describe(name).rowid) return null;
    const row = this.db.prepare(`SELECT max(rowid) AS n FROM ${quote(name)}`).get();
    return Number(row?.n ?? 0);
  }

  /** The exact number of rows, which reads the whole table when nothing narrower can answer. */
  count(name) {
    return Number(this.db.prepare(`SELECT count(*) AS n FROM ${quote(name)}`).get().n);
  }

  /** Rows of a table as the panel shows them: every column, with a long text cut at `limit`. */
  records(name, where, params, count, limit = recordLimit) {
    const {columns, rowid} = this.describe(name);
    if (!columns.length) return [];
    const statement = this.db.prepare(`SELECT ${rowid ? 'rowid AS rid, ' : ''}${selectList(columns)} FROM ${quote(name)}${where ? ' WHERE ' + where : ''} LIMIT ${count}`
      .replaceAll('?LIMIT', String(limit + 1)));
    statement.setReadBigInts(true);
    return statement.all(...params).map(row => ({...cellsOf(row, columns.length, limit), rowid: row.rid}));
  }

  /** The row that has these values in these columns, or null. */
  find(name, columns, values) {
    return this.records(name, columns.map(column => `${quote(column)} = ?`).join(' AND '), values, 1)[0] ?? null;
  }

  /** The rows that point to a record through a foreign key, and how many they are when that is quick to find out. */
  referrers(edge, record, {count = false, rows = 5} = {}) {
    const info = this.describe(edge.to);
    const values = edge.toColumns.map(column => record.values[info.columns.findIndex(item => item.name === column)]);
    const kinds = edge.toColumns.map(column => record.kinds[info.columns.findIndex(item => item.name === column)]);
    if (kinds.includes('null') || kinds.includes('blob')) return {count: 0, rows: [], values};
    const where = edge.columns.map(column => `${quote(column)} = ?`).join(' AND ');
    const found = this.records(edge.from, where, values, rows);
    const indexed = this.describe(edge.from).indexed.has(edge.columns[0]);
    let total = null;
    if (found.length < rows) total = found.length;
    else if (indexed || count) {
      total = Number(this.db.prepare(`SELECT count(*) AS n FROM ${quote(edge.from)} WHERE ${where}`).get(...values).n);
    }
    return {count: total, rows: found, values, indexed};
  }

  /** How many rows come before a record in the order the table is shown in, or null when it has no order of its own. */
  position(name, record) {
    const info = this.describe(name);
    if (info.rowid) {
      return Number(this.db.prepare(`SELECT count(*) AS n FROM ${quote(name)} WHERE rowid < ?`).get(record.rowid).n);
    }
    if (!info.key.length) return null;
    const columns = info.key.map(quote).join(', ');
    const values = info.key.map(column => record.values[info.columns.findIndex(item => item.name === column)]);
    const marks = info.key.map(() => '?').join(', ');
    return Number(this.db.prepare(`SELECT count(*) AS n FROM ${quote(name)} WHERE (${columns}) < (${marks})`).get(...values).n);
  }

  /** Whether a table has a row with this rowid. */
  hasRow(name, rowid) {
    return Boolean(this.db.prepare(`SELECT 1 FROM ${quote(name)} WHERE rowid = ? LIMIT 1`).get(rowid));
  }

  /** A row's own name, from a column called name, title or the like; else its key, as #3. */
  title(name, record) {
    const {columns, key} = this.describe(name);
    const named = columns.findIndex((column, at) => /^(name|title|label|username|full_?name|email)$/i.test(column.name) && record.kinds[at] === 'text');
    if (named >= 0) return record.values[named];
    const parts = (key.length ? key : [columns[0]?.name]).map(part => record.values[columns.findIndex(column => column.name === part)] ?? '');
    return '#' + parts.join('-');
  }

  /** What names a row in a list: its name, else its first text that is not a key, else its key. */
  label(name, record) {
    const {columns, foreignKeys} = this.describe(name);
    const links = new Set(foreignKeys.flatMap(key => key.from));
    const named = columns.findIndex((column, at) => /^(name|title|label|username|full_?name|email)$/i.test(column.name) && record.kinds[at] === 'text');
    if (named >= 0) return record.values[named];
    const index = columns.findIndex((column, at) => !column.key && !links.has(column.name) && record.kinds[at] === 'text');
    if (index >= 0) return record.values[index];
    const key = columns.findIndex(column => column.key);
    return '#' + (record.values[key >= 0 ? key : 0] ?? '');
  }

  /** A few more values of a row, to tell rows with the same name apart. */
  detail(name, record) {
    const {columns, foreignKeys} = this.describe(name);
    const links = new Set(foreignKeys.flatMap(key => key.from));
    const label = this.label(name, record);
    const parts = [];
    for (let index = 0; index < columns.length && parts.length < 2; index++) {
      const column = columns[index];
      if (column.key || links.has(column.name) || record.kinds[index] === 'null' || record.kinds[index] === 'blob') continue;
      if (record.values[index] === label) continue;
      parts.push(record.values[index].slice(0, 28));
    }
    return parts.join(' · ');
  }

  table(name, options) {
    return new SqliteTable(this, name, options);
  }

  close() {
    this.db.close();
  }
}

/**
 * A table or view as the grid reads it: row 0 is the headings, the rest are the rows that match
 * the filter, in the order asked for. It has what a spreadsheet table has (counts, rows, a cell's
 * text, sort, find) and the state of the filter.
 */
export class SqliteTable {
  /** `filter` is what was typed; `sort` is {column, direction}. Throws the engine's message when the filter is wrong. */
  constructor(database, name, {filter = '', sort = null} = {}) {
    this.database = database;
    this.name = name;
    this.filter = filter.trim();
    this.sorted = sort;
    const {columns, rowid} = database.describe(name);
    this.columns = columns;
    this.columnCount = columns.length;
    this.blocks = new Map();
    const keys = columns.filter(column => column.key).sort((a, b) => a.key - b.key).map(column => quote(column.name));
    const base = rowid ? 'rowid' : keys.join(', ');
    const order = [sort ? `${quote(columns[sort.column].name)} ${sort.direction < 0 ? 'DESC' : 'ASC'}` : '', base]
      .filter(Boolean).join(', ');
    this.order = order ? `ORDER BY ${order}` : '';
    this.params = [];
    this.where = '';
    if (this.filter) {
      if (isPlainSearch(this.filter)) {
        const escaped = this.filter.replace(/[\\%_]/g, character => '\\' + character);
        this.where = 'WHERE (' + columns.map(column => `CAST(${quote(column.name)} AS TEXT) LIKE ?1 ESCAPE '\\'`).join(' OR ') + ')';
        this.params = [`%${escaped}%`];
      } else {
        const problem = checkCondition(this.filter);
        if (problem) throw new Error(problem);
        // The text goes between its own lines so that a line comment ends there, and
        // the parentheses keep anything after it from being read as another clause.
        this.where = `WHERE (\n${this.filter}\n)`;
      }
    }
    this.select = selectList(columns);
    try {
      this.total = Number(this.run(`SELECT count(*) AS n FROM ${quote(name)} ${this.where}`)[0].n);
    } catch (error) {
      throw new Error(describe(error));
    }
    this.rowCount = this.total + 1;
  }

  run(sql, params = this.params) {
    const statement = this.database.db.prepare(sql);
    statement.setReadBigInts(true);
    return statement.all(...params);
  }

  /** Rows `offset`.. as display text and the SQLite type of each cell. */
  fetch(offset, count, limit) {
    if (!this.columnCount) return {values: [], kinds: []};
    const sql = `SELECT ${this.select.replaceAll('?LIMIT', String(limit + 1))} FROM ${quote(this.name)} ${this.where} ${this.order} LIMIT ${count} OFFSET ${offset}`;
    const values = [];
    const kinds = [];
    for (const row of this.run(sql)) {
      const cells = cellsOf(row, this.columnCount, limit);
      values.push(cells.values);
      kinds.push(cells.kinds);
    }
    return {values, kinds};
  }

  block(index) {
    let block = this.blocks.get(index);
    if (block) {
      // Most recently used last.
      this.blocks.delete(index);
    } else {
      block = this.fetch(index * blockRows, blockRows, cellLimit);
      if (this.blocks.size >= maxBlocks) this.blocks.delete(this.blocks.keys().next().value);
    }
    this.blocks.set(index, block);
    return block;
  }

  /** The cells of some rows, each cut to `limit` characters (what the table draws, by default). */
  rows(firstRow, count, firstColumn, lastColumn, limit = cellLimit) {
    if (firstRow >= this.rowCount || count <= 0) return [];
    const end = Math.min(firstRow + count, this.rowCount);
    const result = [];
    if (firstRow === 0) {
      result.push(this.columns.slice(firstColumn, lastColumn).map(column => column.name));
      firstRow = 1;
    }
    if (firstRow >= end) return result;
    if (limit > cellLimit) {
      // More of a long text than the blocks keep: read these rows again, without keeping them.
      const {values} = this.fetch(firstRow - 1, end - firstRow, limit);
      return result.concat(values.map(row => row.slice(firstColumn, lastColumn)));
    }
    for (let row = firstRow; row < end; row++) {
      const data = row - 1;
      const cells = this.block(Math.floor(data / blockRows)).values[data % blockRows];
      result.push((cells ?? []).slice(firstColumn, lastColumn));
    }
    return result;
  }

  /** The SQLite type of a cell the grid has read, or undefined when it is not in a kept block. */
  kind(row, column) {
    if (row < 1) return undefined;
    const data = row - 1;
    return this.blocks.get(Math.floor(data / blockRows))?.kinds[data % blockRows]?.[column];
  }

  /** One cell with far more of a long text than the table draws, for the expanded card. */
  cellText(row, column) {
    if (row < 1 || row >= this.rowCount || column < 0 || column >= this.columnCount) return '';
    return this.fetch(row - 1, 1, expandedLimit).values[0]?.[column] ?? '';
  }

  /** The rowid of a row of the grid, or null where the table has no rowids or the row is not there. */
  rowidOf(row) {
    if (row < 1 || row >= this.rowCount || !this.database.describe(this.name).rowid) return null;
    const found = this.run(`SELECT rowid AS rid FROM ${quote(this.name)} ${this.where} ${this.order} LIMIT 1 OFFSET ${row - 1}`)[0];
    return found ? found.rid : null;
  }

  /** A row of the grid as the record panel shows it: every column in full, as far as the panel keeps it. */
  record(row) {
    if (row < 1 || row >= this.rowCount) return null;
    const {values, kinds} = this.fetch(row - 1, 1, recordLimit);
    return values.length ? {values: values[0], kinds: kinds[0]} : null;
  }

  /** The number the gutter shows for a row of the grid: its place among the rows. */
  sourceRow(row) {
    return row - 1;
  }

  get sortable() {
    return true;
  }

  /**
   * The cells that hold `query` (lowercase), in the order the grid shows them. One statement
   * reads the rows once, from the first to the last: reading them by block with OFFSET would
   * start over from the first row each time, and take longer the further it went.
   */
  *find(query, limit = Infinity) {
    if (!this.columnCount || limit <= 0) return;
    const sql = `SELECT ${this.select.replaceAll('?LIMIT', String(cellLimit + 1))} FROM ${quote(this.name)} ${this.where} ${this.order}`;
    const statement = this.database.db.prepare(sql);
    statement.setReadBigInts(true);
    let row = 0;
    let matches = 0;
    for (const record of statement.iterate(...this.params)) {
      row++;
      const {values} = cellsOf(record, this.columnCount, cellLimit);
      for (let column = 0; column < this.columnCount; column++) {
        if (!values[column].toLowerCase().includes(query)) continue;
        yield {row, column};
        if (++matches >= limit) return;
      }
    }
  }
}

export function openDatabase(source) {
  const head = source.read(0, magic.length);
  if (source.length === 0) throw new Error('This file is empty, so it holds no SQLite database.');
  if (!head.equals(magic)) throw new Error('This file is not a SQLite database.');
  return new Database(source.path);
}
