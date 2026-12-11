import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {after, test} from 'node:test';
import {pathToFileURL} from 'node:url';
import * as tar from 'tar';
import {artifactName, hostPlatform} from '../../scripts/lib/platform.mjs';
import {frames, memorySource, previewTheme, runWorker} from '../../scripts/lib/preview/test-wire.mjs';
import {docx, p, pixel, zip} from './docx-fixture.mjs';

const manifest = JSON.parse(fs.readFileSync(new URL('./manifest.json', import.meta.url), 'utf8'));
// The tests load the package's native canvas module in this process, and Windows keeps such a file locked
// until the process ends, so the directory is cleared when the next run starts and not when this one ends.
const temporary = path.join(import.meta.dirname, '.work', 'test');
fs.rmSync(temporary, {recursive: true, force: true});
fs.mkdirSync(temporary, {recursive: true});
after(() => { try { fs.rmSync(temporary, {recursive: true, force: true}); } catch { /* removed by the next run */ } });
const file = path.join(import.meta.dirname, 'dist', artifactName(manifest.id, manifest.version, hostPlatform()));
await tar.x({file, cwd: temporary});
const extension = path.join(temporary, manifest.id);
const load = name => import(pathToFileURL(path.join(extension, name)).href);
const {openDocx} = await load('docx.mjs');
const openBuffer = bytes => openDocx(memorySource(bytes));
const {parseXml} = await load('xml.mjs');
const {layoutDocument} = await load('layout.mjs');
const {DocxView, TextEnv} = await load('view.mjs');
const {Dock} = await load('dock.mjs');
const {normalizeTheme} = await load('chrome.mjs');

const key = (name, extra = {}) => ({kind: 'key', key: name, ctrl: false, shift: false, alt: false, meta: false, ...extra});
const size = {width: 900, height: 600};
const numbered = (id, level = 0) => `<w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="${id}"/></w:numPr>`;

/** A document with `sections` headings, each over a few long paragraphs, so that it spans several pages. */
function longDocument(sections = 8) {
  const filler = 'The Supplier shall provide the Services with reasonable skill and care. '.repeat(14);
  let body = '';
  for (let i = 1; i <= sections; i++) {
    body += p(`Section ${i}`, {style: 'Heading1'}) + p(`Scope ${i}`, {style: 'Heading2'}) + p(filler) + p(filler) + p(filler);
  }
  return docx(body);
}

// ---- XML ----

test('the XML reader refuses a document type and expands only the predefined entities', () => {
  assert.throws(() => parseXml('<!DOCTYPE x [<!ENTITY a "b">]><x/>'), /document type/);
  const root = parseXml('<?xml version="1.0"?><a xmlns:q="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><q:t x="1 &amp; 2">&lt;b&gt; &#65;&#x42; &unknown;</q:t></a>');
  assert.equal(root.kids[0].name, 'w:t', 'a prefix is rewritten to the one Word uses');
  assert.equal(root.kids[0].attrs.x, '1 & 2');
  assert.equal(root.kids[0].text, '<b> AB &unknown;');
  assert.throws(() => parseXml('<a><b></a>'), /Malformed|closed/);
  assert.throws(() => parseXml('<a>'.repeat(200)), /nested too deeply/);
});

// ---- the document model ----

test('reads headings, lists, tracked changes, tables and fields into the model', async () => {
  const body = p('Parties', {style: 'Heading1'}) + p('Scope', {style: 'Heading2'}) +
    p('One', {props: numbered(1)}) + p('Two', {props: numbered(1)}) + p('Sub', {props: numbered(1, 1)}) + p('Dot', {props: numbered(2)}) +
    '<w:p><w:r><w:t xml:space="preserve">kept </w:t></w:r><w:ins w:id="1"><w:r><w:t xml:space="preserve">inserted </w:t></w:r></w:ins><w:del w:id="2"><w:r><w:delText>deleted</w:delText></w:r></w:del></w:p>' +
    '<w:tbl><w:tblPr><w:tblBorders><w:top w:val="single" w:sz="8" w:color="FF0000"/></w:tblBorders></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>' +
    '<w:tr><w:tc><w:p><w:r><w:t>A1</w:t></w:r></w:p></w:tc><w:tc><w:tcPr><w:shd w:fill="DDEEFF"/><w:gridSpan w:val="1"/></w:tcPr><w:p><w:r><w:t>B1</w:t></w:r></w:p></w:tc></w:tr></w:tbl>';
  const footer = '<w:p><w:r><w:t xml:space="preserve">Page </w:t></w:r><w:fldSimple w:instr=" PAGE "><w:r><w:t>1</w:t></w:r></w:fldSimple></w:p>';
  const model = await openBuffer(docx(body, {footer}));
  const [section] = model.sections;
  assert.deepEqual([section.props.width, section.props.height, section.props.left, section.props.header], [612, 792, 72, 36]);
  const [h1, h2, one, two, sub, dot, changes, table] = section.blocks;
  assert.deepEqual([h1.outline, h2.outline, one.outline], [0, 1, undefined]);
  assert.deepEqual([one.label.text, two.label.text, sub.label.text, dot.label.text], ['1.', '2.', 'a)', '•']);
  assert.deepEqual(one.pp.ind, {left: 36, hanging: 18});
  assert.equal(changes.runs.map(run => run.text).join(''), 'kept inserted ', 'the final text: the insertion is in and the deletion is out');
  assert.deepEqual(table.grid, [150, 150]);
  assert.deepEqual(table.rows[0].cells.map(cell => [cell.shade, cell.blocks[0].runs[0].text]), [[undefined, 'A1'], ['#ddeeff', 'B1']]);
  assert.deepEqual(table.borders.top, {width: 1, color: '#ff0000'});
  assert.deepEqual([...model.footers.values()][0][0].runs.map(run => run.k + (run.type ?? '')), ['text', 'fieldpage']);
});

