import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {after, test} from 'node:test';
import {pathToFileURL} from 'node:url';
import {extractPackage} from '../../scripts/lib/archive.mjs';
import {artifactName, hostPlatform} from '../../scripts/lib/platform.mjs';
import {removeUnder} from '../../scripts/lib/util.mjs';
import {frames, memorySource, previewTheme, runWorker} from '../../scripts/lib/preview/test-wire.mjs';

const here = import.meta.dirname;
const work = path.join(here, '.work');
const manifest = JSON.parse(fs.readFileSync(path.join(here, 'manifest.json'), 'utf8'));
const temporary = fs.mkdtempSync(path.join(work, 'test-'));
after(() => removeUnder(work, temporary));
const archive = path.join(here, 'dist', artifactName(manifest.id, manifest.version, hostPlatform()));
const extension = await extractPackage(archive, temporary, manifest.id);
const {Workbook} = await import(pathToFileURL(path.join(extension, 'workbook.mjs')));
const openBuffer = (bytes, options) => Workbook.open(memorySource(bytes), options);
const {read, utils, write} = await import(pathToFileURL(path.join(extension, 'node_modules/xlsx/xlsx.mjs')));

function sampleWorkbook() {
  const workbook = utils.book_new();
  const overview = utils.aoa_to_sheet([
    ['项目', 'Date', 'Rate', 'Total', 'Pending', 'Done'],
    ['广州市', {t: 'n', v: 45658, z: 'yyyy-mm-dd'}, {t: 'n', v: 0.42, z: '0%'},
      {t: 'n', v: 72, f: '6*12'}, {t: 'n', f: '6*13'}, true],
  ]);
  utils.sheet_add_aoa(overview, [['Far right']], {origin: 'J40'});
  utils.book_append_sheet(workbook, overview, 'Overview');
  utils.book_append_sheet(workbook, utils.aoa_to_sheet([['Hidden']]), 'Internal');
  utils.book_set_sheet_visibility(workbook, 'Internal', 1);
  utils.book_append_sheet(workbook, utils.aoa_to_sheet([['天气', '温度'], ['晴', 23]]), '温度');
  utils.book_append_sheet(workbook, utils.aoa_to_sheet([]), 'Empty');
  return write(workbook, {type: 'buffer', bookType: 'xlsx', compression: true});
}

test('keeps worksheet coordinates and displays number formats and formula cache values', async () => {
  const workbook = await openBuffer(sampleWorkbook());
  assert.deepEqual(workbook.sheets.map(sheet => sheet.name), ['Overview', '温度', 'Empty']);
  const overview = await workbook.load(0);
  assert.deepEqual([overview.rowCount, overview.columnCount], [40, 10]);
  assert.deepEqual(overview.rows(1, 1, 0, 6), [['广州市', '2025-01-01', '42%', '72', '=6*13', 'TRUE']]);
  assert.equal(overview.formula({row: 1, column: 3}), '=6*12');
  assert.deepEqual([...overview.find('far right')], [{row: 39, column: 9}]);
  assert.deepEqual(overview.rows(38, 2, 8, 10), [['', ''], ['', 'Far right']]);
  assert.deepEqual((await workbook.load(1)).rows(0, 2, 0, 2), [['天气', '温度'], ['晴', '23']]);
  assert.equal((await workbook.load(2)).rowCount, 0);
  workbook.close();
});

// ---- the same text as SheetJS shows ----

/** What the preview showed before worksheets were read where they lie: SheetJS parsed the sheet whole. */
function expectedText(cell, limit = 1024) {
  if (!cell) return '';
  if (cell.f && (cell.v == null || cell.t === 'z')) return '=' + cell.f;
  if (cell.t === 'b') return cell.v ? 'TRUE' : 'FALSE';
  return String(cell.w ?? cell.v ?? '').slice(0, limit);
}

