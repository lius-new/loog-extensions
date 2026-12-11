import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {after, test} from 'node:test';
import * as tar from 'tar';
import {artifactName, hostPlatform} from '../../scripts/lib/platform.mjs';
import {frames, previewTheme, runWorker} from '../../scripts/lib/preview/test-wire.mjs';

const manifest = JSON.parse(fs.readFileSync(new URL('./manifest.json', import.meta.url), 'utf8'));
const temporary = fs.mkdtempSync(path.join(import.meta.dirname, '.work', 'test-'));
after(() => fs.rmSync(temporary, {recursive: true, force: true}));
const file = path.join(import.meta.dirname, 'dist', artifactName(manifest.id, manifest.version, hostPlatform()));
await tar.x({file, cwd: temporary});
const extension = path.join(temporary, manifest.id);

// `padding` puts that many bytes of comment before the first object, so a page lies far beyond
// the start of the file, where a reader that took only its beginning would not find it.
function samplePdf(padding = 0, height = 36) {
  const stream = color => {
    const drawing = `${color} rg 0 0 72 36 re f\n`;
    return `<< /Length ${drawing.length} >>\nstream\n${drawing}endstream`;
  };
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 72 ${height}] /Resources << >> /Contents 5 0 R >>`,
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 72 ${height}] /Resources << >> /Contents 6 0 R >>`,
    stream('1 0 0'),
    stream('0 0 1'),
  ];
  let pdf = '%PDF-1.4\n' + (padding ? '%' + 'x'.repeat(padding - 2) + '\n' : '');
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

const viewport = {width: 360, height: 260};
// The dock needs about 310 px of height; the small viewport above is too short to show it.
const tall = {width: 520, height: 420};
const start = (events, input = samplePdf(), {ticks = true, size = viewport} = {}) => {
  return runWorker(extension, {
    bytes: input, open: {ticks, viewport: size}, events, timeout: 20_000, maxBuffer: 32 * 1024 * 1024,
  });
};

function pixel(frame, x, y) {
  const offset = (y * frame.width + x) * 4;
  return [...frame.data.subarray(offset, offset + 4)];
}

test('opening and changing the host theme recolors the stage, toolbar and rail without recoloring the PDF', () => {
  const light = previewTheme({background: '#ece5df', panel: '#e0d5cb'});
  const dark = previewTheme({background: '#212328', panel: '#303238'});
  const result = runWorker(extension, {
    bytes: samplePdf(), open: {viewport: tall, theme: light}, events: [{kind: 'theme', theme: dark}],
    timeout: 20_000, maxBuffer: 4 * 1024 * 1024,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr.toString());
  const [first, changed] = frames(result.stdout);
  assert.deepEqual(pixel(first, 130, 4), [0xdf, 0xe5, 0xec, 255]);
  assert.deepEqual(pixel(changed, 130, 4), [0x28, 0x23, 0x21, 255]);
  assert.deepEqual(pixel(first, 5, 5), [0xcb, 0xd5, 0xe0, 255]);
  assert.deepEqual(pixel(changed, 5, 5), [0x38, 0x32, 0x30, 255]);
  assert.deepEqual(pixel(first, 470, 100), [0xcb, 0xd5, 0xe0, 255]);
  assert.deepEqual(pixel(changed, 470, 100), [0x38, 0x32, 0x30, 255]);
  assert.deepEqual(pixel(first, 300, 130), [0, 0, 255, 255]);
  assert.deepEqual(pixel(changed, 300, 130), pixel(first, 300, 130));
});

test('renders PDF thumbnails, names the file type in the status bar and preserves the page on resize', () => {
  const result = start([
    {kind: 'pointer', phase: 'down', button: 'primary', x: 45, y: 166},
    {kind: 'key', key: '+', ctrl: false, shift: true, alt: false, meta: false},
    {kind: 'resize', viewport: {width: 266, height: 218}},
    {kind: 'key', key: 'x', ctrl: false, shift: false, alt: false, meta: false},
  ]);
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr.toString());
  const [first, second, zoom, resized, noop] = frames(result.stdout);
  // Zoom, pages and the other controls moved to the dock; the status bar keeps the file type.
  assert.deepEqual(first.status.items.map(item => [item.id, item.kind, item.text]), [['file-type', 'text', 'PDF']]);
  assert.equal(second.status, undefined);
  assert.equal(resized.status, undefined);
  const red = [0, 0, 255, 255];
  const blue = [255, 0, 0, 255];
  const accent = [248, 140, 129, 255];
  assert.deepEqual(pixel(first, 226, 130), red);
  assert.deepEqual(pixel(first, 45, 50), red);
  assert.deepEqual(pixel(first, 45, 168), blue);
  assert.deepEqual(pixel(first, 12, 50), accent);
  assert.notDeepEqual(pixel(second, 12, 50), accent);
  assert.deepEqual(pixel(second, 12, 168), accent);
  assert.deepEqual(pixel(second, 226, 130), blue);
  assert.notDeepEqual(pixel(second, 94, 130), blue);
  assert.deepEqual(pixel(zoom, 94, 130), blue);
  assert.deepEqual([resized.width, resized.height], [266, 218]);
  assert.deepEqual(pixel(resized, 167, 150), blue);
  assert.equal(noop.data.length, 0);
});