test('reports files it cannot open in plain words', async () => {
  await assert.rejects(openBuffer(Buffer.from('not a zip file at all')), /unencrypted \.docx/);
  await assert.rejects(openBuffer(Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(64)])), /Password-protected/);
  await assert.rejects(openBuffer(zip({'hello.txt': 'hi'})), /not a \.docx/);
  await assert.rejects(openBuffer(zip({'[Content_Types].xml': '<Types><Override ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>'})), /not a \.docx/);
});

// ---- layout ----

test('lays text out in pages with the page number in the footer', async () => {
  const long = await openBuffer(longDocument());
  const result = layoutDocument(long, new TextEnv());
  assert.ok(result.pages.length >= 3, `${result.pages.length} pages`);
  assert.equal(result.headings.length, 16);
  assert.deepEqual(result.headings.slice(0, 2).map(h => [h.level, h.text, h.page]), [[1, 'Section 1', 0], [2, 'Scope 1', 0]]);
  // Every body line is inside the page's margins.
  for (const page of result.pages) {
    for (const item of page.items) if (item.k === 't') assert.ok(item.y <= page.height - 36 + 1 && item.x >= 72 - 1, `${item.text} at ${item.x},${item.y}`);
  }
  const numbered = await openBuffer(docx(p('Body'), {footer: '<w:p><w:fldSimple w:instr=" PAGE "><w:r><w:t>1</w:t></w:r></w:fldSimple><w:r><w:t xml:space="preserve"> of </w:t></w:r><w:fldSimple w:instr=" NUMPAGES "><w:r><w:t>1</w:t></w:r></w:fldSimple></w:p>'}));
  const single = layoutDocument(numbered, new TextEnv());
  assert.equal(single.pages[0].items.filter(item => item.k === 't' && item.para === -1).map(item => item.text).join(''), '1 of 1');
});

test('a heading is not left alone at the foot of a page, and a page break starts a new page', async () => {
  const env = {measure: (rp, size, text) => text.length * size * .5, metrics: (rp, size) => ({ascent: size * .9, descent: size * .25})};
  let body = '';
  for (let i = 0; i < 52; i++) body += p(`Line ${i}`);
  body += p('Alone at the foot?', {style: 'Heading1'}) + p('Its text follows.');
  body += '<w:p><w:r><w:t>before</w:t><w:br w:type="page"/><w:t>after</w:t></w:r></w:p>' + p('next');
  const result = layoutDocument(await openBuffer(docx(body)), env);
  const onPage = page => result.pages[page].items.filter(item => item.k === 't').map(item => item.text);
  const heading = result.pages.findIndex(page => page.items.some(item => item.text === 'Alone at the foot?'));
  assert.ok(onPage(heading).some(text => text.startsWith('Its text')), 'a heading comes with the start of what it introduces');
  const after = result.pages.findIndex(page => page.items.some(item => item.text === 'after'));
  const before = result.pages.findIndex(page => page.items.some(item => item.text === 'before'));
  assert.equal(after, before + 1);
  assert.deepEqual(onPage(after).filter(text => ['after', 'next'].includes(text)), ['after', 'next']);
});

test('a table is placed row by row and a heading row is repeated on the next page', async () => {
  const env = {measure: (rp, size, text) => text.length * size * .5, metrics: (rp, size) => ({ascent: size * .9, descent: size * .25})};
  const row = (text, header = false) => `<w:tr>${header ? '<w:trPr><w:tblHeader/></w:trPr>' : ''}<w:tc><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc></w:tr>`;
  const table = `<w:tbl><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>${row('HEAD', true)}${Array.from({length: 90}, (_, i) => row(`row ${i}`)).join('')}</w:tbl>`;
  const result = layoutDocument(await openBuffer(docx(table)), env);
  assert.ok(result.pages.length >= 2);
  assert.ok(result.pages[1].items.some(item => item.text === 'HEAD'), 'the heading row is repeated');
  assert.equal(result.pages[0].items.filter(item => item.text === 'HEAD').length, 1);
});

// ---- the view ----

test('opens on the outline, switches with the list button and its key, and fills in the pages by their headings', async () => {
  const view = new DocxView(await openBuffer(longDocument()), size);
  assert.equal(view.hasOutline, true);
  assert.deepEqual([view.sidebar, view.mode, view.page], [true, 'outline', 1]);
  assert.equal(view.outlineRows.length, 16);
  assert.equal(view.handle(key('o')), true);
  assert.deepEqual([view.sidebar, view.mode], [true, 'pages']);
  assert.equal(view.handle(key('o')), true);
  assert.equal(view.mode, 'outline');
  assert.equal(view.handle(key('s')), true);
  assert.equal(view.sidebar, false);
  // The list button opens a closed sidebar on the outline.
  view.mode = 'pages';
  assert.equal(view.act('view'), true);
  assert.deepEqual([view.sidebar, view.mode], [true, 'outline']);
});