function variedWorkbook() {
  const workbook = utils.book_new();
  const number = (v, z, f) => ({t: 'n', v, z, f});
  const rows = [
    ['text', 'with & ampersand < less > more "quote"', '  padded  ', 'line\nbreak', '中文 and 日本語', '', 'x'.repeat(2000)],
    [1, -2, 3.5, 0.1 + 0.2, 1e21, 1.5e-9, 123456789012],
    [number(0.256, '0.00%'), number(1234.5, '#,##0.00'), number(-1234.5, '"$"#,##0.00_);[Red]\\("$"#,##0.00\\)'),
      number(0.75, '# ?/?'), number(12345.678, '0.00E+00'), number(7, '0 "units"'), number(5, '@')],
    [number(45658, 'yyyy-mm-dd'), number(45658.75, 'yyyy-mm-dd hh:mm'), number(45658, 'mmmm d, yyyy'), number(0.5, 'h:mm AM/PM'), number(45658, 'dddd')],
    [true, false, {t: 'e', v: 7, w: '#DIV/0!'}, {t: 's', v: 'cached', f: 'A1&"x"'}, number(9, undefined, 'SUM(A2:C2)'), {t: 'n', f: '1+1'}],
  ];
  const sheet = utils.aoa_to_sheet(rows);
  // Far apart: past a block of 128 rows, with empty rows and columns between.
  utils.sheet_add_aoa(sheet, [['row 200']], {origin: 'C200'});
  utils.sheet_add_aoa(sheet, [['row 400, far right']], {origin: 'AB400'});
  for (let row = 10; row < 140; row += 7) utils.sheet_add_aoa(sheet, [[row, `r${row}`]], {origin: {r: row, c: 1}});
  utils.book_append_sheet(workbook, sheet, 'Varied');
  return write(workbook, {type: 'buffer', bookType: 'xlsx', compression: true});
}

test('every cell shows the text SheetJS gives it', async () => {
  const bytes = variedWorkbook();
  const expected = read(bytes, {type: 'buffer', sheets: [0], nodim: true, sheetStubs: true}).Sheets.Varied;
  const worksheet = await (await openBuffer(bytes)).load(0);
  const range = utils.decode_range(expected['!ref']);
  assert.deepEqual([worksheet.rowCount, worksheet.columnCount], [range.e.r + 1, range.e.c + 1]);
  const shown = worksheet.rows(0, worksheet.rowCount, 0, worksheet.columnCount);
  for (let row = 0; row < worksheet.rowCount; row++) {
    for (let column = 0; column < worksheet.columnCount; column++) {
      const cell = expected[utils.encode_cell({r: row, c: column})];
      assert.equal(shown[row][column], expectedText(cell), `${utils.encode_cell({r: row, c: column})}`);
    }
  }
  assert.equal(worksheet.cellText(0, 6), 'x'.repeat(2000));
  assert.equal(worksheet.formula({row: 4, column: 3}), '=A1&"x"');
});

test('Find sees the same cells as the grid shows', async () => {
  const worksheet = await (await openBuffer(variedWorkbook())).load(0);
  const everything = worksheet.rows(0, worksheet.rowCount, 0, worksheet.columnCount);
  for (const query of ['ampersand', '中文', 'row 400', '2025', '%', 'units', 'r1', 'january', 'true', '#div', 'x', '1.5', '1,234']) {
    const expected = [];
    everything.forEach((cells, row) => cells.forEach((text, column) => {
      if (text && text.toLowerCase().includes(query)) expected.push({row, column});
    }));
    assert.deepEqual([...worksheet.find(query)], expected, query);
  }
});

test('a worksheet kept in a file reads the same as one kept in memory', async () => {
  const bytes = variedWorkbook();
  const inMemory = await (await openBuffer(bytes)).load(0);
  const workbook = await openBuffer(bytes, {memoryLimit: 256});
  const onDisk = await workbook.load(0);
  assert.ok(onDisk.onDisk && !inMemory.onDisk);
  const all = worksheet => worksheet.rows(0, worksheet.rowCount, 0, worksheet.columnCount);
  assert.deepEqual(all(onDisk), all(inMemory));
  assert.deepEqual([...onDisk.find('r')], [...inMemory.find('r')]);
  // Scrolling far and back goes through the blocks that are kept and the ones that are read again.
  for (const row of [399, 0, 200, 8, 399, 100]) assert.deepEqual(onDisk.rows(row, 1, 0, 30), inMemory.rows(row, 1, 0, 30));
  workbook.close();
});

