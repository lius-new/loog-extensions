import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {after, test} from 'node:test';
import {pathToFileURL} from 'node:url';
import {extractPackage} from '../../scripts/lib/archive.mjs';
import {artifactName, hostPlatform} from '../../scripts/lib/platform.mjs';
import {removeUnder} from '../../scripts/lib/util.mjs';
import {DelimitedTable} from './table.mjs';
import {frames, memorySource, previewTheme, runWorker} from '../../scripts/lib/preview/test-wire.mjs';

const here = import.meta.dirname;
const work = path.join(here, '.work');
const manifest = JSON.parse(fs.readFileSync(path.join(here, 'manifest.json'), 'utf8'));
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
after(() => cleanUp(temporary));
const packageFile = path.join(here, 'dist', artifactName(manifest.id, manifest.version, hostPlatform()));
const extension = await extractPackage(packageFile, temporary, manifest.id);
// Import before the first test is declared: the runner starts, and cleans up, while a later await waits.
const {DelimitedView} = await import(pathToFileURL(path.join(extension, 'view.mjs')));
const Packaged = (await import(pathToFileURL(path.join(extension, 'table.mjs')))).DelimitedTable;

test('CSV handles BOM, escaped quotes, quoted commas and line breaks, and missing cells', () => {
  const input = Buffer.from('\ufeff名,Notes,Price\r\n"张,三","said ""yes""\r\nagain",12\r\n李四,\r\n王五\r\n');
  const table = new DelimitedTable(memorySource(input), 'csv');
  assert.equal(table.rowCount, 4);
  assert.equal(table.columnCount, 3);
  assert.deepEqual(table.rows(1, 3, 0, 3), [['张,三', 'said "yes"\r\nagain', '12'], ['李四', ''], ['王五']]);
  assert.deepEqual(table.rows(1, 3, 1, 2), [['said "yes"\r\nagain'], [''], []]);
});

test('TSV handles UTF-16 byte order marks, tabs in quoted cells, and sparse row checkpoints', () => {
  const input = '\ufeffName\tValue\r' + '普通\t0\r'.repeat(130) + '页面\t"原始\t值"\t';
  for (const bytes of [Buffer.from(input, 'utf16le'), Buffer.from(input, 'utf16le').swap16()]) {
    const table = new DelimitedTable(memorySource(bytes), 'tsv');
    assert.equal(table.rowCount, 132);
    assert.equal(table.columnCount, 3);
    assert.deepEqual(table.rows(129, 3, 0, 3), [['普通', '0'], ['普通', '0'], ['页面', '原始\t值', '']]);
  }
  assert.throws(() => new DelimitedTable(memorySource(Buffer.from([0xff, 0x81, 0x00])), 'tsv'), /UTF-8/);
});

test('indexes file chunks and finds escaped quotes and UTF-8 text across chunk boundaries', () => {
  const chunkSize = 256 * 1024;
  const header = '\ufeffName,Text\r\nA,"';
  const first = header + 'x'.repeat(chunkSize - Buffer.byteLength(header) - 1);
  const second = '""' + 'y'.repeat(chunkSize - 2);
  const input = Buffer.from(first + second + '跨界",tail\r\nB,end\r\n');
  const source = memorySource(input);
  let reads = 0;
  const table = new DelimitedTable({
    length: input.length,
    read(offset, size) {
      assert.ok(size <= chunkSize);
      reads++;
      return source.read(offset, size);
    },
  }, 'csv');
  assert.ok(reads >= 3);
  assert.equal(table.rowCount, 3);
  assert.equal(table.columnCount, 3);
  assert.deepEqual(table.rows(0, 1, 0, 2), [['Name', 'Text']]);
  assert.deepEqual(table.rows(1, 1, 0, 3, 5), [['A', 'xxxxx…', 'tail']]);
  assert.deepEqual([...table.find('x"y')], [{row: 1, column: 1}]);
  assert.deepEqual([...table.find('y跨界')], [{row: 1, column: 1}]);
  assert.deepEqual(table.rows(2, 1, 0, 2), [['B', 'end']]);
});

test('decodes UTF-16 cells with a split surrogate pair and recognizes a split CRLF', () => {
  const units = 128 * 1024;
  const header = '\ufeffId\tName\r\nA\t';
  const row = header + 'x'.repeat(units - header.length - 1) + '😀';
  const input = row + 'y'.repeat(2 * units - row.length - 1) + '\r\nB\t末尾\r\n';
  for (const bytes of [Buffer.from(input, 'utf16le'), Buffer.from(input, 'utf16le').swap16()]) {
    const table = new DelimitedTable(memorySource(bytes), 'tsv');
    assert.equal(table.rowCount, 3);
    assert.deepEqual([...table.find('x😀y')], [{row: 1, column: 1}]);
    assert.deepEqual(table.rows(2, 1, 0, 2), [['B', '末尾']]);
  }
});

