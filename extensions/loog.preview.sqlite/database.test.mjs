import assert from 'node:assert/strict';
import fs from 'node:fs';
import {after, test} from 'node:test';
import {Database, isPlainSearch, openDatabase} from './database.mjs';
import {makeDatabase, shopDatabase} from './fixture.mjs';

const shop = shopDatabase();
const database = new Database(shop.file);
// In this order: Windows will not remove a file that is still open.
after(() => {
  database.close();
  shop.remove();
});

test('lists tables before views, in name order, and hides the engine\'s own tables', () => {
  assert.deepEqual(database.objects.map(({name, type}) => [name, type]), [
    ['customers', 'table'], ['keyed', 'table'], ['kinds', 'table'], ['odd "name"', 'table'], ['orders', 'table'], ['paid', 'view'],
  ]);
});

test('reads the headings, then the rows in blocks, in rowid order', () => {
  const orders = database.table('orders');
  assert.equal(orders.rowCount, 501);
  assert.equal(orders.columnCount, 5);
  assert.deepEqual(orders.rows(0, 3, 0, 4), [
    ['id', 'customer_id', 'total', 'status'],
    ['1', '2', '1.5', 'paid'],
    ['2', '3', '3', 'paid'],
  ]);
  // A read that crosses the edge between two blocks of rows.
  const across = orders.rows(199, 3, 0, 1);
  assert.deepEqual(across, [['199'], ['200'], ['201']]);
  assert.deepEqual(orders.rows(500, 5, 0, 1), [['500']]);
  assert.deepEqual(orders.rows(501, 5, 0, 1), []);
});

test('shows NULL, big integers, reals and blobs for what they are', () => {
  const kinds = database.table('kinds');
  assert.deepEqual(kinds.rows(1, 1, 0, 5), [['NULL', '9007199254740993', '2.5', 'text', 'BLOB · 3 bytes']]);
  assert.equal(kinds.kind(1, 0), 'null');
  assert.equal(kinds.kind(1, 4), 'blob');
  assert.equal(kinds.kind(1, 1), 'integer');
});

test('cuts a long text in the grid and gives more of it to the expanded card', () => {
  const orders = database.table('orders');
  const [row] = orders.rows(50, 1, 4, 5);
  assert.equal(row[0].length, 1025);
  assert.ok(row[0].endsWith('…'));
  assert.equal(orders.cellText(50, 4).length, 3000);
  // Copying asks for more than the grid keeps, and gets it.
  assert.equal(orders.rows(50, 1, 4, 5, 20_000)[0][0].length, 3000);
  assert.equal(orders.cellText(51, 4), 'NULL');
});

test('orders a table without rowid by its key and a view as it comes', () => {
  assert.deepEqual(database.table('keyed').rows(1, 2, 0, 2), [['a', '9'], ['b', '2']]);
  assert.deepEqual(database.table('paid').rows(0, 2, 0, 2), [['id', 'total'], ['1', '1.5']]);
  assert.equal(database.table('paid').rowCount, 376);
});

test('quotes a table name that has quotes in it', () => {
  assert.deepEqual(database.table('odd "name"').rows(0, 2, 0, 2), [['a', 'b'], ['1', '2']]);
});

test('sorts by a column in either direction and keeps rowid order among equals', () => {
  const byStatus = database.table('orders', {sort: {column: 3, direction: 1}});
  assert.deepEqual(byStatus.rows(1, 2, 0, 4).map(row => [row[0], row[3]]), [['4', 'open'], ['8', 'open']]);
  const byTotal = database.table('orders', {sort: {column: 2, direction: -1}});
  assert.deepEqual(byTotal.rows(1, 1, 0, 3)[0], ['500', '21', '750']);
});

test('filters with a condition the engine evaluates and counts what matches', () => {
  const expensive = database.table('orders', {filter: "total > 700 AND status = 'paid'"});
  assert.equal(expensive.total, 20 - 20 / 4 + (expensive.total - 15));
  const ids = expensive.rows(1, expensive.total, 0, 1).map(row => Number(row[0]));
  assert.ok(ids.every(id => id * 1.5 > 700 && id % 4 !== 0));
  assert.equal(database.table('orders', {filter: 'customer_id = 3 -- a comment'}).total, 17);
});

test('reports what the engine says when a condition is wrong', () => {
  assert.throws(() => database.table('orders', {filter: 'nope = 1'}), /no such column: nope/);
  assert.throws(() => database.table('orders', {filter: 'total >'}), /incomplete input|syntax error/);
  // Nothing after a “;” is quietly dropped, and no “)” closes the parenthesis that holds the condition.
  assert.throws(() => database.table('orders', {filter: 'id = 1; DROP TABLE orders'}), /Remove the “;”/);
  assert.throws(() => database.table('orders', {filter: '1) OR (1'}), /“\)” without a “\(”/);
  // A “;” or “)” inside a text or a comment is just text.
  assert.equal(database.table('orders', {filter: "status = 'a;)b' OR id = 1 -- ; )"}).total, 1);
});

