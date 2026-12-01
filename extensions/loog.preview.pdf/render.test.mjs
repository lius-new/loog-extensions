import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {after, test} from 'node:test';
import * as tar from 'tar';
import {artifactName, hostPlatform} from '../../scripts/lib/platform.mjs';

const manifest = JSON.parse(fs.readFileSync(new URL('./manifest.json', import.meta.url), 'utf8'));
const temporary = fs.mkdtempSync(path.join(import.meta.dirname, '.work', 'test-'));
after(() => fs.rmSync(temporary, {recursive: true, force: true}));
const file = path.join(import.meta.dirname, 'dist', artifactName(manifest.id, manifest.version, hostPlatform()));
await tar.x({file, cwd: temporary});
const extension = path.join(temporary, manifest.id);

function samplePdf() {
  const stream = color => {
    const drawing = `${color} rg 0 0 72 36 re f\n`;
    return `<< /Length ${drawing.length} >>\nstream\n${drawing}endstream`;
  };
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 72 36] /Resources << >> /Contents 5 0 R >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 72 36] /Resources << >> /Contents 6 0 R >>',
    stream('1 0 0'),
    stream('0 0 1'),
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf);
}

function packet(event) {
  const json = Buffer.from(JSON.stringify(event));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(json.length);
  return Buffer.concat([header, json]);
}

const viewport = {width: 360, height: 260};
const start = (events, input = samplePdf()) => {
  const open = packet({kind: 'open', length: input.length, viewport});
  return spawnSync(process.execPath, ['render.mjs'], {
    cwd: extension, input: Buffer.concat([open, input, ...events.map(packet)]),
    timeout: 20_000, maxBuffer: 4 * 1024 * 1024,
  });
};

function frames(bytes) {
  const items = [];
  let offset = 0;
  while (offset < bytes.length) {
    const width = bytes.readUInt32LE(offset);
    const height = bytes.readUInt32LE(offset + 4);
    const length = width * height * 4;
    offset += 8;
    assert.ok(offset + length <= bytes.length, 'whole frame');
    items.push({width, height, pixels: bytes.subarray(offset, offset + length)});
    offset += length;
  }
  return items;
}

function pixel(frame, x, y) {
  const offset = (y * frame.width + x) * 4;
  return [...frame.pixels.subarray(offset, offset + 4)];
}

test('renders two pages, handles toolbar input and zoom, and preserves the page on resize', () => {
  const result = start([
    {kind: 'pointer', phase: 'down', button: 'primary', x: 195, y: 17},
    {kind: 'key', key: '+'},
    {kind: 'resize', viewport: {width: 266, height: 218}},
    {kind: 'key', key: 'unknown'},
  ]);
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr.toString());
  const [first, second, zoom, resized, noop] = frames(result.stdout);
  const red = [0, 0, 255, 255];
  const blue = [255, 0, 0, 255];
  assert.deepEqual(pixel(first, 180, 140), red);
  assert.deepEqual(pixel(second, 180, 140), blue);
  assert.notDeepEqual(pixel(second, 2, 140), blue);
  assert.deepEqual(pixel(zoom, 2, 140), blue);
  assert.deepEqual([resized.width, resized.height], [266, 218]);
  assert.deepEqual(pixel(resized, 133, 110), blue);
  assert.equal(noop.pixels.length, 0);
});

test('reports an invalid PDF without publishing a frame', () => {
  const result = start([], Buffer.from('broken'));
  assert.ifError(result.error);
  assert.equal(result.status, 1);
  assert.equal(result.stdout.length, 0);
  assert.match(result.stderr.toString(), /readable PDF/);
});