test('Find skips blocks of rows that cannot match and still finds what a cell-by-cell scan finds', () => {
  const lines = ['id,text'];
  for (let row = 1; row < 700; row++) {
    const text = row === 150 ? '"say ""KEY"" here"' : row === 300 ? 'KKy' : row === 301 ? 'ABİX' : row === 515 ? '"a,tail\nline"' : `word${row}`;
    lines.push(`${row},${text}`);
  }
  const input = lines.join('\r\n') + '\r\n';
  for (const bytes of [Buffer.from(input), Buffer.from('﻿' + input, 'utf16le'), Buffer.from('﻿' + input, 'utf16le').swap16()]) {
    const table = new DelimitedTable(memorySource(bytes), 'csv');
    const cells = table.rows(0, table.rowCount, 0, table.columnCount, Infinity);
    for (const query of ['key', 'ik', 'k', 'ky', 'x', 'tail\nline', 'a,tail', '7', 'word69', 'no such text', 'say "key"', 'ab']) {
      const expected = [];
      cells.forEach((row, r) => row.forEach((value, c) => {
        if (value.toLowerCase().includes(query)) expected.push({row: r, column: c});
      }));
      assert.deepEqual([...table.find(query)], expected, query);
      assert.deepEqual([...table.find(query, 3)], expected.slice(0, 3), `${query} limited`);
    }
  }
});

const viewport = {width: 420, height: 208};
function launch(format, input, events = [], size = viewport, announce = {}) {
  const result = runWorker(extension, {
    args: [format], bytes: input, open: {viewport: size, ...announce}, events,
    maxBuffer: 5 * 1024 * 1024, timeout: 20_000,
  });
  assert.ifError(result.error);
  return result;
}

test('a host theme recolors the table while preserving its selected cell', () => {
  const light = previewTheme({background: '#f2eeeb', selection: '#935b50'});
  const dark = previewTheme({background: '#233145', foreground: '#e8e3da', selection: '#caad57', selectionForeground: '#29210a'});
  const input = Buffer.from('Name,Amount\nZebra,2\nZinc,4\nPine,5\n');
  const result = launch('csv', input, [
    {kind: 'theme', theme: dark},
    {kind: 'key', key: 'c', ctrl: true},
  ], viewport, {theme: light, copy: true, deeplinks: true, target: 'row=2&column=1'});
  assert.equal(result.status, 0, result.stderr.toString());
  const [initial, changed, copied] = frames(result.stdout);
  const pixel = (frame, x, y) => [...frame.data.subarray((y * frame.width + x) * 4, (y * frame.width + x) * 4 + 4)];
  assert.deepEqual(pixel(initial, 390, 180), [0xeb, 0xee, 0xf2, 255]);
  assert.deepEqual(pixel(changed, 390, 180), [0x45, 0x31, 0x23, 255]);
  assert.deepEqual(pixel(initial, 100, 41), [0x50, 0x5b, 0x93, 255]);
  assert.deepEqual(pixel(changed, 100, 41), [0x57, 0xad, 0xca, 255]);
  assert.equal(initial.location, 'row=2&column=1');
  assert.equal(changed.location, undefined);
  assert.equal(copied.copyText, 'Zebra');
});

test('packaged table keeps row one as headers while scrolling and sorting', () => {
  const lines = Array.from({length: 160}, (_, row) => `Name ${row},${row},Value ${row},Status ${row}`);
  const input = Buffer.from('Name,Amount,Description,Status\n' + lines.join('\n'));
  // The columns are fitted to their content (about 330 px in all), so a narrow view is needed to scroll sideways.
  const narrow = {width: 260, height: 208};
  const result = launch('csv', input, [
    {kind: 'wheel', x: 0, y: -84},
    {kind: 'key', key: 'ArrowRight'},
    // The sort icon of the second heading (Amount, x 114..204) is at its end.
    {kind: 'pointer', phase: 'down', button: 'primary', x: 192, y: 13},
    {kind: 'resize', viewport: {width: 230, height: 172}},
    {kind: 'key', key: 'unknown'},
  ], narrow);
  assert.equal(result.status, 0, result.stderr.toString());
  const [initial, vertical, horizontal, sorted, resized, noop] = frames(result.stdout);
  const statusText = Object.fromEntries(initial.status.items.map(({id, text}) => [id, text]));
  assert.equal(statusText['file-type'], 'CSV');
  assert.equal(statusText.details, '160 行 × 4 列 · UTF-8 · 逗号分隔');
  assert.equal(statusText.readonly, '只读');
  assert.equal(vertical.status, undefined);
  const stickyArea = narrow.width * 26 * 4;
  assert.deepEqual(initial.data.subarray(0, stickyArea), vertical.data.subarray(0, stickyArea));
  assert.notDeepEqual(initial.data.subarray(stickyArea), vertical.data.subarray(stickyArea));
  assert.notDeepEqual(vertical.data.subarray(0, stickyArea), horizontal.data.subarray(0, stickyArea));
  assert.notDeepEqual(horizontal.data, sorted.data);
  assert.deepEqual(sorted.data.subarray(0, 4), horizontal.data.subarray(0, 4));
  assert.deepEqual([resized.width, resized.height], [230, 172]);
  assert.deepEqual([noop.width, noop.height, noop.data.length], [0, 0, 0]);
  assert.deepEqual([...initial.data.subarray(0, 4)], [22, 18, 17, 255]);
});

