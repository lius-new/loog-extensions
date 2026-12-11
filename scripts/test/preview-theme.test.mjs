import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {frames, previewTheme, runWorker} from '../lib/preview/test-wire.mjs';

test('the preview worker applies supported themes before painting and retains its view', t => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'loog-preview-theme-'));
  t.after(() => fs.rmSync(folder, {recursive: true, force: true}));
  const worker = new URL('../lib/preview/worker.mjs', import.meta.url).href;
  fs.writeFileSync(path.join(folder, 'render.mjs'), `
import {runPreview} from ${JSON.stringify(worker)};
await runPreview((_source, size, colors) => {
  const initial = colors.surface;
  let step = 0;
  let applied = '';
  return {
    size,
    handle() { step++; return true; },
    async themeChanged() {
      await new Promise(resolve => setImmediate(resolve));
      applied = this.colors.surface;
    },
    status() {
      return {gap: 0, items: [{id: 'state', kind: 'text', text: [initial, step, applied].join('/')}]};
    },
    paint() { return Uint8Array.of(...Buffer.from(this.colors.surface.slice(1), 'hex'), 255); },
  };
});
`);
  const run = (theme, events = []) => {
    const worker = runWorker(folder, {
      bytes: Buffer.alloc(0), open: {viewport: {width: 1, height: 1}, theme}, events, timeout: 5000,
    });
    assert.ifError(worker.error);
    assert.equal(worker.status, 0, worker.stderr.toString());
    return frames(worker.stdout);
  };
  const [fallback] = run();
  assert.deepEqual([...fallback.data], [0x1b, 0x16, 0x14, 255]);
  const [initial, moved, themed, unsupported, malformed, stillThemed] = run(previewTheme({background: '#112233'}), [
    {kind: 'key', key: 'ArrowDown'},
    {kind: 'theme', theme: previewTheme({background: '#8899aa'})},
    {kind: 'theme', theme: {version: 2, colors: {background: '#ffffff'}}},
    {kind: 'theme', theme: previewTheme({background: 'white'})},
    {kind: 'key', key: 'ArrowDown'},
  ]);
  assert.deepEqual([...initial.data], [0x33, 0x22, 0x11, 255]);
  assert.equal(moved.status.items[0].text, '#112233/1/');
  assert.deepEqual([...themed.data], [0xaa, 0x99, 0x88, 255]);
  assert.equal(themed.status.items[0].text, '#112233/1/#8899aa');
  assert.equal(unsupported.data.length, 0);
  assert.equal(malformed.data.length, 0);
  assert.deepEqual(stillThemed.data, themed.data);
  assert.equal(stillThemed.status.items[0].text, '#112233/2/#8899aa');
});