test('a click on a heading scrolls to it, the current heading follows the scroll, and a folded heading hides its subheadings', async () => {
  const view = new DocxView(await openBuffer(longDocument()), size);
  // Row 5 of the outline is "Section 3" (rows: Section 1, Scope 1, Section 2, Scope 2, Section 3).
  const row = 4;
  const y = 10 + row * 26 + 13;
  assert.equal(view.handle({kind: 'pointer', phase: 'down', button: 'primary', x: 100, y}), true);
  assert.ok(view.scrollY > 0);
  assert.equal(view.headings[view.currentHeading].text, 'Section 3');
  view.handle({kind: 'pointer', phase: 'up', button: 'primary', x: 100, y});
  // A press on the arrow beside a heading folds it.
  assert.equal(view.handle({kind: 'pointer', phase: 'down', button: 'primary', x: 14, y: 10 + 13}), true);
  assert.equal(view.outlineRows.length, 15);
  assert.equal(view.outlineRows[1].heading.text, 'Section 2');
  view.handle({kind: 'pointer', phase: 'up', button: 'primary', x: 14, y: 23});
  assert.equal(view.handle({kind: 'pointer', phase: 'down', button: 'primary', x: 14, y: 23}), true);
  assert.equal(view.outlineRows.length, 16);
});

test('a document without headings opens on the pages and the list button does nothing', async () => {
  const view = new DocxView(await openBuffer(docx(p('Just text') + p('More text'))), size);
  assert.deepEqual([view.hasOutline, view.mode], [false, 'pages']);
  assert.equal(view.handle(key('o')), false);
  assert.equal(view.act('view'), false);
  assert.equal(view.mode, 'pages');
  const dock = new Dock().layout(size, view.dockState());
  assert.equal(dock.items.find(item => item.id === 'view').disabled, true);
});

test('Find counts matches, moves through them with Enter, and Escape clears them', async () => {
  const view = new DocxView(await openBuffer(longDocument(3)), size);
  assert.equal(view.handle(key('f', {ctrl: true})), true);
  assert.equal(view.field.open, true);
  for (const character of 'SCOPE') view.handle(key(character));
  assert.equal(view.matches.length, 3, 'case does not matter: one heading in each of the three sections');
  assert.equal(view.findCount, '1 / 3');
  view.handle(key('Enter'));
  assert.equal(view.findCount, '2 / 3');
  view.handle(key('Enter', {shift: true}));
  view.handle(key('ArrowUp'));
  assert.equal(view.findCount, '3 / 3', 'before the first match comes the last');
  // A match on another page scrolls it into view; typing over a selection replaces the query.
  view.handle(key('a', {ctrl: true}));
  for (const character of 'section 3') view.handle(key(character));
  assert.equal(view.matches.length, 1);
  assert.ok(view.scrollY > 0, 'scrolled to the third section');
  assert.equal(view.handle(key('Escape')), true);
  assert.equal(view.field.open, false);
  assert.equal(view.matches.length, 0);
});

test('the sidebar scrollbar is a rounded overlay that is dragged by its thumb and looks different while it is held', async () => {
  const small = {width: 900, height: 300};
  const view = new DocxView(await openBuffer(longDocument(8)), small);
  const bar = view.railBar;
  assert.ok(bar.range > 0, 'the outline is taller than the view');
  assert.ok(bar.thumb >= 28 && bar.thumb < small.height, 'a thumb a person can grab');
  const x = view.railWidth - 6;
  assert.equal(view.onRailBar(x), true);
  assert.equal(view.onRailBar(view.railWidth + 20), false, 'the strip is along the sidebar\'s own edge');
  assert.equal(view.onRailBar(20), false);
  const y = bar.start + bar.offset + bar.thumb / 2;
  const red = (data, at) => data[(Math.round(at.y) * small.width + at.x) * 4];
  const idle = await view.paint();
  // A press on the thumb holds it; a press does not move the thumb or open the heading under it.
  pointer(view, 'down', {x, y});
  assert.equal(view.drag.type, 'bar');
  assert.equal(view.scrollY, 0);
  const held = await view.paint();
  assert.ok(red(held, {x, y}) > red(idle, {x, y}) + 10, 'the thumb is lighter while it is held');
  // Dragging moves the content by the distance of the thumb's travel, also past the sidebar's edge.
  pointer(view, 'move', {x: x + 300, y: y + 20});
  assert.ok(Math.abs(view.outlineOffset - 20 / bar.travel * bar.range) < 1);
  assert.equal(pointer(view, 'up', {x: x + 300, y: y + 20}), true, 'releasing the bar redraws it in its idle look');
  assert.equal(view.drag, null);
  const released = await view.paint();
  const after = view.railBar;
  const at = {x, y: after.start + after.offset + after.thumb / 2};
  assert.ok(red(released, at) < red(held, at) - 10, 'and back to the idle look once it is released');
  // A press on the track puts the middle of the thumb there.
  pointer(view, 'down', {x, y: small.height - 4});
  assert.equal(view.outlineOffset, bar.range);
  pointer(view, 'up', {x, y: small.height - 4});
  // The pages have the same bar.
  view.act('view');
  assert.equal(view.mode, 'pages');
  const pages = view.railBar;
  assert.ok(pages.range > 0);
  const px = view.railWidth - 6; // the pages are narrower than the outline
  const py = pages.start + pages.offset + pages.thumb / 2;
  pointer(view, 'down', {x: px, y: py});
  pointer(view, 'move', {x: px, y: py + 40});
  assert.ok(view.railOffset > 0);
  pointer(view, 'up', {x: px, y: py + 40});
  // A short list has no bar, and its edge is a plain press on a row.
  const short = new DocxView(await openBuffer(docx(p('One') + p('Two'))), small);
  assert.equal(short.railBar.range, 0);
  assert.equal(short.onRailBar(short.railWidth - 6), false);
});