test('worksheets are read when they are asked for, and given up when they are not shown', async () => {
  const book = utils.book_new();
  for (const name of ['One', 'Two', 'Three', 'Four']) {
    utils.book_append_sheet(book, utils.aoa_to_sheet([[name], ['a'.repeat(400)]]), name);
  }
  const workbook = await openBuffer(write(book, {type: 'buffer', bookType: 'xlsx', compression: true}), {memoryLimit: 64});
  assert.equal(workbook.loaded(0), undefined);
  const [one, two] = [await workbook.load(0), await workbook.load(1)];
  assert.equal(workbook.loaded(0), one);
  assert.strictEqual(await workbook.load(1), two);
  await workbook.load(2);
  // Only two worksheets are kept as files: the one shown longest ago is closed.
  await workbook.load(3);
  assert.equal(workbook.loaded(0), undefined);
  assert.equal((await workbook.load(0)).rows(0, 1, 0, 1)[0][0], 'One');
  workbook.close();
});

test('no size is refused: a worksheet of 150 MiB of XML opens, and is read by range', async () => {
  const {writeLargeWorkbook} = await import(pathToFileURL(path.join(here, 'large-fixture.mjs')));
  const file = path.join(temporary, 'large.xlsx');
  const rows = 1_000_000;
  await writeLargeWorkbook(file, rows);
  const {openSource} = await import(pathToFileURL(path.join(extension, 'worker.mjs')));
  const stat = fs.statSync(file, {bigint: true});
  const source = openSource({path: file, length: Number(stat.size), modified: String(stat.mtimeNs)});
  const workbook = await Workbook.open(source);
  const sheet = await workbook.load(0);
  assert.ok(sheet.size > 128 * 1024 * 1024, 'more XML than the old limit allowed');
  assert.ok(sheet.onDisk);
  assert.deepEqual([sheet.rowCount, sheet.columnCount], [rows, 3]);
  assert.deepEqual(sheet.rows(rows - 2, 2, 0, 3), [[String(rows - 1), `n${rows - 1}`, '7'], [String(rows), `n${rows}`, '7']]);
  assert.deepEqual(sheet.rows(500_000, 1, 0, 3), [['500001', 'n500001', '7']]);
  assert.deepEqual([...sheet.find(`n${rows}`)], [{row: rows - 1, column: 1}]);
  workbook.close();
  source.close();
});

// ---- shared formulas ----

test('a shared formula is written out for each cell that uses it, as filling it down would', async () => {
  const {shiftFormula} = await import(pathToFileURL(path.join(extension, 'sheet.mjs')));
  assert.equal(shiftFormula('A1*2', 2, 0), 'A3*2');
  assert.equal(shiftFormula('A1+$B$2+C$3+$D4', 1, 1), 'B2+$B$2+D$3+$D5');
  assert.equal(shiftFormula('SUM(A1:B2)+SUM(C:D)+SUM(1:2)', 3, 2), 'SUM(C4:D5)+SUM(E:F)+SUM(4:5)');
  assert.equal(shiftFormula('Sheet2!A1+\'My Sheet\'!B1', 1, 0), 'Sheet2!A2+\'My Sheet\'!B2');
  // Text, and function names that look like cells, stay as they are.
  assert.equal(shiftFormula('"A1"&LOG10(A1)&ATAN2(A1,B1)', 1, 0), '"A1"&LOG10(A2)&ATAN2(A2,B2)');
  assert.equal(shiftFormula('A1+\'A1\'!A1', 0, 0), 'A1+\'A1\'!A1');
  assert.equal(shiftFormula('A1', -1, 0), 'A1');

  const {writeWorkbook} = await import(pathToFileURL(path.join(here, 'large-fixture.mjs')));
  const file = path.join(temporary, 'shared.xlsx');
  await writeWorkbook(file, async push => {
    await push('<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' +
      '<row r="1"><c r="A1"><v>1</v></c><c r="B1"><f t="shared" ref="B1:B3" si="0">A1*2+$A$1+SUM(A:A)</f><v>2</v></c><c r="C1"><f t="shared" ref="C1:D1" si="1">A1+B1</f><v>3</v></c><c r="D1"><f t="shared" si="1"/><v>5</v></c></row>' +
      '<row r="2"><c r="A2"><v>2</v></c><c r="B2"><f t="shared" si="0"/><v>5</v></c></row>' +
      '<row r="3"><c r="A3"><v>3</v></c><c r="B3"><f t="shared" si="0"/><v>7</v></c></row>' +
      '</sheetData></worksheet>');
  });
  const {openSource} = await import(pathToFileURL(path.join(extension, 'worker.mjs')));
  const stat = fs.statSync(file, {bigint: true});
  const source = openSource({path: file, length: Number(stat.size), modified: String(stat.mtimeNs)});
  const workbook = await Workbook.open(source, {memoryLimit: 64});
  const sheet = await workbook.load(0);
  assert.equal(sheet.formula({row: 0, column: 1}), '=A1*2+$A$1+SUM(A:A)');
  assert.equal(sheet.formula({row: 1, column: 1}), '=A2*2+$A$1+SUM(A:A)');
  assert.equal(sheet.formula({row: 2, column: 1}), '=A3*2+$A$1+SUM(A:A)');
  assert.equal(sheet.formula({row: 0, column: 3}), '=B1+C1');
  assert.deepEqual(sheet.rows(2, 1, 0, 2), [['3', '7']]);
  workbook.close();
  source.close();
});