test('packaged table sets the resize cursor on the header border through release', () => {
  const sample = 'Name,Amount\nZebra,2\nZinc,4\nPine,5\n';
  const view = new DelimitedView(new Packaged(memorySource(Buffer.from(sample)), 'csv'), viewport, {format: 'csv', encoding: 'utf-8'});
  const edge = view.layout().left + view.columns.width(0);
  const pointer = (phase, x, y) => ({kind: 'pointer', phase, button: 'primary', x, y});
  const result = launch('csv', Buffer.from(sample), [
    pointer('move', edge, 13),
    pointer('move', edge - 10, 13), // Sort button.
    pointer('move', edge, 13),
    pointer('down', edge, 13),
    pointer('move', edge + 30, 55),
    pointer('up', edge + 30, 55),
  ]);
  assert.equal(result.status, 0, result.stderr.toString());
  assert.deepEqual(frames(result.stdout).map(frame => frame.cursor),
    [undefined, 'resize-horizontal', 'default', 'resize-horizontal', undefined, undefined, 'default']);
});

test('Find highlights matches in place and Escape restores the unfiltered table', () => {
  const input = Buffer.from('Name,Amount\nZebra,2\nZinc,4\nPine,5\n');
  const result = launch('csv', input, [
    {kind: 'key', key: 'f', ctrl: true},
    {kind: 'key', key: 'z'},
    {kind: 'key', key: 'Enter'},
    {kind: 'key', key: 'Escape'},
  ]);
  assert.equal(result.status, 0, result.stderr.toString());
  const [initial, opened, found, next, closed] = frames(result.stdout);
  const color = (frame, x, y) => [...frame.data.subarray((y * frame.width + x) * 4, (y * frame.width + x) * 4 + 4)];
  const active = [40, 86, 119, 255];
  assert.notDeepEqual(opened.data, initial.data);
  // The first column runs from x=42 (after the row numbers) to 106, and its text ends before x=90.
  assert.deepEqual(color(found, 100, 41), active);
  assert.deepEqual(color(next, 100, 64), active);
  assert.deepEqual(color(next, 150, 91), color(initial, 150, 91));
  assert.deepEqual(closed.data, initial.data);
});

test('the plugin-drawn Find box searches Chinese only after composition commits', () => {
  const input = Buffer.from('Name,Amount\n中文,2\nEnglish,4\n');
  const edit = (event, text, cursor) => ({kind: 'text', id: 'find', event, text, cursor});
  const result = launch('csv', input, [
    {kind: 'key', key: 'f', ctrl: true},
    edit('preedit', '中文', [3, 3]),
    {kind: 'key', key: 'Enter'},
    edit('cancel'),
    edit('preedit', 'zhongwen', [8, 8]),
    edit('commit', '中文'),
    {kind: 'key', key: 'Escape'},
    edit('commit', 'late input'),
  ]);
  assert.equal(result.status, 0, result.stderr.toString());
  const [initial, opened, composing, held, cancelled, , found, closed, late] = frames(result.stdout);
  assert.equal(initial.text_input, undefined);
  assert.equal(opened.text_input.id, 'find');
  assert.equal(opened.text_input.state, 'active');
  assert.ok(composing.text_input.caret.x > opened.text_input.caret.x);
  assert.notDeepEqual(composing.data, opened.data);
  const pixel = frame => [...frame.data.subarray((41 * frame.width + 100) * 4, (41 * frame.width + 101) * 4)];
  assert.deepEqual(pixel(composing), pixel(initial), 'uncommitted text does not highlight matches');
  assert.deepEqual(pixel(found), [40, 86, 119, 255]);
  assert.deepEqual(cancelled.data, opened.data, 'cancellation restores the unchanged query');
  assert.deepEqual(held.data, composing.data, 'an Enter during composition does not advance matches');
  assert.deepEqual(closed.text_input, {state: 'inactive'});
  assert.equal(late.data.length, 0);
});

// The tests below drive the packaged view directly and read its state, so they do not depend on pixels.
const longText = 'The quick brown fox jumps over the lazy dog. '.repeat(60); // 2,700 characters
const sample = 'id,name,notes,multi\n' + Array.from({length: 40}, (_, row) =>
  `${row},name ${row},${row % 2 ? longText : 'short'},"line one\nline two"`).join('\n') + '\n';
const openView = (size = {width: 420, height: 260}) => new DelimitedView(new Packaged(memorySource(Buffer.from(sample)), 'csv'), size, {format: 'csv', encoding: 'utf-8'});
const press = (view, phase, x, y, extra = {}) => view.handle({kind: 'pointer', phase, button: 'primary', x, y, ...extra});
const tap = (view, x, y, extra = {}) => { press(view, 'down', x, y, extra); press(view, 'up', x, y, extra); };
// The middle of a heading's name and of its sort icon.
const headingPoint = (view, column) => [view.layout().left + view.columns.left(column) + 8 - view.x, 13];
const sortPoint = (view, column) => [view.layout().left + view.columns.left(column + 1) - 10 - view.x, 13];
const key = (view, name, extra = {}) => view.handle({kind: 'key', key: name, ctrl: false, shift: false, alt: false, meta: false, ...extra});
const details = view => view.status().items.find(item => item.id === 'details').text;
// A point inside a cell of the view when it has not been scrolled.
const cellPoint = (view, row, column) => {
  const {left, top, headerRows} = view.layout();
  return [left + view.columns.left(column) + 6 - view.x, top + (row - headerRows) * 26 + 13 - view.y];
};