test('the Find box looks the same whether the dock is showing or not', async () => {
  const view = new DocxView(await openBuffer(longDocument(2)), size);
  view.handle(key('f', {ctrl: true}));
  assert.equal(view.dock.visible, true, 'the dock shows once when the file opens');
  const shown = await view.paint();
  view.dock.hide();
  const hidden = await view.paint();
  const box = view.field.bounds(size);
  // The rows of the box, from its left edge to just before the dock's column: the two pictures must agree.
  for (let y = box.top; y < box.top + box.height; y++) {
    const from = (y * size.width + box.left) * 4;
    const to = (y * size.width + box.right) * 4;
    assert.ok(Buffer.compare(Buffer.from(shown.subarray(from, to)), Buffer.from(hidden.subarray(from, to))) === 0, `row ${y} differs`);
  }
});

test('a theme change repaints Find and the sidebar without discarding the search or page bitmap', async () => {
  const light = normalizeTheme(previewTheme({background: '#ece5df', panel: '#e0d5cb', surface: '#f4f1ed'}));
  const dark = normalizeTheme(previewTheme({background: '#212328', panel: '#303238', surface: '#3e3a3c'}));
  const view = new DocxView(await openBuffer(docx(p('Example text'))), size, light);
  view.handle(key('f', {ctrl: true}));
  view.textInput().onEdit({event: 'commit', text: 'Example'});
  const before = await view.paint();
  const [page] = view.bitmaps.values();
  const {left, top} = view.field.bounds(size);
  const startX = Math.round(view.areaLeft + (view.areaWidth - view.geometry.widths[0]) / 2 + view.x);
  const startY = Math.round(view.geometry.tops[0] - view.scrollY);
  const at = (pixels, x, y) => [...pixels.subarray((y * size.width + x) * 4, (y * size.width + x) * 4 + 4)];

  view.colors = dark;
  view.themeChanged();
  const after = await view.paint();
  assert.deepEqual(at(before, view.areaLeft + 2, 4), [0xec, 0xe5, 0xdf, 255]);
  assert.deepEqual(at(after, view.areaLeft + 2, 4), [0x21, 0x23, 0x28, 255]);
  assert.deepEqual(at(before, 5, 5), [0xe0, 0xd5, 0xcb, 255]);
  assert.deepEqual(at(after, 5, 5), [0x30, 0x32, 0x38, 255]);
  assert.deepEqual(at(before, left + 2, top + 2), [0xf4, 0xf1, 0xed, 255]);
  assert.deepEqual(at(after, left + 2, top + 2), [0x3e, 0x3a, 0x3c, 255]);
  assert.deepEqual(at(before, startX + 8, startY + 8), [255, 255, 255, 255]);
  assert.deepEqual(at(after, startX + 8, startY + 8), [255, 255, 255, 255]);
  assert.ok(page);
  assert.equal(view.bitmaps.values().next().value, page);
  assert.equal(view.field.query, 'Example');
  assert.equal(view.findCount, '1 / 1');
  assert.equal(view.textInput().id, 'find');
});

test('the Find box takes text from an input method and the clipboard, and copies its selection', async () => {
  const view = new DocxView(await openBuffer(docx(p('中文预览 and 你好') + p('hello'))), size);
  view.host = {ticks: true, copy: true, paste: true};
  view.handle(key('f', {ctrl: true}));
  const input = view.textInput();
  assert.equal(input.id, 'find');
  assert.equal(input.onEdit({event: 'preedit', text: 'ni', cursor: [2, 2]}), true);
  assert.equal(view.matches.length, 0, 'nothing is searched while the text is being composed');
  assert.equal(input.onEdit({event: 'commit', text: '你好'}), true);
  assert.equal(view.matches.length, 1);
  assert.equal(view.findCount, '1 / 1');
  view.handle(key('c', {ctrl: true}));
  assert.equal(view.takeCopy() ?? null, null, 'nothing is selected after typing');
  view.handle(key('a', {ctrl: true}));
  view.handle(key('c', {ctrl: true}));
  assert.equal(view.takeCopy(), '你好');
  view.handle(key('v', {ctrl: true}));
  assert.equal(view.takePaste(), 128);
  assert.equal(view.handle({kind: 'paste', text: 'hello'}), true);
  assert.equal(view.field.query, 'hello');
});

test('zooms in steps, fits the width, and keeps the page when resized', async () => {
  const view = new DocxView(await openBuffer(longDocument()), size);
  assert.equal(view.zoom, 100);
  assert.equal(view.handle(key('+')), true);
  assert.equal(view.zoom, 115);
  assert.equal(view.handle(key('0', {ctrl: true})), true);
  assert.equal(view.zoom, 100);
  view.handle(key('f'));
  assert.equal(view.fit, 'width');
  assert.equal(view.scrollY, 0, 'the start of the page stays in view when the page is made wider');
  assert.ok(view.zoom > 100);
  view.handle(key('f'));
  assert.equal(view.fit, 'page');
  assert.equal(view.scrollY, 0);
  view.handle(key('f'));
  view.handle(key('PageDown'));
  assert.equal(view.page, 2);
  view.resize({width: 500, height: 400});
  assert.equal(view.page, 2);
  assert.equal(view.overlay, true, 'a narrow window gets the sidebar over the pages');
  assert.equal(view.areaLeft, 0);
});