test('opens a file far larger than its first chunk by reading the ranges it needs', () => {
  const input = samplePdf(8 * 1024 * 1024);
  assert.ok(input.length > 8 * 1024 * 1024);
  const result = start([], input);
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr.toString());
  const [first] = frames(result.stdout);
  assert.deepEqual(pixel(first, 226, 130), [0, 0, 255, 255]);
});

// The two sample pages form one column. At 360 x 260 the area is 267 px wide, a page is 243 x 121.5
// px at 100%, the pages start at y=12 and y=145.5, and the column can scroll 19 px.
test('the pages scroll as one column: by a few pixels, by a notch, and to the end', () => {
  const key = (name, shift = false) => ({kind: 'key', key: name, ctrl: false, shift, alt: false, meta: false});
  const result = start([
    key('+', true),
    key('+', true), // 130%: pages 158 px high, the column scrolls 92 px
    {kind: 'wheel', x: 0, y: -10}, // ten smooth pixels down
    {kind: 'wheel', x: 0, y: -36}, // a notch scrolls further than it reports
    {kind: 'wheel', x: 0, y: 36}, // and back up
  ]);
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr.toString());
  const [, , zoomed, smooth, notch, back] = frames(result.stdout);
  const red = [0, 0, 255, 255];
  const blue = [255, 0, 0, 255];
  const stage = [34, 27, 24, 255];
  // First page ends at y=134.6, then 124.6 after ten pixels: row 125 turns from page to stage.
  assert.deepEqual(pixel(zoomed, 226, 125), red);
  assert.deepEqual(pixel(smooth, 226, 125), stage);
  assert.deepEqual(pixel(zoomed, 226, 100), red);
  assert.deepEqual(pixel(smooth, 226, 100), red);
  // A notch moves the column to its end, where the second page fills row 100 and the thumbnail of page 2 is selected.
  assert.deepEqual(pixel(notch, 226, 100), blue);
  assert.deepEqual(pixel(notch, 12, 168), [248, 140, 129, 255]);
  assert.deepEqual(pixel(back, 226, 100), red);
});

test('zooms with Ctrl+plus, Ctrl+minus, Ctrl+0 and Ctrl+wheel', () => {
  const key = (name, extra = {}) => ({kind: 'key', key: name, ctrl: true, shift: false, alt: false, meta: false, ...extra});
  const result = start([
    key('='),
    key('+', {shift: true}),
    key('-'),
    key('-'),
    key('-'),
    key('0'),
    key('c'),
    {kind: 'wheel', x: 0, y: -72, ctrl: true},
    {kind: 'wheel', x: 0, y: 18, ctrl: true},
    {kind: 'wheel', x: 0, y: 18, ctrl: true},
    {kind: 'wheel', x: 0, y: 36},
  ]);
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr.toString());
  const [, ...after] = frames(result.stdout);
  // At 100% the page starts right of x=105: x=100 is stage, x=110 is page. 115% covers both, 85% neither.
  // Zooming keeps the middle of the view in place, so row 130 is on a page (not the 0x22 stage) throughout.
  const covered = frame => [100, 110].map(x => pixel(frame, x, 130)[0] !== 0x22);
  assert.deepEqual(covered(after[0]), [true, true]); // Ctrl+= : 115%
  assert.deepEqual(covered(after[1]), [true, true]); // Ctrl++ : 130%
  assert.deepEqual(covered(after[2]), [true, true]); // Ctrl+- : 115%
  assert.deepEqual(covered(after[3]), [false, true]); // Ctrl+- : 100%
  assert.deepEqual(covered(after[4]), [false, false]); // Ctrl+- : 85%
  assert.deepEqual(covered(after[5]), [false, true]); // Ctrl+0 : 100%
  assert.equal(after[6].data.length, 0); // Ctrl+C belongs to Loog
  assert.deepEqual(covered(after[7]), [false, false]); // Ctrl+wheel, two notches out: 70%
  assert.equal(after[8].data.length, 0); // half a notch
  assert.deepEqual(covered(after[9]), [false, false]); // the second half notch: 85%
  assert.equal(after[10].data.length, 0); // at 85% both pages fit, so a plain wheel has nothing to scroll
});