test('columns fit their content, and long text stops at a limit', () => {
  const {columns} = openView();
  assert.ok(columns.width(0) < 136 && columns.width(0) >= 64, 'a short column is narrower than the old fixed width');
  assert.equal(columns.width(2), 320);
  assert.ok(columns.width(3) > columns.width(0), 'a column of two-line text is wider than the id column');
});

test('dragging a heading border resizes a column and a double click fits it again', () => {
  const view = openView();
  const before = view.columns.width(0);
  const border = view.layout().left + before;
  press(view, 'down', border, 13);
  press(view, 'move', border + 60, 13);
  press(view, 'up', border + 60, 13);
  assert.equal(view.columns.width(0), before + 60);
  const widened = view.layout().left + view.columns.width(0);
  tap(view, widened, 13);
  tap(view, widened, 13);
  assert.ok(view.columns.width(0) <= before, 'fitted to the heading and the visible ids');
});

test('selects cells, rows and columns with the pointer and the keyboard', () => {
  const view = openView();
  const [x1, y1] = cellPoint(view, 2, 1);
  const [x2, y2] = cellPoint(view, 4, 2);
  press(view, 'down', x1, y1);
  press(view, 'move', x2, y2);
  press(view, 'up', x2, y2);
  assert.deepEqual(view.range(), {r0: 2, r1: 4, c0: 1, c1: 2});
  assert.match(details(view), /已选 3 行 × 2 列/);
  key(view, 'ArrowDown');
  assert.deepEqual(view.range(), {r0: 5, r1: 5, c0: 2, c1: 2});
  key(view, 'ArrowRight', {shift: true});
  assert.deepEqual(view.range(), {r0: 5, r1: 5, c0: 2, c1: 3});
  key(view, 'a', {ctrl: true});
  assert.deepEqual(view.range(), {r0: 1, r1: 40, c0: 0, c1: 3});
  tap(view, 10, 26 + 2 * 26 + 13); // the number of the third row
  assert.deepEqual(view.range(), {r0: 3, r1: 3, c0: 0, c1: 3});
  key(view, ' ', {ctrl: true}); // the column of the active cell, which a row selection leaves in the first one
  assert.deepEqual(view.range(), {r0: 1, r1: 40, c0: 0, c1: 0});
  key(view, 'Escape');
  assert.equal(view.range(), null);
});

test('a cell that does not fit opens in full next to it and scrolls on its own', () => {
  const view = openView({width: 900, height: 400});
  tap(view, ...cellPoint(view, 1, 2)); // "short"
  assert.equal(view.peekBox(view.layout()), null);
  tap(view, ...cellPoint(view, 2, 2));
  const card = view.peekBox(view.layout());
  assert.ok(card.lines.length > card.shown && card.scrollMax > 0);
  assert.ok(card.lines.every(line => line.length < 90));
  press(view, 'move', card.x + 10, card.y + 10);
  assert.equal(key(view, 'unknown'), false);
  view.handle({kind: 'wheel', x: 0, y: -36});
  assert.equal(view.peek.scroll, 3);
  assert.equal(view.y, 0, 'the wheel scrolled the card, not the table');
  tap(view, ...cellPoint(view, 1, 3)); // two lines in one cell
  assert.deepEqual(view.peekBox(view.layout()).lines, ['line one', 'line two']);
  key(view, 'Escape');
  assert.equal(view.peekBox(view.layout()), null);
  assert.ok(view.selected, 'Escape closed the card and kept the selection');
});

test('expanded cells fit the text and wrap when the view gets narrower', () => {
  const value = '含逗号,和"引号"';
  const table = new Packaged(memorySource(Buffer.from('名称\n"含逗号,和""引号"""\n')), 'csv');
  const view = new DelimitedView(table, viewport, {format: 'csv', encoding: 'utf-8'});
  view.columns.set(0, 48);
  tap(view, ...cellPoint(view, 1, 0));

  const card = view.peekBox(view.layout());
  assert.deepEqual(card.lines, [value]);
  assert.equal(card.width, Math.ceil(view.measure.measureText(value).width) + card.padding * 2);

  view.resize({width: 100, height: viewport.height});
  const grid = view.layout();
  const narrow = view.peekBox(grid);
  assert.ok(narrow.lines.length > 1);
  assert.equal(narrow.lines.join(''), value);
  assert.ok(narrow.x + narrow.width <= grid.right - 4);

  view.resize(viewport);
  view.columns.set(0, card.width + 1);
  assert.equal(view.peekBox(view.layout()), null);
});

