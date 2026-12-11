import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {after, test} from 'node:test';
import {pathToFileURL} from 'node:url';
import {extractPackage} from '../../scripts/lib/archive.mjs';
import {artifactName, hostPlatform} from '../../scripts/lib/platform.mjs';
import {frames, previewTheme, runWorker} from '../../scripts/lib/preview/test-wire.mjs';
import {removeUnder} from '../../scripts/lib/util.mjs';
import {makeDatabase, shopDatabase} from './fixture.mjs';

const here = import.meta.dirname;
const work = path.join(here, '.work');
const manifest = JSON.parse(fs.readFileSync(path.join(here, 'manifest.json'), 'utf8'));
fs.mkdirSync(work, {recursive: true});
const cleanUp = folder => {
  try {
    removeUnder(work, folder);
  } catch (error) {
    // The native canvas library, loaded below, stays locked on Windows until this process
    // exits. The next run removes the folder.
    if (!['EPERM', 'EBUSY'].includes(error.code)) throw error;
  }
};
for (const old of fs.readdirSync(work).filter(name => name.startsWith('test-'))) cleanUp(path.join(work, old));
const temporary = fs.mkdtempSync(path.join(work, 'test-'));
const shop = shopDatabase();
const views = [];
after(() => {
  // In this order: Windows will not remove a file that is still open.
  for (const view of views) view.dispose();
  shop.remove();
  cleanUp(temporary);
});
const extension = await extractPackage(path.join(here, 'dist', artifactName(manifest.id, manifest.version, hostPlatform())), temporary, manifest.id);
// Import before the first test is declared: the runner starts, and cleans up, while a later await waits.
const {SqliteView} = await import(pathToFileURL(path.join(extension, 'view.mjs')));
const {Database} = await import(pathToFileURL(path.join(extension, 'database.mjs')));

const viewport = {width: 900, height: 520};
const key = (name, modifiers = {}) => ({kind: 'key', key: name, ctrl: false, shift: false, alt: false, meta: false, ...modifiers});
const launch = (events = [], file = shop.file, flags = ['--no-warnings']) => runWorker(extension, {
  file, open: {viewport, ticks: true, copy: true, paste: true}, events, flags, timeout: 30_000, maxBuffer: 32 * 1024 * 1024,
});
// The navigator: 236 px wide; the file card (44 px), then the tables and the views, 26 px each, all closed.
const navY = {Overview: 34, customers: 99, keyed: 125, kinds: 151, 'odd "name"': 177, orders: 203, paid: 263};
const openPage = name => ({kind: 'pointer', phase: 'down', button: 'primary', x: 60, y: navY[name]});
const details = replies => [...replies].reverse().find(reply => reply.status)?.status.items.find(item => item.id === 'details')?.text;

test('opens the file by path, draws the overview first and names it in the status bar', () => {
  const result = launch();
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr.toString());
  const [first] = frames(result.stdout);
  assert.deepEqual([first.width, first.height], [viewport.width, viewport.height]);
  assert.deepEqual(first.status.items.map(item => [item.id, item.text]).filter(([, text]) => text),
    [['file-type', 'SQLite'], ['details', '概览 · 5 张表 · 1 个视图'], ['readonly', '只读']]);
  // The tables are counted between redraws, so the host is asked for a tick at once.
  assert.equal(first.wake, 30);
  // Nothing at all is written to stderr: the engine's warning is turned off by the manifest's flag.
  assert.equal(result.stderr.toString(), '');
});

