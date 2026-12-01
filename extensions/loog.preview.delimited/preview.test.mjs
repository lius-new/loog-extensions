import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {after, test} from 'node:test';
import {extractPackage} from '../../scripts/lib/archive.mjs';
import {artifactName, hostPlatform} from '../../scripts/lib/platform.mjs';
import {removeUnder} from '../../scripts/lib/util.mjs';
import {decode, DelimitedTable} from './table.mjs';
import {frames, packet} from '../../scripts/lib/preview/test-wire.mjs';

const here = import.meta.dirname;
const work = path.join(here, '.work');
const manifest = JSON.parse(fs.readFileSync(path.join(here, 'manifest.json'), 'utf8'));
const temporary = fs.mkdtempSync(path.join(work, 'test-'));
after(() => removeUnder(work, temporary));
const packageFile = path.join(here, 'dist', artifactName(manifest.id, manifest.version, hostPlatform()));
const extension = await extractPackage(packageFile, temporary, manifest.id);

test('CSV handles BOM, escaped quotes, quoted commas and line breaks, and missing cells', () => {
  const input = Buffer.from('\ufeff名,Notes,Price\r\n"张,三","said ""yes""\r\nagain",12\r\n李四,\r\n王五\r\n');
  const table = new DelimitedTable(decode(input), 'csv');
  assert.equal(table.rowCount, 4);
  assert.equal(table.columnCount, 3);
  assert.deepEqual(table.rows(1, 3, 0, 3), [['张,三', 'said "yes"\r\nagain', '12'], ['李四', ''], ['王五']]);
  assert.deepEqual(table.rows(1, 3, 1, 2), [['said "yes"\r\nagain'], [''], []]);
});

test('TSV handles UTF-16 byte order marks, tabs in quoted cells, and sparse row checkpoints', () => {
  const input = '\ufeffName\tValue\r' + '普通\t0\r'.repeat(130) + '页面\t"原始\t值"\t';
  for (const bytes of [Buffer.from(input, 'utf16le'), Buffer.from(input, 'utf16le').swap16()]) {
    const table = new DelimitedTable(decode(bytes), 'tsv');
    assert.equal(table.rowCount, 132);
    assert.equal(table.columnCount, 3);
    assert.deepEqual(table.rows(129, 3, 0, 3), [['普通', '0'], ['普通', '0'], ['页面', '原始\t值', '']]);
  }
  assert.throws(() => decode(Buffer.from([0xff, 0x81, 0x00])), /UTF-8/);
});

const viewport = {width: 420, height: 208};
function launch(format, input, events = []) {
  const open = packet({kind: 'open', protocol: 2, length: input.length, viewport});
  const result = spawnSync(process.execPath, ['render.mjs', format], {
    cwd: extension, input: Buffer.concat([open, input, ...events.map(packet)]),
    maxBuffer: 5 * 1024 * 1024, timeout: 20_000,
  });
  assert.ifError(result.error);
  return result;
}

test('packaged table keeps row one as headers while scrolling and sorting', () => {
  const lines = Array.from({length: 160}, (_, row) => `Name ${row},${row},Value ${row},Status ${row}`);
  const input = Buffer.from('Name,Amount,Description,Status\n' + lines.join('\n'));
  const result = launch('csv', input, [
    {kind: 'wheel', x: 0, y: -84},
    {kind: 'key', key: 'ArrowRight'},
    {kind: 'pointer', phase: 'down', button: 'primary', x: 212, y: 13},
    {kind: 'resize', viewport: {width: 370, height: 172}},
    {kind: 'key', key: 'unknown'},
  ]);
  assert.equal(result.status, 0, result.stderr.toString());
  const [initial, vertical, horizontal, sorted, resized, noop] = frames(result.stdout);
  const statusText = Object.fromEntries(initial.status.items.map(({id, text}) => [id, text]));
  assert.equal(statusText['file-type'], 'CSV');
  assert.equal(statusText.details, '160 行 × 4 列 · UTF-8 · 逗号分隔');
  assert.equal(statusText.readonly, '只读');
  assert.equal(vertical.status, undefined);
  const stickyArea = viewport.width * 26 * 4;
  assert.deepEqual(initial.data.subarray(0, stickyArea), vertical.data.subarray(0, stickyArea));
  assert.notDeepEqual(initial.data.subarray(stickyArea), vertical.data.subarray(stickyArea));
  assert.notDeepEqual(vertical.data.subarray(0, stickyArea), horizontal.data.subarray(0, stickyArea));
  assert.notDeepEqual(horizontal.data, sorted.data);
  assert.deepEqual(sorted.data.subarray(0, 4), horizontal.data.subarray(0, 4));
  assert.deepEqual([resized.width, resized.height], [370, 172]);
  assert.deepEqual([noop.width, noop.height, noop.data.length], [0, 0, 0]);
  assert.deepEqual([...initial.data.subarray(0, 4)], [22, 18, 17, 255]);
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
  assert.deepEqual(color(found, 150, 41), active);
  assert.deepEqual(color(next, 150, 64), active);
  assert.deepEqual(color(next, 150, 91), color(initial, 150, 91));
  assert.deepEqual(closed.data, initial.data);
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