const viewport = {width: 450, height: 226};
function launch(bytes, events = []) {
  const result = runWorker(extension, {
    bytes, open: {viewport}, events, maxBuffer: 5 * 1024 * 1024, timeout: 20_000,
  });
  assert.ifError(result.error);
  return result;
}

test('bottom arrows switch worksheets with all tabs visible and restore the previous scroll position', () => {
  const pointer = x => ({kind: 'pointer', phase: 'down', button: 'primary', x, y: viewport.height - 12});
  const result = launch(sampleWorkbook(), [
    {kind: 'wheel', x: -168, y: -56},
    pointer(34),
    pointer(14),
    {kind: 'resize', viewport: {width: 350, height: 180}},
    {kind: 'key', key: 'unknown'},
  ]);
  assert.equal(result.status, 0, result.stderr.toString());
  const [initial, scroll, second, restored, resized, noop] = frames(result.stdout);
  const status = (frame, id) => frame.status.items.find(item => item.id === id).text;
  assert.equal(status(initial, 'file-type'), 'XLSX');
  assert.equal(status(initial, 'details'), '40 行 × 10 列');
  assert.equal(status(initial, 'readonly'), '只读');
  assert.equal(scroll.status, undefined);
  assert.equal(status(second, 'details'), '2 行 × 2 列');
  assert.equal(status(restored, 'details'), '40 行 × 10 列');
  assert.notDeepEqual(initial.data, scroll.data);
  assert.notDeepEqual(second.data, scroll.data);
  assert.deepEqual(restored.data, scroll.data);
  assert.deepEqual([resized.width, resized.height], [350, 180]);
  assert.deepEqual([noop.width, noop.height, noop.data.length], [0, 0, 0]);
});

test('bottom arrows keep the selected tab visible in a narrow preview and stop at the ends', () => {
  const narrow = {width: 120, height: 160};
  const pointer = x => ({kind: 'pointer', phase: 'down', button: 'primary', x, y: narrow.height - 12});
  const result = launch(sampleWorkbook(), [
    {kind: 'resize', viewport: narrow},
    pointer(14), pointer(34), pointer(34), pointer(34), pointer(14),
  ]);
  assert.equal(result.status, 0, result.stderr.toString());
  const [, first, beforeFirst, second, last, afterLast, back] = frames(result.stdout);
  const details = frame => frame.status.items.find(item => item.id === 'details').text;
  assert.equal(details(second), '2 行 × 2 列');
  assert.equal(details(last), '0 行 × 0 列');
  assert.equal(details(back), '2 行 × 2 列');
  assert.equal(beforeFirst.data.length, 0);
  assert.equal(afterLast.data.length, 0);
  const underline = (narrow.width * (narrow.height - 1) + 54) * 4;
  assert.deepEqual(second.data.subarray(underline, underline + 4), first.data.subarray(underline, underline + 4));
});