test('scrollbars lie over the content, are rounded, and look different while pressed', () => {
  const size = {width: 300, height: 300};
  const view = openView(size);
  const grid = view.layout();
  assert.deepEqual([grid.right, grid.bottom], [300, 300], 'no strip is kept free for them');
  assert.ok(grid.yBar.range > 0 && grid.xBar.range > 0);
  const at = (data, x, y) => [...data.subarray((y * size.width + x) * 4, (y * size.width + x) * 4 + 4)];
  const sum = pixel => pixel[0] + pixel[1] + pixel[2];
  const x = size.width - 6;
  const y = Math.round(grid.yBar.start + 14);
  const idle = view.paint();
  press(view, 'down', x, y);
  const pressed = view.paint();
  assert.ok(sum(at(pressed, x, y)) > sum(at(idle, x, y)) + 20, 'the pressed thumb is stronger');
  assert.equal(press(view, 'up', x, y), true);
  assert.deepEqual(at(view.paint(), x, y), at(idle, x, y), 'and goes back when released');
  // The thumb is 8 px wide and rounded: its corner pixel is the background.
  const corner = at(idle, size.width - 10, grid.yBar.start);
  const outside = at(idle, size.width - 11, grid.yBar.start);
  assert.ok(corner.every((value, index) => Math.abs(value - outside[index]) <= 3));
  assert.ok(sum(at(idle, x, y)) > sum(outside) + 20);
});

test('the preview draws its icons instead of using characters for them', () => {
  for (const file of ['table-view.mjs', 'view.mjs', 'cell-peek.mjs', 'columns.mjs']) {
    assert.doesNotMatch(fs.readFileSync(path.join(extension, file), 'utf8'), /[↑↓⌃⌄‹›↵⇥]/, file);
  }
});

test('only the sort icon sorts; the heading itself selects the column, and Shift extends a selection', () => {
  const view = openView();
  tap(view, ...headingPoint(view, 1));
  assert.equal(view.sortColumn, null, 'a click on the name does not sort');
  assert.deepEqual(view.range(), {r0: 1, r1: 40, c0: 1, c1: 1});
  tap(view, ...headingPoint(view, 3), {shift: true});
  assert.deepEqual(view.range(), {r0: 1, r1: 40, c0: 1, c1: 3}, 'Shift extends to the clicked column');
  assert.equal(view.table.order, null);
  tap(view, ...sortPoint(view, 1));
  assert.deepEqual([view.sortColumn, view.sortDirection], [1, 1]);
  assert.notEqual(view.table.order, null, 'the icon sorted the rows');
  tap(view, ...sortPoint(view, 1));
  assert.equal(view.sortDirection, -1);
  assert.equal(view.canSort(0), true);
  // Shift also extends a range of cells and of rows.
  tap(view, ...cellPoint(view, 2, 1));
  tap(view, ...cellPoint(view, 5, 2), {shift: true});
  assert.deepEqual(view.range(), {r0: 2, r1: 5, c0: 1, c1: 2});
  tap(view, 10, 26 + 26 + 13);
  tap(view, 10, 26 + 4 * 26 + 13, {shift: true});
  assert.deepEqual(view.range(), {r0: 2, r1: 5, c0: 0, c1: 3});
});

test('a drag goes on when the pointer is outside the table and the press ends outside it', () => {
  const size = {width: 300, height: 300};
  const view = openView(size);
  // Dragging a selection below and to the left of the view scrolls and selects the last rows.
  tap(view, ...cellPoint(view, 2, 2));
  press(view, 'down', ...cellPoint(view, 2, 1));
  for (let step = 0; step < 40; step++) press(view, 'move', -80, size.height + 120);
  press(view, 'up', -80, size.height + 120);
  assert.equal(view.range().r1, 40, 'the rows below were reached by scrolling');
  assert.equal(view.range().c0, 0);
  assert.ok(view.y > 0);
  // Dragging the scrollbar far outside the view scrolls to its end; the press ends outside too.
  const thumb = view.layout().yBar;
  press(view, 'down', size.width - 6, thumb.start + 10);
  press(view, 'move', size.width + 500, size.height + 900);
  assert.equal(view.y, view.layout().yBar.range);
  assert.equal(press(view, 'up', size.width + 500, size.height + 900), true);
  assert.equal(view.drag, null);
});

test('Ctrl+C copies the selection as tab-separated text, with the heading for a column', () => {
  const text = 'id,name,note\n1,"a\tb",plain\n2,"say ""hi""","two\nlines"\n3,c,d\n';
  const make = host => {
    const view = new DelimitedView(new Packaged(memorySource(Buffer.from(text)), 'csv'), {width: 420, height: 260}, {format: 'csv', encoding: 'utf-8'});
    view.host = host;
    return view;
  };
  const view = make({ticks: true, copy: true});
  tap(view, ...cellPoint(view, 1, 0));
  tap(view, ...cellPoint(view, 3, 2), {shift: true});
  assert.equal(key(view, 'c', {ctrl: true}), true);
  assert.equal(view.takeCopy(), '1\t"a\tb"\tplain\n2\t"say ""hi"""\t"two\nlines"\n3\tc\td');
  assert.equal(view.takeCopy(), undefined, 'the text is taken once');
  assert.match(details(view), /已复制 3 行 × 3 列/);
  assert.equal(view.wake(), 2500);
  assert.equal(view.tick(), true);
  assert.doesNotMatch(details(view), /已复制/);
  tap(view, ...headingPoint(view, 1));
  key(view, 'c', {ctrl: true});
  assert.equal(view.takeCopy(), 'name\n"a\tb"\n"say ""hi"""\nc', 'a column copies its heading too');
  key(view, 'a', {ctrl: true});
  key(view, 'c', {meta: true});
  assert.equal(view.takeCopy().split('\n').length, 5, 'everything: the heading and three records');
  // A host that does not take copied text is left alone.
  const older = make(null);
  tap(older, ...cellPoint(older, 1, 0));
  assert.equal(key(older, 'c', {ctrl: true}), false);
  assert.equal(older.takeCopy(), undefined);
});