// A 520 x 420 view shows the dock. Its panel starts at x=468, so x=470 is panel only.
// There the column is 366 px wide from x=142, with pages 183 px high at y=12 and y=207.
test('the dock appears at the right edge, hides on tick and presses its buttons', () => {
  const press = (x, y) => ({kind: 'pointer', phase: 'down', button: 'primary', x, y});
  const move = (x, y) => ({kind: 'pointer', phase: 'move', x, y});
  const result = start([
    {kind: 'tick'},
    press(487, 225), // an invisible dock does not take presses: it only appears
    move(487, 225), // hovering a visible button
    press(487, 225), // zoom in
    press(487, 332), // rotate
    press(487, 75), // pages sidebar
    move(200, 100), // away from the edge: still shown, the delay is running
    {kind: 'tick'},
  ], samplePdf(), {size: tall});
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr.toString());
  const [first, hidden, revealed, hovered, zoomed, rotated, narrow, away, gone] = frames(result.stdout);
  // The panel is there when a frame differs from the same view without it.
  const sample = frame => JSON.stringify(pixel(frame, 470, 100));
  const pageAt135 = frame => pixel(frame, 135, 210)[0] !== 0x22; // 0x22 is the stage: page 1 starts at x=142 at 100%
  assert.notEqual(sample(first), sample(hidden)); // shown once when the file opens
  assert.ok(first.wake > 0 && first.wake <= 1800);
  assert.equal(hidden.wake, undefined);
  // A hidden dock leaves a mark at the right edge (the scrollbar colour); the dock itself covers it.
  const mark = [0x54, 0x49, 0x45, 255];
  assert.deepEqual(pixel(hidden, 514, 210), mark);
  assert.deepEqual(pixel(hidden, 514, 150), [0x22, 0x1b, 0x18, 255]);
  assert.notDeepEqual(pixel(revealed, 514, 210), mark);
  assert.notEqual(sample(revealed), sample(hidden));
  assert.equal(pageAt135(revealed), false); // still 100%: the press only revealed it
  assert.ok(revealed.wake >= 2000);
  assert.equal(hovered.data.length, 0); // the press already hovered it: nothing new to draw
  assert.equal(pageAt135(zoomed), true); // 115% reaches the left of the stage
  // At 115% the second page ends at y=417 and the column below is stage; turned, its pages are far taller.
  assert.equal(pixel(zoomed, 300, 419)[0], 0x22);
  assert.equal(pixel(rotated, 300, 419)[0], 255);
  assert.equal(pixel(zoomed, 5, 5)[0], 27); // the thumbnail rail is there
  assert.notEqual(pixel(narrow, 5, 5)[0], 27); // and gone once the sidebar is hidden
  assert.notEqual(sample(away), sample(gone)); // leaving the edge does not hide it at once
  assert.ok(away.wake > 0 && away.wake <= 1200);
});

test('a host that announces no ticks never receives a wake request', () => {
  const result = start([], samplePdf(), {size: tall, ticks: false});
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr.toString());
  const [first] = frames(result.stdout);
  assert.equal(first.wake, undefined);
});

test('reports an invalid PDF without publishing a frame', () => {
  const result = start([], Buffer.from('broken'));
  assert.ifError(result.error);
  assert.equal(result.status, 1);
  assert.equal(result.stdout.length, 0);
  assert.match(result.stderr.toString(), /readable PDF/);
});