test('packaged worker rejects files without a valid workbook archive', () => {
  const result = launch(Buffer.from('data,not a workbook'));
  assert.equal(result.status, 1);
  assert.equal(result.stdout.length, 0);
  assert.match(result.stderr.toString(), /unencrypted \.xlsx/);
});

test('Find follows the active worksheet and leaves its grid in place', () => {
  const result = launch(sampleWorkbook(), [
    {kind: 'key', key: 'f', ctrl: true},
    {kind: 'text', id: 'find', event: 'commit', text: '晴'},
    {kind: 'pointer', phase: 'down', button: 'primary', x: 170, y: viewport.height - 12},
    {kind: 'key', key: 'Escape'},
  ]);
  assert.equal(result.status, 0, result.stderr.toString());
  const [, , , second, closed] = frames(result.stdout);
  const sample = (row, column) => (row * viewport.width + column) * 4;
  // The match is the first column of the second row, below the toolbar and the heading.
  assert.deepEqual([...second.data.subarray(sample(93, 88), sample(93, 88) + 4)], [40, 86, 119, 255]);
  assert.notDeepEqual(second.data, closed.data);
});

// ---- links to a place ----

const linkedLaunch = (events, open) => {
  const result = runWorker(extension, {
    bytes: sampleWorkbook(), open: {viewport, deeplinks: true, ...open}, events, maxBuffer: 5 * 1024 * 1024,
    timeout: 20_000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr.toString());
  return frames(result.stdout);
};
const details = frame => frame.status?.items.find(item => item.id === 'details')?.text;

test('a host theme updates the formula bar and sheet tabs in place', () => {
  const light = previewTheme({panel: '#e1d0c3'});
  const dark = previewTheme({panel: '#182b40'});
  const [initial, changed] = linkedLaunch([{kind: 'theme', theme: dark}], {
    theme: light, target: 'sheet=Overview&cell=D2',
  });
  const pixel = (frame, y) => [...frame.data.subarray(y * frame.width * 4, y * frame.width * 4 + 4)];
  for (const y of [0, viewport.height - 2]) {
    assert.deepEqual(pixel(initial, y), [0xc3, 0xd0, 0xe1, 255]);
    assert.deepEqual(pixel(changed, y), [0x40, 0x2b, 0x18, 255]);
  }
  assert.equal(initial.location, 'sheet=Overview&cell=D2');
  assert.equal(changed.location, undefined);
});

test('a link names a worksheet and a cell: the workbook opens there and reports it as its place', () => {
  const sheet = encodeURIComponent('温度');
  const [first, back] = linkedLaunch([{kind: 'navigate', target: 'sheet=Overview&cell=D2'}], {target: `sheet=${sheet}&cell=B2`});
  assert.equal(first.location, `sheet=${sheet}&cell=B2`);
  assert.equal(details(first), '2 行 × 2 列');
  assert.equal(back.location, 'sheet=Overview&cell=D2');
  assert.equal(details(back), '40 行 × 10 列');
});

test('a range is selected, and a cell alone stays on the worksheet that is shown', () => {
  const [ranged, same] = linkedLaunch([{kind: 'navigate', target: 'cell=D2'}], {target: 'cell=A1:C2'});
  assert.match(details(ranged), /已选 2 行 × 3 列/);
  assert.equal(ranged.location, 'sheet=Overview&cell=C2');
  assert.equal(same.location, 'sheet=Overview&cell=D2');
});

test('what the workbook does not have is said, and the view stays where it was', () => {
  const [first, missing, outside, unreadable, none] = linkedLaunch([
    {kind: 'navigate', target: 'sheet=Nowhere&cell=A1'},
    {kind: 'navigate', target: 'cell=Z999'},
    {kind: 'navigate', target: 'cell=7B'},
    {kind: 'navigate', target: 'page=3'},
  ], {target: 'cell=B2'});
  assert.equal(first.location, 'sheet=Overview&cell=B2');
  assert.match(details(missing), /没有名为“Nowhere”/);
  assert.match(details(outside), /没有链接指向的单元格/);
  assert.match(details(unreadable), /无法识别/);
  assert.match(details(none), /没有指向/);
  for (const frame of [missing, outside, unreadable, none]) assert.equal(frame.location, undefined);
});