test('Ctrl with plus, minus, zero and the wheel zoom the table', () => {
  const view = openView({width: 600, height: 300});
  const normal = {row: view.rowHeight, column: view.columns.width(0), gutter: view.layout().left};
  assert.equal(normal.row, 26);
  key(view, '=', {ctrl: true});
  assert.equal(view.zoom, 110);
  assert.ok(view.rowHeight > normal.row && view.columns.width(0) > normal.column && view.layout().left > normal.gutter);
  assert.match(details(view), /110%/);
  key(view, '+', {ctrl: true, shift: true});
  assert.equal(view.zoom, 120);
  key(view, '-', {meta: true});
  key(view, '-', {ctrl: true});
  assert.equal(view.zoom, 100);
  assert.doesNotMatch(details(view), /%/);
  view.handle({kind: 'wheel', x: 0, y: 36, ctrl: true});
  assert.equal(view.zoom, 110);
  view.handle({kind: 'wheel', x: 0, y: -18, ctrl: true});
  assert.equal(view.zoom, 110, 'half a notch adds up but does not step');
  view.handle({kind: 'wheel', x: 0, y: -18, ctrl: true});
  assert.equal(view.zoom, 100);
  assert.equal(view.y, 0, 'a zoom wheel does not scroll');
  for (let step = 0; step < 30; step++) key(view, '=', {ctrl: true});
  assert.equal(view.zoom, 300);
  for (let step = 0; step < 40; step++) key(view, '-', {ctrl: true});
  assert.equal(view.zoom, 50);
  assert.ok(view.paint().length > 0, 'draws at the smallest size');
  key(view, '0', {ctrl: true});
  assert.equal(view.zoom, 100);
  // The expanded cell is drawn as big as the table.
  view.scroll(0, 0);
  tap(view, ...cellPoint(view, 2, 2));
  const card = view.peekBox(view.layout());
  key(view, '=', {ctrl: true});
  key(view, '=', {ctrl: true});
  view.scroll(0, 0); // zooming keeps the middle of the view, which has moved the cell out of it
  tap(view, ...cellPoint(view, 2, 2));
  assert.ok(view.peekBox(view.layout()).lineHeight > card.lineHeight);
});

test('the packaged worker sends copied text after the pixels, only to a host that announced it', () => {
  const input = Buffer.from('a,b\n1,2\n3,4\n');
  const events = [
    {kind: 'pointer', phase: 'down', button: 'primary', x: 60, y: 39},
    {kind: 'pointer', phase: 'up', x: 60, y: 39},
    {kind: 'pointer', phase: 'down', button: 'primary', x: 160, y: 65, shift: true},
    {kind: 'pointer', phase: 'up', x: 160, y: 65},
    {kind: 'key', key: 'c', ctrl: true},
    {kind: 'tick'},
  ];
  const copied = launch('csv', input, events, viewport, {ticks: true, copy: true});
  assert.equal(copied.status, 0, copied.stderr.toString());
  const [, , , , , copy, tick] = frames(copied.stdout);
  assert.equal(copy.copyText, '1\t2\n3\t4');
  assert.equal(copy.wake, 2500);
  assert.match(copy.status.items.find(item => item.id === 'details').text, /已复制 2 行 × 2 列/);
  assert.doesNotMatch(tick.status.items.find(item => item.id === 'details').text, /已复制/);
  assert.equal(tick.copyText, undefined);
  const older = launch('csv', input, events, viewport, {});
  const [, , , , , nothing] = frames(older.stdout);
  assert.equal(nothing.copy, undefined, 'a host that did not announce copy is not sent it');
  assert.equal(nothing.copyText, undefined);
  assert.equal(nothing.wake, undefined);
});