test('the dock buttons answer to pointer presses and the sidebar icon closes the sidebar', async () => {
  const view = new DocxView(await openBuffer(longDocument()), {width: 700, height: 460});
  const box = new Dock().layout(view.size, view.dockState());
  const press = id => {
    const item = box.items.find(entry => entry.id === id);
    const at = {x: item.x + item.w / 2, y: item.y + item.h / 2};
    view.handle({kind: 'pointer', phase: 'move', ...at});
    return view.handle({kind: 'pointer', phase: 'down', button: 'primary', ...at});
  };
  assert.equal(press('view'), true);
  assert.equal(view.mode, 'pages');
  assert.equal(press('sidebar'), true);
  assert.equal(view.sidebar, false);
  assert.equal(press('next'), true);
  assert.equal(view.page, 2);
  assert.equal(press('find'), true);
  assert.equal(view.field.open, true);
});

// ---- selecting and copying ----

/** Where a point of a page, in points, is in the view, in pixels. */
function toView(view, page, x, y) {
  const layout = view.geometry;
  const left = view.areaLeft + (view.areaWidth - layout.widths[page]) / 2 + view.x;
  return {x: left + x * layout.scale, y: layout.tops[page] + y * layout.scale - view.scrollY};
}

/** The pixel of the character boundary `offset` in the first piece of text of a paragraph, a little above its baseline. */
function inText(view, paragraph, offset, lift = 2) {
  const item = view.layout.paragraphs[paragraph].items[0];
  const width = view.env.measure(item.rp, item.size, item.text.slice(0, offset));
  return toView(view, item.page, item.x + width, item.y - lift);
}

const pointer = (view, phase, at, extra = {}) => view.handle({kind: 'pointer', phase, button: 'primary', x: at.x, y: at.y, ...extra});

async function selectable(body) {
  const view = new DocxView(await openBuffer(docx(body)), size);
  view.host = {ticks: true, copy: true, paste: true};
  return view;
}

test('dragging over text selects it and Ctrl+C copies exactly that', async () => {
  const view = await selectable(p('Hello brave new world') + p('Second paragraph here'));
  pointer(view, 'down', inText(view, 0, 6));
  pointer(view, 'move', inText(view, 0, 11));
  assert.equal(view.selectedText(), 'brave');
  pointer(view, 'move', inText(view, 1, 6));
  assert.equal(view.selectedText(), 'brave new world\nSecond');
  pointer(view, 'up', inText(view, 1, 6));
  assert.equal(view.handle(key('c', {ctrl: true})), true);
  assert.equal(view.takeCopy(), 'brave new world\nSecond');
  assert.equal(view.takeCopy() ?? null, null, 'the text is taken once');
  // Dragging backwards selects the same way.
  pointer(view, 'down', inText(view, 1, 6));
  pointer(view, 'move', inText(view, 0, 6));
  pointer(view, 'up', inText(view, 0, 6));
  assert.equal(view.selectedText(), 'brave new world\nSecond');
  // Without a host that takes copied text nothing is put aside.
  view.host = {};
  view.handle(key('c', {ctrl: true}));
  assert.equal(view.takeCopy() ?? null, null);
});

test('a double press selects a word, three presses a paragraph, and dragging goes on by those', async () => {
  const view = await selectable(p('Hello brave new world') + p('Second paragraph here'));
  const press = at => { pointer(view, 'down', at); pointer(view, 'up', at); };
  const inside = inText(view, 0, 8);
  press(inside);
  assert.equal(view.selectedText(), '', 'one press only places the start');
  pointer(view, 'down', inside);
  assert.equal(view.selectedText(), 'brave', 'the second press selects the word');
  pointer(view, 'move', inText(view, 0, 17));
  assert.equal(view.selectedText(), 'brave new world', 'dragging goes on by words');
  pointer(view, 'up', inside);
  press(inside);
  pointer(view, 'down', inside);
  assert.equal(view.selectedText(), 'Hello brave new world', 'a third press selects the paragraph');
  pointer(view, 'up', inside);
  assert.equal(view.handle(key('c', {ctrl: true})), true);
  assert.equal(view.takeCopy(), 'Hello brave new world');
});

test('a press away from text clears the selection and the pages follow the pointer; Escape clears it too', async () => {
  const view = await selectable(p('Some text to select'));
  pointer(view, 'down', inText(view, 0, 0));
  pointer(view, 'move', inText(view, 0, 8));
  pointer(view, 'up', inText(view, 0, 8));
  assert.equal(view.selectedText(), 'Some tex');
  const margin = toView(view, 0, 10, 10);
  assert.equal(pointer(view, 'down', margin), true, 'the selection is cleared');
  assert.equal(view.selection, null);
  assert.equal(pointer(view, 'up', margin), false);
  pointer(view, 'down', inText(view, 0, 0));
  pointer(view, 'move', inText(view, 0, 4));
  pointer(view, 'up', inText(view, 0, 4));
  assert.equal(view.handle(key('Escape')), true);
  assert.equal(view.selection, null);
  // Shift with a press extends the selection from where it began.
  pointer(view, 'down', inText(view, 0, 0));
  pointer(view, 'up', inText(view, 0, 0));
  pointer(view, 'down', inText(view, 0, 9), {shift: true});
  pointer(view, 'up', inText(view, 0, 9));
  assert.equal(view.selectedText(), 'Some text');
});