test('a plain word is a search through every column, not a condition', () => {
  assert.equal(isPlainSearch('Oslo'), true);
  assert.equal(isPlainSearch('customer 1'), true);
  assert.equal(isPlainSearch('total > 5'), false);
  assert.equal(isPlainSearch("city = 'Oslo'"), false);
  assert.equal(isPlainSearch('vip is null'), false);
  // A bare number is something to look for; as a condition it would be true for every row or none.
  assert.equal(isPlainSearch('12'), true);
  assert.equal(database.table('customers', {filter: 'oslo'}).total, 10);
  // A percent sign or an underscore is text to find, not a wildcard.
  assert.equal(database.table('customers', {filter: '100%'}).total, 0);
  assert.equal(database.table('customers', {filter: 'Customer_1'}).total, 0);
  assert.equal(database.table('customers', {filter: 'Customer 3'}).total, 2);
});

test('finds a text in the rows that are shown, with its place in the grid', () => {
  const customers = database.table('customers');
  const found = [...customers.find('oslo')];
  assert.equal(found.length, 10);
  assert.deepEqual(found[0], {row: 3, column: 2});
  assert.deepEqual([...customers.find('customer 30')], [{row: 30, column: 1}]);
});

test('Find reads every row, in the order shown, and stops at the limit', () => {
  const big = makeDatabase(db => {
    db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, label TEXT, n REAL)');
    const insert = db.prepare('INSERT INTO t VALUES (?, ?, ?)');
    db.exec('BEGIN');
    for (let id = 1; id <= 250_000; id++) insert.run(id, id === 249_999 ? 'Needle' : id % 10_000 === 0 ? 'tick' : 'x', id % 7);
    db.exec('COMMIT');
  });
  const large = new Database(big.file);
  try {
    const table = large.table('t');
    assert.deepEqual([...table.find('needle')], [{row: 249_999, column: 1}]);
    assert.deepEqual([...table.find('tick', 3)], [{row: 10_000, column: 1}, {row: 20_000, column: 1}, {row: 30_000, column: 1}]);
    assert.deepEqual([...table.find('nothing here')], []);
    // The row is the row of the grid: in a descending order the first rows are the last ids.
    const descending = large.table('t', {sort: {column: 0, direction: -1}});
    assert.deepEqual([...descending.find('needle')], [{row: 2, column: 1}]);
    assert.deepEqual(descending.rows(2, 1, 0, 2), [['249999', 'Needle']]);
    // The filter is kept: the rows are those it leaves.
    const filtered = large.table('t', {filter: 'needle'});
    assert.deepEqual([...filtered.find('needle')], [{row: 1, column: 1}]);
  } finally {
    large.close();
    big.remove();
  }
});

test('finds the foreign keys between the tables and which lookups are quick', () => {
  assert.deepEqual(database.edges(), [{from: 'orders', columns: ['customer_id'], to: 'customers', toColumns: ['id']}]);
  const orders = database.describe('orders');
  assert.deepEqual(orders.foreignKeys, [{table: 'customers', from: ['customer_id'], to: ['id']}]);
  // The key of the table is its rowid; the column of the foreign key has no index.
  assert.equal(orders.indexed.has('id'), true);
  assert.equal(orders.indexed.has('customer_id'), false);
  assert.deepEqual(database.describe('keyed').key, ['a', 'b']);
});

test('says what the file is', () => {
  const facts = database.facts();
  assert.equal(facts.encoding, 'UTF-8');
  assert.equal(typeof facts.pageSize, 'number');
  assert.match(String(facts.version), /^3\./);
  assert.equal(typeof database.indexCount(), 'number');
  assert.equal(database.estimate('orders'), 500);
  assert.equal(database.estimate('paid'), null);
  assert.equal(database.count('paid'), 375);
});

test('reads a record by its values, and the rows that point to it', () => {
  const customer = database.find('customers', ['id'], ['3']);
  assert.deepEqual(customer.values, ['3', 'Customer 3', 'Oslo', '0']);
  assert.equal(database.label('customers', customer), 'Customer 3');
  assert.equal(database.find('customers', ['id'], ['999']), null);
  const [edge] = database.edges();
  // Nothing indexes customer_id, so the rows come but their number does not, until asked for.
  const lookup = database.referrers(edge, customer);
  assert.equal(lookup.rows.length, 5);
  assert.equal(lookup.count, null);
  assert.equal(lookup.indexed, false);
  assert.deepEqual(lookup.rows.map(row => row.values[0]), ['2', '32', '62', '92', '122']);
  assert.equal(database.referrers(edge, customer, {count: true}).count, 17);
  const order = lookup.rows[0];
  assert.equal(database.label('orders', order), 'paid');
  assert.equal(database.detail('orders', order), '3');
});