test('the Find box selects with the keys and the mouse, and copies, cuts and pastes', () => {
  const view = openView({width: 600, height: 300});
  view.host = {ticks: true, copy: true, paste: true};
  key(view, 'f', {ctrl: true});
  for (const character of ['a', 'b', ' ', 'c', 'd']) key(view, character);
  assert.equal(view.find.query, 'ab cd', 'a space is typed like any other character');
  // Keys: Shift extends from the caret, Ctrl+C and Ctrl+X take the selection.
  key(view, 'ArrowLeft', {shift: true});
  key(view, 'ArrowLeft', {shift: true});
  assert.deepEqual(view.findRange(), [3, 5]);
  key(view, 'c', {ctrl: true});
  assert.equal(view.takeCopy(), 'cd');
  key(view, 'x', {ctrl: true});
  assert.equal(view.find.query, 'ab ');
  assert.equal(view.takeCopy(), 'cd');
  assert.equal(key(view, 'c', {ctrl: true}), true, 'nothing selected: nothing to copy, and the table is left alone');
  assert.equal(view.takeCopy(), undefined);
  // Ctrl+V asks the host for the clipboard's text, once; the text comes back as a paste event.
  // A host that does not offer it is not asked.
  assert.equal(key(view, 'v', {ctrl: true}), true);
  assert.equal(view.takePaste(), 128);
  assert.equal(view.takePaste(), undefined);
  view.host = {ticks: true, copy: true};
  key(view, 'v', {meta: true});
  assert.equal(view.takePaste(), undefined);
  view.host = {ticks: true, copy: true, paste: true};
  // A paste goes in at the caret, a line break becomes a space, and it replaces a selection.
  view.handle({kind: 'paste', text: 'x\ny'});
  assert.equal(view.find.query, 'ab x y');
  key(view, 'a', {ctrl: true});
  view.handle({kind: 'paste', text: 'new'});
  assert.equal(view.find.query, 'new');
  key(view, 'Backspace');
  assert.equal(view.find.query, 'ne');
  key(view, 'Home');
  key(view, 'Delete');
  assert.equal(view.find.query, 'e');
  // The mouse: a press puts the caret between characters, a drag selects, Shift extends, and a
  // second press close after the first selects everything.
  view.find.query = 'hello world';
  view.findSelectAll();
  view.findMove(11, false);
  const bounds = view.findBounds(view.layout());
  const y = bounds.top + 13;
  const caretX = index => {
    view.findCaretAt(bounds, 0); // sets the font the query is measured in
    return bounds.left + 10 + view.measure.measureText(Array.from(view.find.query).slice(0, index).join('')).width;
  };
  press(view, 'down', caretX(2), y);
  press(view, 'move', caretX(7), y);
  press(view, 'up', caretX(7), y);
  assert.deepEqual(view.findRange(), [2, 7]);
  // Presses a few milliseconds apart are a double click, so each separate click starts afresh.
  const alone = () => { view.lastFindPress = null; };
  alone();
  tap(view, caretX(3), y);
  assert.deepEqual(view.findRange(), [3, 3]);
  alone();
  tap(view, caretX(9), y, {shift: true});
  assert.deepEqual(view.findRange(), [3, 9]);
  alone();
  press(view, 'down', caretX(4), y);
  press(view, 'move', bounds.left - 300, y); // a drag that leaves the box goes on, to its start
  press(view, 'up', bounds.left - 300, y);
  assert.deepEqual(view.findRange(), [0, 4]);
  alone();
  press(view, 'down', caretX(5), y);
  press(view, 'move', bounds.right + 300, y);
  press(view, 'up', bounds.right + 300, y);
  assert.deepEqual(view.findRange(), [5, 11], 'and to its end');
  alone();
  tap(view, caretX(6), y);
  tap(view, caretX(6), y);
  assert.deepEqual(view.findRange(), [0, 11], 'the second press selects the whole query');
  // A copy asked for from a host that cannot take it leaves the text where it is.
  view.host = null;
  key(view, 'x', {ctrl: true});
  assert.equal(view.find.query, '', 'a cut still removes the text');
  assert.equal(view.takeCopy(), undefined);
});

test('the packaged worker takes the Space key as a space in the Find box', () => {
  const input = Buffer.from('Name,Amount\nab,1\na b,2\n');
  const result = launch('csv', input, [
    {kind: 'key', key: 'f', ctrl: true},
    {kind: 'key', key: 'a'},
    {kind: 'key', key: 'Space'},
    {kind: 'key', key: 'b'},
  ]);
  assert.equal(result.status, 0, result.stderr.toString());
  const [, , , , typed] = frames(result.stdout);
  const color = (frame, x, y) => [...frame.data.subarray((y * frame.width + x) * 4, (y * frame.width + x) * 4 + 4)];
  // "a b" is the second record; "ab" would have matched the first one instead.
  assert.deepEqual(color(typed, 100, 64), [40, 86, 119, 255]);
  assert.notDeepEqual(color(typed, 100, 41), [40, 86, 119, 255]);
});

test('the packaged worker asks for the clipboard only a host that announced it, and takes a long paste', () => {
  const input = Buffer.from('Name,Amount\nab,1\n');
  const events = [
    {kind: 'key', key: 'f', ctrl: true},
    {kind: 'key', key: 'v', ctrl: true},
    {kind: 'paste', text: 'ab'.repeat(2000)}, // far more than a Find box holds, and than an old event could be
    {kind: 'key', key: 'Escape'},
  ];
  const asked = launch('csv', input, events, viewport, {ticks: true, copy: true, paste: true});
  assert.equal(asked.status, 0, asked.stderr.toString());
  const [, , request, pasted] = frames(asked.stdout);
  assert.equal(request.paste, 128);
  assert.equal(pasted.paste, undefined, 'one request, one answer');
  const older = launch('csv', input, events, viewport, {ticks: true, copy: true});
  assert.equal(older.status, 0, older.stderr.toString());
  assert.equal(frames(older.stdout)[2].paste, undefined, 'a host that did not announce paste is not asked');
});