test('the open SQLite view repaints the navigator and grid when the host switches themes', () => {
  const first = previewTheme({background: '#EBE4E8', panel: '#D9DEDA'});
  const next = previewTheme({background: '#212A26', panel: '#303449', foreground: '#FCFCFC'});
  const result = runWorker(extension, {
    file: shop.file, open: {viewport, theme: first},
    events: [openPage('customers'), {kind: 'theme', theme: next}],
    flags: ['--no-warnings'], timeout: 30_000, maxBuffer: 12 * 1024 * 1024,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr.toString());
  const [overview, table, themedTable] = frames(result.stdout);
  const pixel = (frame, x, y) => {
    const i = (y * frame.width + x) * 4;
    return Array.from(frame.data.subarray(i, i + 4));
  };
  assert.deepEqual(pixel(overview, 3, 510), [218, 222, 217, 255]);
  assert.deepEqual(pixel(table, 3, 510), [218, 222, 217, 255]);
  assert.deepEqual(pixel(themedTable, 3, 510), [73, 52, 48, 255]);
  assert.deepEqual(pixel(table, 880, 40), [232, 228, 235, 255]);
  assert.deepEqual(pixel(themedTable, 880, 40), [38, 42, 33, 255]);
  assert.match(details([table]), /^customers/);
  assert.equal(themedTable.status, undefined);
});

test('the counts of the overview come one table at a time, and the timer stops when they are done', () => {
  const result = launch(Array.from({length: 6}, () => ({kind: 'tick'})));
  assert.equal(result.status, 0, result.stderr.toString());
  const replies = frames(result.stdout);
  for (let index = 1; index <= 5; index++) {
    assert.ok(replies[index].data.length > 0, `tick ${index} draws a count`);
    assert.equal(replies[index].wake, index < 5 ? 30 : undefined);
  }
  assert.equal(replies[6].data.length, 0, 'nothing is left to count');
});

test('a press in the navigator shows a table, another press another, and an empty place changes nothing', () => {
  // The table shown opens out, so the rows below it move: the table above the first one is pressed second.
  const result = launch([openPage('keyed'), openPage('customers'), {kind: 'pointer', phase: 'down', button: 'primary', x: 60, y: 480}]);
  assert.equal(result.status, 0, result.stderr.toString());
  const replies = frames(result.stdout);
  assert.match(replies[1].status.items.find(item => item.id === 'details').text, /^keyed · 2 行 × 2 列/);
  assert.match(replies[2].status.items.find(item => item.id === 'details').text, /^customers · 30 行 × 4 列/);
  assert.equal(replies[3].data.length, 0);
});

test('the filter box takes text to find and a condition, and says what the engine says when one is wrong', () => {
  const edit = text => ({kind: 'text', id: 'filter', event: 'commit', text});
  const result = launch([
    openPage('customers'),
    key('l', {ctrl: true}),
    edit('oslo'),
    key('Enter'),
    key('a', {ctrl: true}),
    edit("city = 'Oslo' and vip = 1"),
    key('Enter'),
    key('a', {ctrl: true}),
    edit('nope = 1'),
    key('Enter'),
    key('Escape'),
  ]);
  assert.equal(result.status, 0, result.stderr.toString());
  const replies = frames(result.stdout);
  // The first reply after the shortcut registers the text control.
  assert.equal(replies[2].text_input.id, 'filter');
  assert.equal(replies[2].text_input.state, 'active');
  assert.match(details(replies.slice(0, 5)), /^customers · 10 行 × 4 列 · 已筛选/);
  assert.match(details(replies.slice(0, 8)), /^customers · 2 行 × 4 列 · 已筛选/);
  assert.match(details(replies.slice(0, 11)), /no such column: nope/);
  // Escape puts back what is in force, and the control is released.
  assert.equal(replies.at(-1).text_input.state, 'inactive');
});

test('a file that is not a database is reported, and nothing is drawn', () => {
  const fake = path.join(temporary, 'fake.sqlite');
  fs.writeFileSync(fake, 'this is only text, long enough to not be a database header');
  const result = launch([], fake);
  assert.equal(result.status, 1);
  assert.equal(result.stdout.length, 0);
  assert.match(result.stderr.toString(), /not a SQLite database/);
});

test('works with the engine of the Node that is installed, without the flag that hides its warning', () => {
  const result = launch([], shop.file, []);
  assert.equal(result.status, 0, result.stderr.toString());
});

// ---- the view itself ----

const make = (size = {width: 900, height: 500}, file = shop.file) => {
  const view = new SqliteView(new Database(file), size, {name: 'shop.db', size: 40960});
  view.host = {ticks: true, copy: true, paste: true};
  views.push(view);
  return view;
};
const pointer = (view, phase, x, y) => view.handle({kind: 'pointer', phase, button: 'primary', x, y, shift: false});
const press = (view, x, y) => {
  pointer(view, 'down', x, y);
  pointer(view, 'up', x, y);
};
const customers = 0;
const orders = 4;
/** A cell of the table on screen, in the coordinates of the window. */
const cellAt = (view, row, column = 0) => {
  const {content} = view.layout();
  const grid = view.grid.layout();
  const positions = view.grid.columns.positions();
  return [content.x + grid.left + positions[column] + 10 - view.grid.x, content.y + grid.top + (row - 1) * view.grid.rowHeight + view.grid.rowHeight / 2 - view.grid.y];
};
const gutterAt = (view, row) => [view.layout().content.x + 20, cellAt(view, row)[1]];
/** A place in the panel, from its hit. */
const hitPoint = (view, type) => {
  const rect = view.layout().panel;
  const layout = view.record.layout(rect.width, rect.height);
  const hit = layout.hits.find(item => item.target.type === type);
  assert.ok(hit, `the panel has a ${type} hit`);
  return [rect.x + hit.x + 24, rect.y + 46 + hit.y - view.record.y + 4];
};
const barPoint = (view, button) => {
  const rect = view.layout().panel;
  const box = view.record.layout(rect.width, rect.height).bar[button];
  return [rect.x + box.x + box.width / 2, rect.y + box.y + box.height / 2];
};
const label = view => view.record.entry.label;
const nav = (view, name) => {
  const item = view.navigator.plan(view.entries()).items.find(row => row.page === name);
  return [60, view.layout().nav.y + item.y + 10];
};
/** A place in the head of the card of a table on the Overview, scrolled into view. */
const overviewCard = (view, name) => {
  const {content} = view.layout();
  const size = {width: content.width, height: content.height};
  const card = view.overview.plan(size.width).cards.find(item => item.entry.name === name);
  view.overview.scroll(card.y - 20 - view.overview.y, size);
  return [content.x + card.x + 60, content.y + card.y - view.overview.y + 10];
};

test('the overview knows its tables, how they point at each other, and counts them on tick', () => {
  const view = make();
  assert.equal(view.page.t, null);
  const {overview} = view;
  assert.equal(overview.pending, 5);
  assert.equal(view.wake(), 30);
  // Before counting, a table says what its largest rowid says.
  assert.equal(overview.rowsText(overview.entries[orders]), '≈500');
  let ticks = 0;
  while (view.tick()) ticks++;
  assert.equal(ticks, 5);
  assert.equal(view.wake(), undefined);
  assert.deepEqual(overview.entries.map(entry => [entry.name, overview.rowsText(entry)]),
    [['customers', '30'], ['keyed', '2'], ['kinds', '1'], ['odd "name"', '1'], ['orders', '500'], ['paid', '']]);
  const byName = name => overview.entries.find(entry => entry.name === name);
  assert.deepEqual(byName('orders').to, ['customers']);
  assert.deepEqual(byName('customers').by, ['orders']);
  assert.equal(overview.edges.length, 1);
  assert.equal(overview.totals(), '534');
  assert.equal(view.status().items.find(item => item.id === 'details').text, '概览 · 5 张表 · 1 个视图');
  // The navigator lists the same counts.
  assert.deepEqual(view.entries().map(entry => entry.count), ['30', '2', '1', '1', '500', '']);
});

test('the navigator and the cards of the overview open a table; Back, the header and Alt+Left return', () => {
  const view = make();
  press(view, ...nav(view, 'orders'));
  assert.equal(view.page.t, 'orders');
  assert.equal(view.grid.name, 'orders');
  assert.equal(view.history.length, 0, 'a press in the navigator starts the way again');
  press(view, ...nav(view, null));
  assert.equal(view.page.t, null);
  // A card of the overview is a step that Back can undo.
  press(view, ...overviewCard(view, 'customers'));
  assert.equal(view.page.t, 'customers');
  assert.equal(view.history.length, 1);
  assert.equal(view.headerState(view.layout()).back, 'Overview');
  const header = view.header.layout(view.layout().main.width, view.headerState(view.layout()));
  press(view, view.layout().main.x + header.back.x + 10, header.back.y + 10);
  assert.equal(view.page.t, null);
  press(view, ...overviewCard(view, 'orders'));
  press(view, ...cellAt(view, 3));
  view.handle(key('ArrowLeft', {alt: true}));
  assert.equal(view.page.t, null);
  assert.equal(view.back(), false);
  // The table is as it was left: the same row is selected.
  press(view, ...overviewCard(view, 'orders'));
  assert.equal(view.grid.selectedRow(), 3);
});

test('the header switches the overview between cards and a diagram, and a table between data and schema', () => {
  const view = make();
  const press3 = id => {
    const layout = view.layout();
    const state = view.headerState(layout);
    const item = view.header.layout(layout.main.width, state).switch.items.find(entry => entry.id === id);
    press(view, layout.main.x + item.x + 5, layout.main.y + item.y + 5);
  };
  press3('ov:map');
  assert.equal(view.page.ov, 'map');
  assert.match(view.status().items.find(item => item.id === 'details').text, /关系图/);
  press3('ov:cards');
  assert.equal(view.page.ov, 'cards');
  view.open('orders');
  press3('sub:schema');
  assert.equal(view.page.sub, 'schema');
  assert.equal(view.status().items.find(item => item.id === 'details').text, 'orders · 结构');
  press3('sub:data');
  assert.equal(view.page.sub, 'data');
});

test('a heading\'s sort icon orders the rows by the engine', () => {
  const view = make();
  view.open('customers');
  const {content} = view.layout();
  const grid = view.grid.layout();
  const x = content.x + grid.left + view.grid.columns.positions()[1] - 13;
  press(view, x, content.y + 34 + 20);
  assert.deepEqual(view.grid.sort, {column: 0, direction: 1});
  press(view, x, content.y + 34 + 20);
  assert.equal(view.grid.sort.direction, -1);
});

test('a column that holds a foreign key is drawn as a link', () => {
  const view = make();
  view.open('orders');
  assert.deepEqual([...view.grid.links], [1]);
  view.open('customers');
  assert.deepEqual([...view.grid.links], []);
});

test('a second press on a cell, or a press on a row number, shows the row in the panel', () => {
  const view = make();
  view.open('customers');
  press(view, ...cellAt(view, 3));
  assert.equal(view.panelOpen, false);
  press(view, ...cellAt(view, 3));
  assert.equal(view.panelOpen, true);
  assert.equal(label(view), 'Customer 3');
  // The table keeps what is left; the panel follows the row that is selected.
  assert.equal(view.layout().content.width, 900 - 236 - 320);
  assert.equal(view.grid.size.width, 900 - 236 - 320);
  view.handle(key('ArrowDown'));
  assert.equal(label(view), 'Customer 4');
  view.closePanel();
  press(view, ...gutterAt(view, 7));
  assert.equal(label(view), 'Customer 7');
  // Escape closes the panel before it clears the selection.
  view.handle(key('Escape'));
  assert.equal(view.panelOpen, false);
  assert.ok(view.grid.sel);
  view.handle(key('Enter', {ctrl: true}));
  assert.equal(label(view), 'Customer 7');
  // A new filter, or another table, shuts it: the rows it was about are not the ones on screen.
  view.grid.filter.set('oslo');
  assert.equal(view.grid.applyFilter(), true);
  assert.equal(view.panelOpen, false);
});

test('a foreign key leads to the record it points to, Back returns, and Show in table goes to its row', () => {
  const view = make();
  view.open('orders');
  press(view, ...cellAt(view, 1));
  view.handle(key('Enter', {ctrl: true}));
  const {entry} = view.record;
  assert.equal(entry.table, 'orders');
  assert.equal(entry.outgoing[0].state, 'found');
  assert.equal(entry.outgoing[0].name, 'Customer 2');
  press(view, ...hitPoint(view, 'follow'));
  assert.equal(view.record.depth, 2);
  assert.equal(view.record.entry.table, 'customers');
  assert.equal(label(view), 'Customer 2');
  // The rows that point to this customer; the column has no index, but the table is small.
  const [referrers] = view.record.entry.incoming;
  assert.equal(referrers.lookup.rows.length, 5);
  assert.equal(referrers.lookup.count, null);
  // The button on the bar of the panel goes back.
  press(view, ...barPoint(view, 'back'));
  assert.equal(view.record.depth, 1);
  assert.equal(label(view), 'paid');
  press(view, ...hitPoint(view, 'follow'));
  press(view, ...barPoint(view, 'show'));
  assert.equal(view.page.t, 'customers');
  assert.equal(view.grid.selectedRow(), 2);
  assert.equal(view.panelOpen, true);
  assert.equal(view.record.entry.grid, true);
  assert.equal(label(view), 'Customer 2');
  // Back returns to the table the record was followed from.
  assert.equal(view.back(), true);
  assert.equal(view.page.t, 'orders');
});

test('the rows that refer to a record can be counted, and all of them opened in their table', () => {
  const view = make({width: 900, height: 700});
  view.open('customers');
  press(view, ...cellAt(view, 3));
  view.handle(key('Enter', {ctrl: true}));
  press(view, ...hitPoint(view, 'count'));
  assert.equal(view.record.entry.incoming[0].lookup.count, 17);
  press(view, ...hitPoint(view, 'all'));
  assert.equal(view.page.t, 'orders');
  assert.equal(view.grid.applied, '"customer_id" = 3');
  assert.equal(view.grid.table.total, 17);
  assert.equal(view.panelOpen, false);
  // A referring row is another record of the trail.
  view.navigate('customers');
  press(view, ...cellAt(view, 3));
  view.handle(key('Enter', {ctrl: true}));
  press(view, ...hitPoint(view, 'refer'));
  assert.equal(view.record.entry.table, 'orders');
  assert.equal(view.record.entry.record.values[1], '3');
});

test('the wheel over the panel scrolls the panel and not the table', () => {
  const view = make({width: 900, height: 300});
  view.open('orders');
  press(view, ...cellAt(view, 5));
  view.handle(key('Enter', {ctrl: true}));
  // A row with a long text in the last column: the panel is longer than the window.
  view.grid.selectRow(50);
  view.syncPanel();
  const rect = view.layout().panel;
  const scrolled = view.grid.y;
  pointer(view, 'move', rect.x + 100, 150);
  view.handle({kind: 'wheel', x: 0, y: -72, ctrl: false, meta: false});
  assert.ok(view.record.y > 0);
  assert.equal(view.grid.y, scrolled);
  // Over the table it scrolls the table.
  pointer(view, 'move', 400, 150);
  view.handle({kind: 'wheel', x: 0, y: -72, ctrl: false, meta: false});
  assert.ok(view.grid.y > scrolled);
});

test('the diagram selects a table, opens it with a second press, zooms and fits', () => {
  const view = make();
  view.runHeader('ov:map', view.layout());
  const {content} = view.layout();
  const size = {width: content.width, height: content.height};
  const cardAt = name => {
    const card = view.diagram.cards.get(name);
    const at = view.diagram.place(size);
    return [content.x + at.x + (card.x + 30) * at.k, content.y + view.diagram.stage(size).y + at.y + (card.y + 12) * at.k];
  };
  press(view, ...cardAt('orders'));
  assert.equal(view.diagram.sel, 'orders');
  assert.equal(view.page.t, null);
  // The button of the bar opens what is selected.
  const bar = view.diagram.bar(size);
  press(view, content.x + bar.open.x + 5, content.y + bar.open.y + 5);
  assert.equal(view.page.t, 'orders');
  assert.equal(view.history.length, 1);
  assert.equal(view.back(), true);
  assert.equal(view.page.ov, 'map', 'Back returns to the diagram');
  press(view, ...cardAt('customers'));
  press(view, ...cardAt('customers'));
  assert.equal(view.page.t, 'customers');
  view.back();
  // Ctrl and the wheel zoom around the pointer, 0 fits again.
  pointer(view, 'move', content.x + 300, content.y + 200);
  const before = view.diagram.place(size).k;
  view.handle({kind: 'wheel', x: 0, y: 36, ctrl: true, meta: false});
  assert.ok(view.diagram.view.k > before);
  assert.equal(view.diagram.view.fit, false);
  view.handle(key('0'));
  assert.equal(view.diagram.view.fit, true);
  // Pressing an empty place and dragging moves the world and keeps the selection.
  assert.equal(view.diagram.sel, 'customers');
  const stage = {x: view.diagram.place(size).x};
  const [startX, startY] = [content.x + 10, content.y + size.height - 10];
  pointer(view, 'down', startX, startY);
  pointer(view, 'move', startX + 40, startY - 20);
  pointer(view, 'up', startX + 40, startY - 20);
  assert.equal(view.diagram.view.x, stage.x + 40);
  assert.equal(view.diagram.sel, 'customers');
  assert.equal(Buffer.from(view.paint()).length, 900 * 500 * 4);
});

test('the schema shows the statement, and a link in it opens the table it names', () => {
  const view = make();
  view.open('orders');
  view.runHeader('sub:schema', view.layout());
  const {content} = view.layout();
  const size = {width: content.width, height: content.height};
  const plan = view.schema.plan(size.width);
  const column = plan.items.find(item => item.type === 'column' && item.column.link);
  assert.equal(column.column.link.table, 'customers');
  assert.match(view.schema.data.sql, /^CREATE TABLE orders/);
  press(view, content.x + column.stops[3] + 20, content.y + column.y + 10);
  assert.equal(view.page.t, 'customers');
  assert.equal(view.page.sub, 'data');
  // The step to orders, and the step from its structure to customers.
  assert.equal(view.history.length, 2);
});

test('the menu of a table copies its statement or its rows', () => {
  const view = make();
  view.open('orders');
  view.runHeader('more', view.layout());
  assert.equal(view.menu.kind, 'more');
  const layout = view.menu.layout(view.size);
  const row = layout.rows.find(item => item.id === 'copy-sql');
  press(view, row.x + 10, row.y + 10);
  assert.equal(view.menu.open, false);
  assert.match(view.takeCopy(), /^CREATE TABLE orders/);
  view.runHeader('more', view.layout());
  view.runMenu('copy-tsv');
  assert.equal(view.takeCopy().split('\n').length, 501);
});

test('the headings of a table are one line of names: no badges, no types', () => {
  const view = make();
  view.open('orders');
  assert.equal(view.grid.headerHeight, 30);
  assert.equal(Buffer.from(view.paint()).length, 900 * 500 * 4);
});

test('a name too long for the navigator is cut off, not shortened, and resting on it shows all of it', async () => {
  const long = 'a_table_whose_name_is_much_too_long_for_the_navigator_to_show';
  const folder = makeDatabase(db => db.exec(`CREATE TABLE ${long} (id INTEGER PRIMARY KEY); CREATE TABLE short (id INTEGER PRIMARY KEY);`));
  const view = new SqliteView(new Database(folder.file), {width: 900, height: 500}, {name: 't.db', size: 8192});
  view.host = {ticks: true, copy: true, paste: true};
  try {
    view.paint();
    assert.deepEqual([...view.navigator.over.keys()], [`t:${long}`], 'only the long name is cut off');
    const row = view.navigator.plan(view.entries()).items.find(item => item.page === long);
    const at = [90, view.layout().nav.y + row.y + 10];
    pointer(view, 'move', ...at);
    assert.equal(view.navigator.tip(), null, 'not at once');
    assert.ok(view.wake() > 0 && view.wake() <= 450);
    await new Promise(resolve => setTimeout(resolve, 480));
    assert.equal(view.tick(), true);
    assert.equal(view.navigator.tip().text, long);
    assert.equal(Buffer.from(view.paint()).length, 900 * 500 * 4);
    // A press hides it until the pointer is on another row.
    press(view, ...at);
    assert.equal(view.navigator.tip(), null);
  } finally {
    view.dispose();
    folder.remove();
  }
});

test('a name on an Overview card is cut off, not shortened, and resting on it shows all of it', async () => {
  const long = 'a_table_whose_name_is_much_too_long_for_a_card_to_show_in_one_line_of_its_head_'.repeat(2);
  const folder = makeDatabase(db => db.exec(`CREATE TABLE ${long} (id INTEGER PRIMARY KEY, note TEXT, b TEXT, c TEXT);
    INSERT INTO ${long} VALUES (1, 'a value longer than its cell is wide', 'x', 'y');
    CREATE TABLE short (id INTEGER PRIMARY KEY);`));
  const view = new SqliteView(new Database(folder.file), {width: 900, height: 500}, {name: 't.db', size: 8192});
  view.host = {ticks: true, copy: true, paste: true};
  try {
    view.paint();
    const texts = view.overview.over.map(item => item.text);
    assert.ok(texts.includes(long), 'the name of the card');
    assert.ok(texts.includes('a value longer than its cell is wide'), 'a value in its first rows');
    assert.ok(!texts.includes('short'));
    const card = view.overview.plan(view.layout().content.width).cards.find(item => item.entry.name === long);
    const content = view.layout().content;
    const at = [content.x + card.x + 40, content.y + card.y + 17];
    pointer(view, 'move', ...at);
    assert.equal(view.overview.tipWait() > 0, true);
    view.paint();
    assert.equal(view.overview.timer.showing, false, 'not at once');
    await new Promise(resolve => setTimeout(resolve, 480));
    assert.equal(view.tick(), true);
    const shown = view.overview.overAt(at[0] - content.x, at[1] - content.y + view.overview.y);
    assert.equal(shown.text, long);
    assert.equal(view.overview.timer.showing, true);
    assert.equal(Buffer.from(view.paint()).length, 900 * 500 * 4);
    press(view, ...at);
    assert.equal(view.overview.timer.showing, false);
  } finally {
    view.dispose();
    folder.remove();
  }
});

test('a table opens out in the navigator to its columns, relations, indexes and triggers', () => {
  const folder = makeDatabase(db => {
    db.exec(`CREATE TABLE a (id INTEGER PRIMARY KEY, name TEXT, region_id INTEGER REFERENCES r(id));
      CREATE TABLE r (id INTEGER PRIMARY KEY, label TEXT);
      CREATE INDEX a_name ON a (name);
      CREATE TRIGGER a_log AFTER INSERT ON a BEGIN SELECT 1; END;
      INSERT INTO r VALUES (1, 'x'); INSERT INTO a (name, region_id) VALUES ('n', 1);`);
  });
  const view = new SqliteView(new Database(folder.file), {width: 900, height: 500}, {name: 't.db', size: 8192});
  view.host = {ticks: true, copy: true, paste: true};
  try {
    const rows = () => view.navigator.plan(view.entries()).items;
    const row = (kind, name) => rows().find(item => item.kind === kind && item.page === name);
    const atNav = (item, x) => [x, view.layout().nav.y + item.y + 10];
    assert.equal(rows().some(item => item.kind === 'column'), false, 'every table starts closed');
    // The arrow in front of a table opens it out without showing it.
    press(view, ...atNav(row('table', 'a'), 17));
    assert.equal(view.page.t, null);
    assert.deepEqual(rows().filter(item => item.kind === 'column').map(item => [item.column.name, item.column.type, item.column.key, item.column.link]),
      [['id', 'INTEGER', true, false], ['name', 'TEXT', false, false], ['region_id', 'INTEGER', false, true]]);
    assert.deepEqual(rows().filter(item => ['link', 'index', 'trigger'].includes(item.kind)).map(item => item.icon ? `${item.icon} ${item.target}` : (item.index ?? item.trigger).name),
      ['refers r', 'a_name', 'a_log']);
    // Showing the table keeps it open, and the arrow closes it again.
    press(view, ...atNav(row('table', 'a'), 80));
    assert.equal(view.page.t, 'a');
    press(view, ...atNav(row('table', 'a'), 17));
    assert.equal(rows().some(item => item.kind === 'column'), false);
    // The table shown opens by itself, and closes when another is shown.
    press(view, ...atNav(row('table', 'r'), 80));
    assert.deepEqual(rows().filter(item => item.kind === 'column').map(item => item.table), ['r', 'r']);
    assert.deepEqual(rows().filter(item => item.kind === 'link').map(item => `${item.icon} ${item.target}`), ['referred a']);
    // A press on a relation shows that table.
    press(view, ...atNav(rows().find(item => item.kind === 'link'), 90));
    assert.equal(view.page.t, 'a');
    assert.equal(Buffer.from(view.paint()).length, 900 * 500 * 4);
  } finally {
    view.dispose();
    folder.remove();
  }
});

test('the divider on the navigator\'s right edge drags its width, within limits', () => {
  const view = make();
  assert.equal(view.layout().nav.width, 236);
  assert.equal(view.cursorStyle(), 'default');
  pointer(view, 'move', 237, 200);
  assert.equal(view.cursorStyle(), 'resize-horizontal');
  pointer(view, 'down', 237, 200);
  pointer(view, 'move', 337, 220);
  assert.equal(view.layout().nav.width, 336);
  assert.equal(view.layout().content.width, 900 - 336);
  assert.equal(view.page.t, null, 'the drag is not a press on the page');
  assert.equal(Buffer.from(view.paint()).length, 900 * 500 * 4);
  pointer(view, 'move', 700, 220);
  assert.equal(view.layout().nav.width, 480, 'at most the widest');
  pointer(view, 'move', 20, 220);
  assert.equal(view.layout().nav.width, 180, 'at least the narrowest');
  pointer(view, 'up', 20, 220);
  assert.equal(view.layout().nav.width, 180);
  pointer(view, 'move', 600, 220);
  assert.equal(view.layout().nav.width, 180, 'no drag after the release');
  assert.equal(view.cursorStyle(), 'default');
  // With the record panel open the page keeps its room.
  view.navWidth = 480;
  view.open('orders');
  view.panelOpen = true;
  assert.equal(view.layout().nav.width, 900 - 320 - 320);
});

test('a press on a column in the navigator shows its table at that column, lit for a moment', () => {
  const view = make();
  view.navigator.toggle('orders');
  const column = view.navigator.plan(view.entries()).items.find(item => item.kind === 'column' && item.column.name === 'status');
  press(view, 90, view.layout().nav.y + column.y + 10);
  assert.equal(view.page.t, 'orders');
  assert.equal(view.history.length, 0);
  assert.equal(view.grid.flash, 3);
  assert.deepEqual(view.navigator.flash, {table: 'orders', column: 'status'});
  assert.ok(view.wake() <= 1800);
  assert.equal(view.tick(), true, 'the counts of the overview still come while it is lit');
  assert.equal(view.grid.flash, 3);
  assert.equal(Buffer.from(view.paint()).length, 900 * 500 * 4);
  view.flashAt -= 2000;
  assert.equal(view.tick(), true);
  assert.equal(view.grid.flash, null);
  assert.equal(view.navigator.flash, null);
  // Showing another table puts it out too.
  press(view, 90, view.layout().nav.y + column.y + 10);
  assert.equal(view.grid.flash, 3);
  view.open('customers');
  assert.equal(view.grid.flash, null);
});

test('the overview is a card per table with its first rows, biggest first; a chip opens the table it names', () => {
  const view = make();
  assert.deepEqual(view.overview.order.map(entry => entry.name), ['orders', 'customers', 'kinds', 'odd "name"', 'keyed', 'paid']);
  // At most four columns, none of them a blob or a long text.
  assert.deepEqual(view.overview.sample('kinds').heads, ['n', 'i', 'r', 't']);
  assert.deepEqual(view.overview.sample('orders').heads, ['id', 'customer_id', 'total', 'status']);
  assert.equal(view.overview.sample('customers').rows.length, 3);
  const {content} = view.layout();
  const plan = view.overview.plan(content.width);
  const [orders, customer] = plan.cards;
  assert.deepEqual(orders.chips.map(chip => `${chip.icon} ${chip.target}`), ['refers customers']);
  assert.deepEqual(customer.chips.map(chip => `${chip.icon} ${chip.target}`), ['referred orders']);
  assert.equal(Buffer.from(view.paint()).length, 900 * 500 * 4);
  const chip = orders.chips[0];
  press(view, content.x + chip.x + 10, content.y + chip.y + 10);
  assert.equal(view.page.t, 'customers');
  assert.equal(view.history.length, 1);
});

test('a narrow window has no navigator: the title lists the tables and the panel is a sheet', () => {
  const view = make({width: 600, height: 500});
  const layout = view.layout();
  assert.equal(layout.nav.width, 0);
  assert.equal(layout.main.x, 0);
  const header = view.header.layout(layout.main.width, view.headerState(layout));
  press(view, header.title.x + 5, header.title.y + 5);
  assert.equal(view.menu.kind, 'tables');
  const row = view.menu.layout(view.size).rows.find(item => item.id === 'page:orders');
  press(view, row.x + 10, row.y + 10);
  assert.equal(view.page.t, 'orders');
  assert.equal(view.menu.open, false);
  view.openRecord(1);
  const sheet = view.layout();
  assert.equal(sheet.sheet, true);
  assert.equal(sheet.panel.width, 600);
  assert.ok(sheet.panel.y > 100);
  assert.equal(sheet.content.width, 600);
  assert.equal(Buffer.from(view.paint()).length, 600 * 500 * 4);
});

test('a write-ahead log beside the file is said above the page and the page moves down', () => {
  const folder = fs.mkdtempSync(path.join(temporary, 'wal-'));
  const file = path.join(folder, 'shop.sqlite');
  fs.copyFileSync(shop.file, file);
  fs.writeFileSync(file + '-wal', 'not empty');
  const view = make({width: 900, height: 500}, file);
  assert.equal(view.overview.wal, true);
  const layout = view.layout();
  assert.equal(layout.bar, 28);
  assert.equal(layout.nav.y, 28);
  assert.equal(layout.content.y, 28 + 38);
  assert.equal(Buffer.from(view.paint()).length, 900 * 500 * 4);
  assert.equal(make().layout().bar, 0);
});

test('every page paints, with and without the panel', () => {
  const view = make();
  const sizes = [];
  const note = () => sizes.push(Buffer.from(view.paint()).length);
  note();
  view.runHeader('ov:map', view.layout());
  note();
  view.open('orders');
  note();
  press(view, ...cellAt(view, 1));
  view.handle(key('Enter', {ctrl: true}));
  const open = Buffer.from(view.paint());
  view.closePanel();
  assert.notEqual(Buffer.compare(open, Buffer.from(view.paint())), 0);
  view.runHeader('sub:schema', view.layout());
  note();
  assert.ok(sizes.every(size => size === 900 * 500 * 4));
});

// ---- links to a place ----

const linked = (events, open) => runWorker(extension, {
  file: shop.file, open: {viewport, ticks: true, copy: true, paste: true, deeplinks: true, ...open}, events,
  flags: ['--no-warnings'], timeout: 30_000, maxBuffer: 32 * 1024 * 1024,
});

test('a link names a table, a row by its rowid and a column: the table opens there and says so', () => {
  const result = linked([{kind: 'navigate', target: 'table=orders&row=250'}], {target: 'table=customers&row=7&column=city'});
  assert.equal(result.status, 0, result.stderr.toString());
  const [first, moved] = frames(result.stdout);
  assert.equal(first.location, 'table=customers&row=7&column=city');
  assert.match(details(frames(result.stdout).slice(0, 1)), /^customers/);
  assert.equal(moved.location, 'table=orders&row=250');
});

test('the place names the rowid, not the position: sorted, the first row shown is another record', () => {
  const view = make();
  view.goto(new Map([['table', 'customers'], ['row', '7']]));
  assert.deepEqual(view.location(), [['table', 'customers'], ['row', '7']]);
  // By name, ascending then descending: "Customer 1" is first, then "Customer 9".
  view.grid.sortPointer(1);
  view.grid.selectRow(1);
  assert.deepEqual(view.location(), [['table', 'customers'], ['row', '1']]);
  view.grid.sortPointer(1);
  view.grid.selectRow(1);
  assert.deepEqual(view.location(), [['table', 'customers'], ['row', '9']]);
  // A link shows the table as it is, in its own order, with the row selected.
  view.goto(new Map([['table', 'customers'], ['row', '30']]));
  assert.deepEqual(view.location(), [['table', 'customers'], ['row', '30']]);
  assert.equal(view.grid.sort, null);
});

test('a place the database does not have is said, and the table that can be shown is shown', () => {
  const view = make();
  const said = target => {
    view.notice = null;
    view.goto(new Map(Object.entries(target)));
    return view.notice;
  };
  assert.match(said({}), /没有指向/);
  assert.match(said({table: 'nowhere'}), /没有名为“nowhere”/);
  assert.match(said({table: 'customers', row: 'x'}), /无法识别/);
  assert.match(said({table: 'customers', row: '99999999999999999999'}), /无法识别/);
  assert.match(said({table: 'customers', row: '9999'}), /没有行号为 9999/);
  assert.match(said({table: 'customers', row: '3', column: 'missing'}), /没有列“missing”/);
  assert.equal(view.page.t, 'customers');
  assert.match(said({table: 'keyed', row: '1'}), /没有行号/);
  assert.match(said({table: 'paid', row: '1'}), /没有行号/);
});

test('a column alone selects the column, and a table that cannot name a row is linked by its name', () => {
  const view = make();
  view.goto(new Map([['table', 'customers'], ['column', 'city']]));
  assert.deepEqual(view.location(), [['table', 'customers'], ['column', 'city']]);
  view.goto(new Map([['table', 'keyed']]));
  assert.deepEqual(view.location(), [['table', 'keyed']]);
  view.open(null);
  assert.equal(view.location(), null);
});

test('a host that did not announce links is never sent a place', () => {
  const result = linked([], {deeplinks: undefined, target: 'table=customers'});
  assert.equal(result.status, 0, result.stderr.toString());
  for (const frame of frames(result.stdout)) assert.equal(frame.location, undefined);
});