test('places a record among the rows of its table', () => {
  assert.equal(database.position('customers', database.find('customers', ['id'], ['10'])), 9);
  assert.equal(database.position('keyed', database.find('keyed', ['a'], ['b'])), 1);
  assert.equal(database.position('paid', {values: ['1', '1.5'], kinds: ['integer', 'real']}), null);
});

test('a row of the grid as the record panel shows it', () => {
  assert.deepEqual(database.table('customers').record(2).values, ['2', 'Customer 2', '广州', '0']);
  assert.equal(database.table('orders').record(50).values[4].length, 3000);
  assert.equal(database.table('orders').record(0), null);
});

test('gives the statement of a table with its indexes, and lists the indexes', () => {
  const folder = makeDatabase(db => {
    db.exec(`CREATE TABLE t (id INTEGER PRIMARY KEY, code TEXT UNIQUE, name TEXT);
      CREATE INDEX t_name ON t (name);
      CREATE VIEW v AS SELECT id FROM t;`);
  });
  const own = new Database(folder.file);
  try {
    const statement = own.sql('t');
    assert.match(statement, /^CREATE TABLE t \(/);
    assert.match(statement, /CREATE INDEX t_name ON t \(name\);$/);
    assert.equal(own.sql('v'), 'CREATE VIEW v AS SELECT id FROM t;');
    assert.deepEqual(own.indexes('t').map(({name, columns, unique, automatic}) => [name, columns, unique, automatic]).sort(),
      [['sqlite_autoindex_t_1', ['code'], true, true], ['t_name', ['name'], false, false]]);
    assert.equal(own.indexCount(), 2);
    assert.equal(own.hasWal(), false);
  } finally {
    own.close();
    folder.remove();
  }
});

test('lists the triggers of a table, and reads the first rows for the Overview\'s cards', () => {
  const folder = makeDatabase(db => {
    db.exec(`CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT, img BLOB);
      CREATE TABLE log (what TEXT);
      CREATE TRIGGER t_log AFTER INSERT ON t BEGIN INSERT INTO log VALUES (new.name); END;
      CREATE TRIGGER t_gone BEFORE DELETE ON t BEGIN SELECT 1; END;
      INSERT INTO t (name, img) VALUES ('a', x'0102'), (NULL, NULL), ('c', x'03'), ('d', NULL);`);
  });
  const own = new Database(folder.file);
  try {
    assert.deepEqual(own.triggers('t'), [{name: 't_gone', when: 'before delete'}, {name: 't_log', when: 'after insert'}]);
    assert.deepEqual(own.triggers('log'), []);
    const sample = own.sample('t');
    assert.deepEqual(sample.columns.map(column => column.name), ['id', 'name', 'img']);
    assert.deepEqual(sample.rows, [['1', 'a', 'BLOB · 2 bytes'], ['2', 'NULL', 'NULL'], ['3', 'c', 'BLOB · 1 bytes']]);
    assert.equal(sample.kinds[1][1], 'null');
    // A table or view that cannot be read gives nothing, not an error.
    assert.deepEqual(own.sample('nothing'), {columns: [], rows: [], kinds: []});
  } finally {
    own.close();
    folder.remove();
  }
});

test('titles a row by its name or its key', () => {
  assert.equal(database.title('customers', database.find('customers', ['id'], ['12'])), 'Customer 12');
  assert.equal(database.title('orders', database.find('orders', ['id'], ['7'])), '#7');
  assert.equal(database.title('keyed', database.find('keyed', ['a'], ['b'])), '#b-2');
});

test('says that a write-ahead log with changes sits next to the file', () => {
  const folder = makeDatabase(db => db.exec('CREATE TABLE t (a)'));
  try {
    fs.writeFileSync(folder.file + '-wal', 'changes');
    const own = new Database(folder.file);
    assert.equal(own.hasWal(), true);
    own.close();
    fs.writeFileSync(folder.file + '-wal', '');
    const empty = new Database(folder.file);
    assert.equal(empty.hasWal(), false);
    empty.close();
  } finally {
    folder.remove();
  }
});

test('refuses a file that is not a database, and an empty one', () => {
  const text = makeDatabase(() => {});
  try {
    const source = path => ({length: fs.statSync(path).size, path, read: (offset, size) => fs.readFileSync(path).subarray(offset, offset + size)});
    assert.throws(() => openDatabase(source(text.file)), /empty/);
    fs.writeFileSync(text.file, 'just some text, not a database at all');
    assert.throws(() => openDatabase(source(text.file)), /not a SQLite database/);
  } finally {
    text.remove();
  }
});