test('the worker opens the file by path and refuses one that is not the file the host saw', () => {
  const bytes = Buffer.from('a,b\n1,2\n');
  const run = source => runWorker(extension, {args: ['csv'], bytes, open: {viewport}, source, timeout: 20_000});
  const fine = run({});
  assert.equal(fine.status, 0, fine.stderr.toString());
  // Another length or time than the host saw means the file changed after it was opened.
  for (const source of [{length: bytes.length + 1}, {modified: '1000000000000000000'}]) {
    const changed = run(source);
    assert.equal(changed.status, 1);
    assert.equal(changed.stdout.length, 0);
    assert.match(changed.stderr.toString(), /changed while it was shown/);
  }
  const missing = run({path: path.join(temporary, 'no-such-file')});
  assert.equal(missing.status, 1);
  assert.match(missing.stderr.toString(), /ENOENT/);
});

test('packaged TSV supports empty input and returns an error for an unclosed quoted cell', () => {
  const empty = launch('tsv', Buffer.alloc(0));
  assert.equal(empty.status, 0, empty.stderr.toString());
  assert.equal(frames(empty.stdout)[0].height, viewport.height);
  const utf16 = launch('tsv', Buffer.from('\ufeffName\tValue\rOne\t0', 'utf16le'));
  assert.equal(utf16.status, 0, utf16.stderr.toString());
  const statusText = Object.fromEntries(frames(utf16.stdout)[0].status.items.map(({id, text}) => [id, text]));
  assert.equal(statusText['file-type'], 'TSV');
  assert.equal(statusText.details, '1 行 × 2 列 · UTF-16LE · 制表符分隔');
  const malformed = launch('tsv', Buffer.from('name\tvalue\n"broken\tvalue'));
  assert.equal(malformed.status, 1);
  assert.equal(malformed.stdout.length, 0);
  assert.match(malformed.stderr.toString(), /Unclosed quoted cell in row 2/);
});

// ---- links to a place ----

const detailsOf = frame => frame.status?.items.find(item => item.id === 'details')?.text;

test('a link names a cell: the table opens there, says which, and reports it as its place', () => {
  const lines = Array.from({length: 160}, (_, row) => `Name ${row},${row},Value ${row}`);
  const input = Buffer.from('Name,Amount,Description\n' + lines.join('\n'));
  const result = launch('csv', input, [{kind: 'navigate', target: 'row=100&column=C'}], viewport,
    {deeplinks: true, target: 'row=5&column=2'});
  assert.equal(result.status, 0, result.stderr.toString());
  const [first, moved] = frames(result.stdout);
  assert.equal(first.location, 'row=5&column=2');
  assert.match(detailsOf(first), /B5/);
  assert.equal(moved.location, 'row=100&column=3');
  assert.match(detailsOf(moved), /C100/);
});

test('a place the table does not have is said, and the view stays where it was', () => {
  // Each in a run of its own: a message that repeats the one on screen changes nothing to send.
  const cases = [
    ['row=40', /没有链接指向/], ['column=9', /没有链接指向/], ['row=0', /无法识别/], ['sheet=x', /没有指向/],
  ];
  for (const [target, message] of cases) {
    const result = launch('csv', Buffer.from('a,b\n1,2\n3,4\n'), [], viewport, {deeplinks: true, target});
    assert.equal(result.status, 0, result.stderr.toString());
    const [first] = frames(result.stdout);
    assert.match(detailsOf(first), message, target);
    assert.equal(first.location, undefined, target);
  }
});

test('a host that did not announce links is never sent a place', () => {
  const result = launch('csv', Buffer.from('a,b\n1,2\n'), [{kind: 'navigate', target: 'row=2'}], viewport,
    {target: 'row=2'});
  assert.equal(result.status, 0, result.stderr.toString());
  for (const frame of frames(result.stdout)) assert.equal(frame.location, undefined);
});

test('sorting does not change what a link means: the row is the row of the file', () => {
  const table = new Packaged(memorySource(Buffer.from('n,v\nx,3\ny,1\nz,2\n')), 'csv');
  const view = new DelimitedView(table, {width: 420, height: 208}, {format: 'csv', encoding: 'utf-8'});
  assert.equal(view.sortPointer(1), true);
  assert.equal(table.sourceRow(1), 2, 'the smallest value is first now');
  // Row 4 of the file is "z,2"; wherever it is shown, the place says row 4.
  view.goto(new Map([['row', '4'], ['column', '2']]));
  assert.deepEqual(view.location(), [['row', 4], ['column', 2]]);
  assert.equal(view.selected.row, 2);
  view.goto(new Map([['row', '2']]));
  assert.deepEqual(view.location(), [['row', 2], ['column', 2]]);
  assert.equal(view.selected.row, 3);
});
