// Builds small SQLite files for the tests with the engine that the preview reads them with.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';

/** Writes a database and returns its path and a function that removes it. */
export function makeDatabase(build) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'loog-sqlite-test-'));
  const file = path.join(folder, 'test.sqlite');
  const db = new DatabaseSync(file);
  try {
    build(db);
  } finally {
    db.close();
  }
  return {file, remove: () => fs.rmSync(folder, {recursive: true, force: true})};
}

/** customers, orders (with a foreign key), a view, and a table with every kind of value. */
export function shopDatabase() {
  return makeDatabase(db => {
    db.exec(`
      CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT NOT NULL, city TEXT, vip INTEGER DEFAULT 0);
      CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER REFERENCES customers(id), total REAL, status TEXT, note TEXT);
      CREATE VIEW paid AS SELECT id, total FROM orders WHERE status = 'paid';
      CREATE TABLE "odd ""name""" (a, b);
      CREATE TABLE keyed (a TEXT, b INTEGER, PRIMARY KEY (a, b)) WITHOUT ROWID;
      CREATE TABLE kinds (n, i INTEGER, r REAL, t TEXT, b BLOB);
    `);
    const customer = db.prepare('INSERT INTO customers (name, city, vip) VALUES (?, ?, ?)');
    for (let index = 1; index <= 30; index++) customer.run(`Customer ${index}`, index % 3 ? '广州' : 'Oslo', index % 5 === 0 ? 1 : 0);
    const order = db.prepare('INSERT INTO orders (customer_id, total, status, note) VALUES (?, ?, ?, ?)');
    for (let index = 1; index <= 500; index++) {
      order.run((index % 30) + 1, index * 1.5, index % 4 ? 'paid' : 'open', index % 50 === 0 ? 'x'.repeat(3000) : null);
    }
    db.prepare('INSERT INTO "odd ""name""" VALUES (1, 2)').run();
    db.prepare('INSERT INTO keyed VALUES (?, ?)').run('b', 2);
    db.prepare('INSERT INTO keyed VALUES (?, ?)').run('a', 9);
    db.prepare('INSERT INTO kinds VALUES (?, ?, ?, ?, ?)').run(null, 9007199254740993n, 2.5, 'text', Buffer.from([1, 2, 3]));
  });
}