test('Select All copies the whole text with a tab between the cells of a row and a line break for a manual break', async () => {
  const cell = text => `<w:tc><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
  const body = p('Before') + `<w:tbl><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid><w:tr>${cell('A')}${cell('B')}</w:tr><w:tr>${cell('C')}${cell('D')}</w:tr></w:tbl>` +
    '<w:p><w:r><w:t>one</w:t><w:br/><w:t>two</w:t></w:r></w:p>' + p('After', {props: '<w:tabs><w:tab w:val="left" w:pos="2000"/></w:tabs>'});
  const view = await selectable(body);
  assert.equal(view.handle(key('a', {ctrl: true})), true);
  assert.equal(view.selectedText(), 'Before\nA\tB\nC\tD\none\ntwo\nAfter');
  assert.equal(view.handle(key('c', {ctrl: true})), true);
  assert.equal(view.takeCopy(), 'Before\nA\tB\nC\tD\none\ntwo\nAfter');
  // The selection is drawn: a tinted band lies over the first line of text.
  const data = await view.paint();
  const at = inText(view, 0, 2);
  const offset = (Math.round(at.y) * size.width + Math.round(at.x)) * 4;
  const [r, g, b] = data.subarray(offset, offset + 3);
  assert.ok(!(r > 240 && g > 240 && b > 240), 'the page is not plain white where the selection is');
});

test('selecting across pages keeps the order, and the view scrolls while the pointer is held past its edge', async () => {
  const view = new DocxView(await openBuffer(longDocument(4)), size);
  view.host = {ticks: true, copy: true};
  assert.ok(view.pages.length >= 3);
  const first = view.layout.paragraphs.findIndex(paragraph => paragraph.text.startsWith('The Supplier'));
  const from = inText(view, first, 4);
  pointer(view, 'down', from);
  assert.equal(view.drag.type, 'select');
  assert.ok(!(view.wake() <= 40), 'no ticks are asked for while the pointer is inside');
  // The pointer goes below the view and stays there: ticks scroll on and the selection grows.
  pointer(view, 'move', {x: from.x, y: size.height + 60});
  assert.ok(view.wake() <= 40, 'ticks are asked for');
  const before = view.scrollY;
  const selected = view.selectedText().length;
  assert.equal(view.tick(), true);
  assert.ok(view.scrollY > before, 'scrolled down');
  assert.ok(view.selectedText().length > selected, 'the selection grew with it');
  for (let i = 0; i < 30; i++) view.tick();
  pointer(view, 'up', {x: from.x, y: size.height + 60});
  assert.ok(!(view.wake() <= 40), 'nothing is asked for once the pointer is released');
  const text = view.selectedText();
  assert.ok(text.startsWith('Supplier shall') && text.includes('\nSection 2\nScope 2\n'), 'it runs on in reading order, through the next headings');
});

// ---- selecting with the keys ----

const shifted = (view, name, extra = {}) => view.handle(key(name, {shift: true, ...extra}));
const place = (view, paragraph, offset) => {
  view.lastClick = null; // not a double-click with the press before
  const at = inText(view, paragraph, offset);
  pointer(view, 'down', at);
  pointer(view, 'up', at);
};

test('Shift with the arrows moves the end of the selection by character, by word and across paragraphs', async () => {
  const view = await selectable(p('Hello brave new world') + p('Second paragraph here'));
  place(view, 0, 6);
  assert.equal(view.selectedText(), '', 'a click places the caret');
  for (let i = 0; i < 3; i++) assert.equal(shifted(view, 'ArrowRight'), true);
  assert.equal(view.selectedText(), 'bra');
  shifted(view, 'ArrowLeft');
  assert.equal(view.selectedText(), 'br');
  shifted(view, 'End');
  assert.equal(view.selectedText(), 'brave new world', 'End goes to the end of the line');
  shifted(view, 'ArrowRight');
  assert.equal(view.selectedText(), 'brave new world\n', 'the next character is the break between the paragraphs');
  shifted(view, 'ArrowRight');
  assert.equal(view.selectedText(), 'brave new world\nS');
  shifted(view, 'ArrowRight', {ctrl: true});
  assert.equal(view.selectedText(), 'brave new world\nSecond', 'with Ctrl by word, to its end');
  shifted(view, 'ArrowLeft', {ctrl: true});
  assert.equal(view.selectedText(), 'brave new world\n', 'and back to the start of the word');
  shifted(view, 'Home');
  assert.equal(view.selectedText(), 'brave new world\n');
  assert.equal(view.handle(key('c', {ctrl: true})), true);
  assert.equal(view.takeCopy(), 'brave new world\n');
  // A selection can end before where it began: the fixed end stays.
  place(view, 0, 6);
  for (let i = 0; i < 3; i++) shifted(view, 'ArrowLeft');
  assert.equal(view.selectedText(), 'lo ');
  shifted(view, 'Home');
  assert.equal(view.selectedText(), 'Hello ');
});

test('Shift with Up and Down moves by line, keeping the column, and stays inside a table column', async () => {
  const filler = 'The Supplier shall provide the Services with reasonable skill and care and in accordance with the service levels. '.repeat(4);
  const view = await selectable(p(filler));
  const lineEnd = view.lineEdge({para: 0, off: 0}, true).off;
  assert.ok(lineEnd > 20 && lineEnd < filler.length / 2, 'the paragraph runs over several lines');
  place(view, 0, 10);
  const column = view.caretBox({para: 0, off: 10}).x;
  shifted(view, 'ArrowDown');
  const second = view.selection.head;
  assert.ok(second.off > lineEnd && second.off < 2 * lineEnd + 5, 'one line further');
  assert.ok(Math.abs(view.caretBox(second).x - column) < 6, 'in the same column');
  shifted(view, 'ArrowDown');
  shifted(view, 'ArrowUp');
  assert.ok(Math.abs(view.selection.head.off - second.off) <= 1, 'up undoes down');
  shifted(view, 'ArrowUp');
  shifted(view, 'ArrowUp');
  assert.ok(view.selection.head.off <= 10, 'past the first line it goes to the start of the line');
  assert.equal(view.selection.head.off, 0);

  const cell = text => `<w:tc><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
  const table = await selectable(`<w:tbl><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid><w:tr>${cell('A1')}${cell('B1')}</w:tr><w:tr>${cell('A2')}${cell('B2')}</w:tr></w:tbl>`);
  place(table, 0, 0);
  shifted(table, 'ArrowDown');
  assert.equal(table.selectedText(), 'A1\tB1\n', 'down from the first cell goes to the cell below it, not the next one');
  shifted(table, 'ArrowDown');
  assert.equal(table.selectedText(), 'A1\tB1\nA2', 'past the last line it goes to the end of the line');
});