// A 360 x 200 view: the rail is 93 px wide and holds 2 x 118 + 20 = 256 px of thumbnails, so it scrolls by 56 px
// and its thumb is 156 px long. The thumb is an overlay along the rail's right edge, at x=82 to 90.
test('the thumbnail rail has an overlay scrollbar that is lighter while held and moves with the pointer', () => {
  const small = {width: 360, height: 200};
  const pointer = (phase, x, y) => ({kind: 'pointer', phase, button: 'primary', x, y});
  const result = start([
    pointer('down', 86, 78), // on the thumb
    pointer('move', 250, 98), // twenty pixels down, past the rail's edge
    pointer('up', 250, 98),
  ], samplePdf(), {size: small});
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr.toString());
  const [first, held, dragged, released] = frames(result.stdout);
  const level = (frame, x, y) => pixel(frame, x, y)[0];
  const surface = level(first, 86, 190); // the rail below the thumb
  assert.ok(level(first, 86, 78) > surface + 20, 'an idle thumb is drawn, eight pixels wide');
  assert.ok(level(first, 82, 78) > surface + 20 && level(first, 89, 78) > surface + 20 && level(first, 91, 78) <= surface + 2);
  assert.ok(level(held, 86, 78) > level(first, 86, 78) + 20, 'and lighter while it is held');
  // The thumb followed the pointer by twenty pixels: it no longer covers the top and now covers y=170.
  assert.ok(level(dragged, 86, 5) <= surface + 2);
  assert.ok(level(dragged, 86, 170) > surface + 20);
  assert.equal(level(dragged, 86, 170), level(held, 86, 78), 'still the held look');
  assert.equal(level(released, 86, 170), level(first, 86, 78), 'and the idle look again once released');
});

// ---- links to a place ----

const keyEvent = key => ({kind: 'key', key, ctrl: false, shift: false, alt: false, meta: false});
// Tall pages: with pages that both fit in the view nothing scrolls and the first page is always the one at the top.
const linked = (events, open = {}, input = samplePdf(0, 144)) => runWorker(extension, {
  bytes: input, open: {ticks: true, deeplinks: true, viewport: tall, ...open}, events, timeout: 20_000,
  maxBuffer: 32 * 1024 * 1024,
});

test('a link names a page: the view opens there and reports it as its place', () => {
  const result = linked([], {target: 'page=2'});
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr.toString());
  const [first] = frames(result.stdout);
  assert.equal(first.location, 'page=2');
});

test('a link to a file that is already shown moves it, and a place reported once is not repeated', () => {
  const result = linked([{kind: 'navigate', target: 'page=2'}, keyEvent('x'), {kind: 'navigate', target: 'page=1'}]);
  assert.equal(result.status, 0, result.stderr.toString());
  const [first, toSecond, unchanged, toFirst] = frames(result.stdout);
  assert.equal(first.location, 'page=1');
  assert.equal(toSecond.location, 'page=2');
  assert.equal(unchanged.location, undefined);
  assert.equal(toFirst.location, 'page=1');
});

test('a page the file does not have is said and the view stays where it was', () => {
  const result = linked([{kind: 'navigate', target: 'page=9'}, {kind: 'navigate', target: 'row=3'}]);
  assert.equal(result.status, 0, result.stderr.toString());
  const [first, tooFar, unknown] = frames(result.stdout);
  assert.equal(first.location, 'page=1');
  const notice = frame => frame.status?.items.find(item => item.id === 'notice')?.text;
  assert.match(notice(tooFar), /2 pages.*page 9/);
  assert.equal(tooFar.location, undefined);
  assert.match(notice(unknown), /does not name a page/);
});

test('a host that did not announce links is never sent a place and ignores the target', () => {
  const result = linked([{kind: 'navigate', target: 'page=2'}, keyEvent('l')], {deeplinks: undefined, target: 'page=2'});
  assert.equal(result.status, 0, result.stderr.toString());
  for (const frame of frames(result.stdout)) {
    assert.equal(frame.location, undefined);
    assert.equal(frame.copy_link, undefined);
  }
});

test('the L key asks Loog to copy a link when the host supports it', () => {
  const result = linked([keyEvent('l')]);
  assert.equal(result.status, 0, result.stderr.toString());
  const [first, copied] = frames(result.stdout);
  assert.equal(first.copy_link, undefined);
  assert.equal(copied.copy_link, true);
  const without = linked([keyEvent('l')], {deeplinks: undefined});
  assert.equal(without.status, 0, without.stderr.toString());
  const withoutFrames = frames(without.stdout);
  assert.ok(withoutFrames.every(frame => frame.copy_link === undefined));
  assert.ok(first.data.equals(withoutFrames[0].data), 'link support leaves the visible dock unchanged');
});
