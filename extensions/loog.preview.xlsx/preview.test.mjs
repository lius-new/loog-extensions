import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {after, test} from 'node:test';
import {pathToFileURL} from 'node:url';
import {extractPackage} from '../../scripts/lib/archive.mjs';
import {artifactName, hostPlatform} from '../../scripts/lib/platform.mjs';
import {removeUnder} from '../../scripts/lib/util.mjs';
import {frames, memorySource, runWorker} from '../../scripts/lib/preview/test-wire.mjs';

const here = import.meta.dirname;
const work = path.join(here, '.work');
const manifest = JSON.parse(fs.readFileSync(path.join(here, 'manifest.json'), 'utf8'));
const temporary = fs.mkdtempSync(path.join(work, 'test-'));
after(() => removeUnder(work, temporary));
const archive = path.join(here, 'dist', artifactName(manifest.id, manifest.version, hostPlatform()));
const extension = await extractPackage(archive, temporary, manifest.id);
const {Workbook} = await import(pathToFileURL(path.join(extension, 'workbook.mjs')));
const openBuffer = bytes => Workbook.open(memorySource(bytes));
const {utils, write} = await import(pathToFileURL(path.join(extension, 'node_modules/xlsx/xlsx.mjs')));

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
  const overview = workbook.worksheet(0);
  assert.deepEqual([overview.rowCount, overview.columnCount], [40, 10]);
  assert.deepEqual(overview.rows(1, 1, 0, 6), [['广州市', '2025-01-01', '42%', '72', '=6*13', 'TRUE']]);
  assert.equal(overview.formula({row: 1, column: 3}), '=6*12');
  assert.deepEqual([...overview.find('far right')], [{row: 39, column: 9}]);
  assert.deepEqual(overview.rows(38, 2, 8, 10), [['', ''], ['', 'Far right']]);
  assert.deepEqual(workbook.worksheet(1).rows(0, 2, 0, 2), [['天气', '温度'], ['晴', '23']]);
  assert.equal(workbook.worksheet(2).rowCount, 0);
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