test('Ctrl+Shift+End and Ctrl+Shift+Home go to the ends of the document and scroll to show them', async () => {
  const view = new DocxView(await openBuffer(longDocument(5)), size);
  view.host = {copy: true};
  const first = view.layout.paragraphs.findIndex(paragraph => paragraph.text.startsWith('The Supplier'));
  place(view, first, 3);
  assert.equal(shifted(view, 'End', {ctrl: true}), true);
  const paragraphs = view.layout.paragraphs;
  assert.deepEqual(view.selection.head, {para: paragraphs.length - 1, off: paragraphs[paragraphs.length - 1].text.length});
  assert.ok(view.scrollY > 0, 'the end of the document is brought into view');
  shifted(view, 'Home', {ctrl: true});
  assert.deepEqual(view.selection.head, {para: 0, off: 0});
  assert.equal(view.scrollY, 0, 'and the start');
  assert.equal(view.selectedText().startsWith('Section 1\nScope 1\nThe Supplier'.slice(0, 9)), true);
});

test('Shift with an arrow starts a selection at the top of the view when nothing is selected', async () => {
  const view = await selectable(p('First words here') + p('More'));
  assert.equal(view.selection, null);
  assert.equal(shifted(view, 'ArrowRight'), true);
  assert.equal(view.selectedText().length, 1);
  view.handle(key('Escape'));
  assert.equal(view.selection, null);
  // Without Shift the arrows still go through the pages.
  assert.equal(view.handle(key('ArrowRight')), false, 'there is no page after the only page');
  const long = await selectable(p('x'.repeat(5)));
  assert.equal(shifted(long, 'PageDown'), false, 'other keys with Shift are not taken');
});

test('draws pages with their text, a picture and a stand-in for what is not drawn', async () => {
  const drawing = (alt, graphic) => `<w:r><w:drawing><wp:inline><wp:extent cx="1270000" cy="635000"/><wp:docPr id="1" name="${alt}" descr="${alt}"/><a:graphic><a:graphicData>${graphic}</a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
  const body = '<w:p>' + drawing('Logo', '<pic:pic><pic:blipFill><a:blip r:embed="rIdI"/></pic:blipFill></pic:pic>') + '</w:p><w:p>' + drawing('Sales chart', '<c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="rId9"/>') + '</w:p>' + p('Text under it');
  const view = new DocxView(await openBuffer(docx(body, {parts: {'word/media/image1.png': pixel}})), size);
  const items = view.pages[0].items;
  assert.deepEqual(items.filter(item => item.k === 'i').map(item => [item.w, item.h]), [[100, 50]]);
  assert.deepEqual(items.filter(item => item.k === 'o').map(item => item.label), ['Sales chart · Chart']);
  const data = await view.paint();
  assert.equal(data.length, size.width * size.height * 4);
  const at = (x, y) => [...data.subarray((y * size.width + x) * 4, (y * size.width + x) * 4 + 3)];
  // The sidebar is the dark surface and the page area holds a white page.
  assert.notDeepEqual(at(40, 300), [255, 255, 255]);
  assert.ok([...Array(size.width).keys()].some(x => at(x, 300).every(value => value > 240)), 'a white page is drawn');
});

// ---- the worker ----

const start = (events, input, {viewport = size} = {}) => {
  return runWorker(extension, {
    bytes: input, open: {ticks: true, copy: true, paste: true, viewport}, events,
    timeout: 30_000, maxBuffer: 64 * 1024 * 1024,
  });
};

test('answers the host: the file type in the status bar, a frame per event, and a text input for Find', () => {
  const result = start([
    key('f', {ctrl: true}),
    key('x'),
    {kind: 'text', id: 'find', event: 'commit', text: 'scope'},
    key('Escape'),
  ], longDocument(3));
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr.toString());
  const [first, opened, typedKey, committed, closed] = frames(result.stdout);
  assert.deepEqual([first.width, first.height], [size.width, size.height]);
  assert.deepEqual(first.status.items.map(item => [item.id, item.kind, item.text]), [['file-type', 'text', 'Word document']]);
  assert.equal(opened.text_input.id, 'find');
  assert.equal(opened.text_input.state, 'active');
  // A header never carries a null: the host refuses it once a text input is active.
  const nulls = (value, path = '') => (value === null ? [path] : value && typeof value === 'object' ? Object.entries(value).flatMap(([name, inner]) => (Buffer.isBuffer(inner) || name === 'data' ? [] : nulls(inner, path + '.' + name))) : []);
  for (const frame of [first, opened, typedKey, committed, closed]) assert.deepEqual(nulls({...frame, data: undefined}), []);
  assert.equal(typedKey.width, size.width);
  assert.equal(committed.width, size.width, 'text from the input method redraws the view');
  assert.equal(closed.text_input.state, 'inactive');
});

test('exits with a message for a file that is not a document', () => {
  const result = start([], Buffer.from('plain text'));
  assert.equal(result.status, 1);
  assert.match(result.stderr.toString(), /unencrypted \.docx/);
});

// ---- links to a place ----

const said = (view, target) => {
  view.notice = null;
  view.goto(new Map(Object.entries(target)));
  return view.notice;
};

test('a link names a heading or a page, and the place the view reports names it again', async () => {
  const view = new DocxView(await openBuffer(longDocument()), size);
  assert.equal(said(view, {heading: 'Section 3'}), null);
  assert.ok(view.scrollY > 0);
  assert.deepEqual(view.location(), [['heading', 'Section 3']]);
  const section = view.scrollY;
  assert.equal(said(view, {page: '1'}), null);
  assert.equal(view.scrollY, 0);
  assert.equal(said(view, {heading: 'Section 3'}), null);
  assert.equal(view.scrollY, section, 'the same link goes to the same place');
  // In the page view the place is a page.
  assert.equal(view.handle(key('o')), true);
  assert.deepEqual(view.location(), [['page', view.page]]);
  assert.equal(said(view, {page: '2'}), null);
  assert.ok(view.scrollY > 0);
});

test('headings that share a name are told apart by their number, and a heading wins over a page', async () => {
  const filler = 'The Supplier shall provide the Services with reasonable skill and care. '.repeat(14);
  const body = [1, 2, 3].map(index => p('Notes', {style: 'Heading1'}) + p(filler + index) + p(filler) + p(filler)).join('');
  const view = new DocxView(await openBuffer(docx(body)), size);
  assert.equal(said(view, {heading: 'Notes', n: '2'}), null);
  assert.deepEqual(view.location(), [['heading', 'Notes'], ['n', 2]]);
  const second = view.scrollY;
  assert.equal(said(view, {heading: 'Notes', n: '3', page: '1'}), null);
  assert.ok(view.scrollY > second, 'the heading, not the page');
  assert.equal(said(view, {heading: 'Missing', page: '1'}), null);
  assert.equal(view.scrollY, 0, 'a heading the document lacks falls back to the page');
});

test('what the document does not have is said, and the view stays where it was', async () => {
  const view = new DocxView(await openBuffer(longDocument()), size);
  assert.match(said(view, {heading: 'Nowhere'}), /no heading "Nowhere"/);
  assert.match(said(view, {heading: 'Section 1', n: '9'}), /no heading/);
  assert.match(said(view, {heading: 'Section 1', n: '0'}), /does not name a heading/);
  assert.match(said(view, {page: '999'}), /has \d+ pages.*page 999/);
  assert.match(said(view, {page: 'x'}), /does not name a place/);
  assert.match(said(view, {row: '3'}), /does not name a place/);
  assert.equal(view.scrollY, 0);
  assert.equal(view.tick(), true, 'the message goes on the next tick');
  assert.deepEqual(view.status().items.map(item => item.id), ['file-type']);
  view.notice = 'x';
  assert.deepEqual(view.status().items.map(item => item.id), ['file-type', 'notice']);
  assert.equal(view.wake() <= 3000, true);
  assert.equal(view.tick(), true);
  assert.equal(view.notice, null);
});

test('the L key asks for a link on supported hosts without a dock button', async () => {
  const view = new DocxView(await openBuffer(longDocument()), size);
  assert.equal(view.handle(key('l')), false);
  assert.equal(view.takeCopyLink(), false);
  assert.equal(new Dock().layout(size, view.dockState()).items.some(item => item.id === 'copy-link'), false);
  view.host = {links: true};
  assert.equal(new Dock().layout(size, view.dockState()).items.some(item => item.id === 'copy-link'), false);
  assert.equal(view.handle(key('l')), true);
  assert.equal(view.takeCopyLink(), true);
  assert.equal(view.takeCopyLink(), false);
  assert.equal(view.act('copy-link'), true);
  assert.equal(view.takeCopyLink(), true);
});

test('the worker opens at the place a link names and reports its place, only to a host that announced links', async () => {
  const run = (events, open) => runWorker(extension, {
    bytes: longDocument(), open: {viewport: size, deeplinks: true, ...open}, events, timeout: 30_000, maxBuffer: 32 * 1024 * 1024,
  });
  const result = run([{kind: 'navigate', target: 'page=1'}, key('l')], {target: 'heading=Section%203'});
  assert.equal(result.status, 0, result.stderr.toString());
  const [first, back, copied] = frames(result.stdout);
  assert.equal(first.location, 'heading=Section%203');
  assert.equal(back.location, 'heading=Section%201');
  assert.equal(back.copy_link, undefined);
  assert.equal(copied.location, undefined, 'copying does not navigate');
  assert.equal(copied.copy_link, true);
  const plain = run([{kind: 'navigate', target: 'page=2'}], {deeplinks: undefined, target: 'heading=Section%203'});
  assert.equal(plain.status, 0, plain.stderr.toString());
  for (const frame of frames(plain.stdout)) assert.equal(frame.location, undefined);
});
