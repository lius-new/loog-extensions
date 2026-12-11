import {dirname, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createCanvas} from '@napi-rs/canvas';
import {getDocument, PDFDataRangeTransport} from 'pdfjs-dist/legacy/build/pdf.mjs';
import {colors, fill, text, type} from './chrome.mjs';
import {Column, MARGIN, PAD, pageAt} from './column.mjs';
import {Dock} from './dock.mjs';
import {positive} from './link.mjs';
import {paintThumb, scrollbar, SIZE as barSize} from './scrollbar.mjs';
import {runPreview} from './worker.mjs';

const assets = dirname(fileURLToPath(import.meta.resolve('pdfjs-dist/package.json'))).split(sep).join('/');
const railPadding = 10;
const thumbHeight = 118;
const thumbnailLimit = 48;
const measureBudget = 1500; // ms spent learning page sizes when the file opens
const bitmapLimit = 6_000_000; // a page larger than this many pixels is drawn straight into the frame
const bitmapBudget = 24_000_000; // pixels of rendered pages kept for scrolling back and forth
const notch = 36; // what the host reports for one wheel notch
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

/** A notch scrolls three times what the host reports; smooth scrolling is taken as sent. */
const wheelDistance = y => y !== 0 && Math.abs(y) % notch === 0 ? y * 3 : y;

function clip(context, x, y, width, height) {
  context.beginPath();
  context.rect(x, y, width, height);
  context.clip();
}

/** Turns the page's own rotation by the view's, in degrees. */
const turned = (page, rotation) => (page.rotate + rotation) % 360;

/** The page at scale 1 in its own orientation. */
function pageSize(page) {
  const size = page.getViewport({scale: 1, rotation: turned(page, 0)});
  if (![size.width, size.height].every(value => Number.isFinite(value) && value > 0)) {
    throw new Error('Invalid PDF page dimensions.');
  }
  return size;
}

async function measurePage(document, number) {
  const page = await document.getPage(number);
  try {
    const {width, height} = pageSize(page);
    return {width, height, measured: true};
  } finally {
    page.cleanup();
  }
}

/** Page sizes for the column. Pages not reached within the budget are estimated until they scroll into view. */
async function measureAll(document) {
  const sizes = [];
  const deadline = Date.now() + measureBudget;
  for (let number = 1; number <= document.numPages; number++) {
    if (number > 1 && Date.now() > deadline) break;
    sizes.push(await measurePage(document, number));
  }
  const last = sizes[sizes.length - 1];
  while (sizes.length < document.numPages) sizes.push({...last, measured: false});
  return sizes;
}

function drawPage(page, canvas, context, viewport, x, y) {
  fill(context, '#fff', x, y, viewport.width, viewport.height);
  return page.render({
    canvas, canvasContext: context, viewport, transform: [1, 0, 0, 1, x, y],
    background: 'rgba(0,0,0,0)',
  }).promise;
}

class PdfView {
  constructor(document, size, task, labels, sizes, palette = colors) {
    this.document = document;
    this.size = size;
    this.colors = palette;
    this.task = task;
    this.labels = labels;
    this.column = new Column(sizes);
    this.zoom = 100; // percent of the scale at which the first page fits the area
    this.wheelZoom = 0;
    this.rotation = 0;
    this.sidebar = true;
    this.scrollY = 0; // px of the column above the top of the view
    this.x = 0; // sideways offset of the pages, only when they are wider than the area
    this.railOffset = 0;
    this.railPage = 0;
    this.pointerX = Infinity;
    this.drag = null;
    this.thumbnails = new Map();
    this.bitmaps = new Map();
    this.bitmapPixels = 0;
    this.dock = new Dock();
    this.notice = null; // a short message beside the file type, until the next tick
    this.linkWanted = false; // the user asked to copy a link to this page
    // The pages and thumbnails, kept so that the dock can change without rendering them again.
    this.base = null;
    this.baseKey = '';
  }

  // ---- geometry ----

  get railWidth() {
    return this.sidebar ? Math.min(130, Math.floor(this.size.width * .26)) : 0;
  }

  get areaWidth() {
    return Math.max(1, this.size.width - this.railWidth);
  }

  get layout() {
    return this.column.layout(this.areaWidth, this.size.height, this.zoom, this.rotation);
  }

  get maxScroll() {
    return Math.max(0, this.layout.total - this.size.height);
  }

  get limitX() {
    return Math.max(0, (this.layout.width - this.areaWidth) / 2 + MARGIN / 2);
  }

  /** The page in view: the one at the middle, but the first at the top and the last at the bottom. */
  get page() {
    const layout = this.layout;
    if (this.scrollY <= 0) return 1;
    if (this.scrollY >= this.maxScroll) return layout.tops.length;
    return pageAt(layout, this.scrollY + this.size.height / 2) + 1;
  }

  visible() {
    const layout = this.layout;
    return {first: pageAt(layout, this.scrollY), last: pageAt(layout, this.scrollY + this.size.height)};
  }

  /** The point at the middle of the view as a page and a fraction of its height. */
  anchor() {
    const layout = this.layout;
    const y = this.scrollY + this.size.height / 2;
    const index = pageAt(layout, y);
    return {index, fraction: (y - layout.tops[index]) / layout.heights[index]};
  }

  /** Scrolls so that the anchored point is at the middle again, after the layout changed. */
  restore(anchor) {
    const layout = this.layout;
    const index = Math.min(anchor.index, layout.tops.length - 1);
    this.scrollY = clamp(layout.tops[index] + anchor.fraction * layout.heights[index] - this.size.height / 2, 0, this.maxScroll);
    this.x = clamp(this.x, -this.limitX, this.limitX);
  }

  /** Runs a change of the layout and keeps what the view shows in place. */
  keeping(change) {
    const anchor = this.anchor();
    change();
    this.restore(anchor);
  }

  /** Zoom at which the current page is as wide as the area. It is 100 or more for a page that fits the height. */
  get fitWidthZoom() {
    const width = this.column.layout(this.areaWidth, this.size.height, 100, this.rotation).widths[this.page - 1];
    return clamp(Math.round((this.areaWidth - MARGIN) / width * 100), 25, 400);
  }

  /** `page` at 100%, `width` while the current page is as wide as the area, else null. */
  get fit() {
    if (this.zoom === 100) return 'page';
    return this.zoom === this.fitWidthZoom ? 'width' : null;
  }

  dockState() {
    return {
      page: this.page, pages: this.document.numPages, zoom: this.zoom, sidebar: this.sidebar, fit: this.fit,
      fitDisabled: this.fitWidthZoom === 100, // the page already fills the width
    };
  }

  // ---- links ----

  /** A link names a page: `page=N`, counted from 1. What it cannot find is said, and the view stays. */
  goto(target) {
    const page = positive(target.get('page'));
    if (page === null) {
      this.notice = 'The link does not name a page of this PDF.';
      return true;
    }
    if (page > this.document.numPages) {
      this.notice = `This PDF has ${this.document.numPages} pages, and the link names page ${page}.`;
      return true;
    }
    this.scrollToPage(page);
    return true;
  }

  /** Where the view is, for a link to it. */
  location() {
    return [['page', this.page]];
  }

  /** Whether the user asked for a link since the last reply. */
  takeCopyLink() {
    const wanted = this.linkWanted;
    this.linkWanted = false;
    return wanted;
  }

  /** Milliseconds until the message goes, for the host's timer. */
  wake() {
    return this.notice ? 3000 : undefined;
  }

  tick() {
    if (!this.notice) return false;
    this.notice = null;
    return true;
  }

  // ---- actions ----

  toggleSidebar() {
    this.keeping(() => { this.sidebar = !this.sidebar; this.x = 0; });
    this.drag = null;
    return true;
  }

  rotate() {
    this.keeping(() => { this.rotation = (this.rotation + 90) % 360; this.x = 0; });
    this.drag = null;
    return true;
  }

  setZoom(zoom) {
    const next = clamp(zoom, 25, 400);
    if (next === this.zoom) return false;
    this.keeping(() => { this.zoom = next; this.x = 0; });
    this.drag = null;
    return true;
  }

  toggleFit() {
    return this.setZoom(this.fit === 'page' ? this.fitWidthZoom : 100);
  }

  /** The top of a page at the top of the view. */
  scrollToPage(page) {
    const number = clamp(page, 1, this.document.numPages);
    const target = clamp(this.layout.tops[number - 1] - PAD, 0, this.maxScroll);
    this.drag = null;
    if (target === this.scrollY) return false;
    this.scrollY = target;
    return true;
  }

  /** Moves the pages by a pointer or wheel delta: down and right are positive. */
  pan(x, y) {
    const nextX = clamp(this.x + x, -this.limitX, this.limitX);
    const nextY = clamp(this.scrollY - y, 0, this.maxScroll);
    const changed = nextX !== this.x || nextY !== this.scrollY;
    this.x = nextX;
    this.scrollY = nextY;
    return changed;
  }

  askForLink() {
    this.linkWanted = true;
    return true;
  }

  /** A pressed dock button. */
  act(id) {
    switch (id) {
      case 'sidebar': return this.toggleSidebar();
      case 'previous': return this.scrollToPage(this.page - 1);
      case 'next': return this.scrollToPage(this.page + 1);
      case 'zoom-in': return this.setZoom(this.zoom + 15);
      case 'zoom-out': return this.setZoom(this.zoom - 15);
      case 'zoom': return this.setZoom(100);
      case 'fit': return this.toggleFit();
      case 'rotate': return this.rotate();
      case 'copy-link': return this.askForLink();
      default: return false;
    }
  }

  wake() {
    return this.dock.wake();
  }

  tick() {
    return this.dock.tick();
  }

  get railRange() {
    return Math.max(0, railPadding * 2 + this.document.numPages * thumbHeight - this.size.height);
  }

  /** The rail's scrollbar, as the shared helper describes it. */
  get railBar() {
    return scrollbar(0, this.size.height, this.size.height, this.railRange + this.size.height, this.railOffset);
  }

  /** Whether a point is on the strip along the rail's right edge that takes the scrollbar's presses. */
  onRailBar(x) {
    const edge = this.railWidth - 1;
    return this.railWidth > 0 && this.railBar.range > 0 && x >= edge - barSize && x < edge;
  }

  /** A press on the strip: the thumb is grabbed where it was pressed, and a press on the track puts its middle there. */
  pressRailBar(y) {
    const bar = this.railBar;
    const relative = y - bar.start - bar.offset;
    this.drag = {type: 'bar', grab: relative >= 0 && relative <= bar.thumb ? relative : bar.thumb / 2};
    return this.dragRailBar(y) || true;
  }

  dragRailBar(y) {
    const bar = this.railBar;
    if (!bar.travel) return false;
    return this.setRailOffset((y - bar.start - this.drag.grab) / bar.travel * bar.range);
  }

  setRailOffset(offset) {
    const next = clamp(offset, 0, this.railRange);
    if (next === this.railOffset) return false;
    this.railOffset = next;
    return true;
  }

  /** Keeps the thumbnail of the page in view visible, when the page changed by scrolling. */
  followRail() {
    const page = this.page;
    if (page === this.railPage) return;
    this.railPage = page;
    const top = railPadding + (page - 1) * thumbHeight;
    if (top < this.railOffset) {
      this.setRailOffset(top - railPadding);
    } else if (top + thumbHeight > this.railOffset + this.size.height) {
      this.setRailOffset(top + thumbHeight - this.size.height + railPadding);
    }
  }

  resize(size) {
    this.keeping(() => { this.size = size; });
    this.setRailOffset(this.railOffset);
    this.drag = null;
  }

  // Zoom, pages and the other controls live in the dock; the status bar names the file type only.
  status() {
    const items = [{id: 'file-type', kind: 'text', text: 'PDF', width: 26}];
    if (this.notice) items.push({id: 'notice', kind: 'text', text: this.notice});
    return {gap: this.notice ? 6 : 0, items};
  }

  /** Ctrl+wheel: one notch is 36 px; smooth scrolling adds up to a notch. Scrolling up zooms in. */
  zoomByWheel(y) {
    this.wheelZoom += y;
    const steps = Math.trunc(this.wheelZoom / notch);
    if (!steps) return false;
    this.wheelZoom -= steps * notch;
    return this.setZoom(this.zoom + steps * 15);
  }

  // ---- input ----

  pointer(event) {
    if (!Number.isFinite(event.x) || !Number.isFinite(event.y)) return false;
    const {changed, action} = this.dock.pointer(event, this.size, this.dockState());
    if (action !== null) {
      this.drag = null;
      return this.act(action) || changed;
    }
    return this.pointerOnPage(event) || changed;
  }

  pointerOnPage(event) {
    this.pointerX = event.x;
    if (event.phase === 'up') {
      const held = this.drag?.type === 'bar';
      this.drag = null;
      return held; // the bar goes back to its idle look
    }
    if (event.phase === 'move' && this.drag?.type === 'bar') return this.dragRailBar(event.y);
    if (event.phase === 'move' && this.drag) {
      const previous = this.drag;
      this.drag = event;
      return this.pan(event.x - previous.x, event.y - previous.y);
    }
    if (event.phase !== 'down' || event.button !== 'primary') return false;
    this.drag = null;
    if (this.onRailBar(event.x)) return this.pressRailBar(event.y);
    if (event.x < this.railWidth) {
      const relativeY = event.y + this.railOffset - railPadding;
      const index = Math.floor(relativeY / thumbHeight);
      if (relativeY < 0 || index >= this.document.numPages) return false;
      return this.scrollToPage(index + 1);
    }
    this.drag = event; // the pages follow the pointer
    return false;
  }

  handle(event) {
    if (event.kind === 'pointer') return this.pointer(event);
    if (event.kind === 'wheel' && Number.isFinite(event.x) && Number.isFinite(event.y)) {
      if ((event.ctrl || event.meta) && !event.alt) return this.zoomByWheel(event.y);
      this.wheelZoom = 0;
      if (this.pointerX < this.railWidth) return this.setRailOffset(this.railOffset - event.y);
      return this.pan(event.x, wheelDistance(event.y));
    }
    if (event.kind !== 'key' || event.alt) return false;
    if (event.ctrl || event.meta) {
      // Ctrl/Cmd with + = - 0 zoom; every other shortcut belongs to Loog.
      if (['+', '='].includes(event.key)) return this.setZoom(this.zoom + 15);
      if (event.key === '-') return this.setZoom(this.zoom - 15);
      if (event.key === '0') return this.setZoom(100);
      return false;
    }
    if (['PageUp', 'ArrowLeft'].includes(event.key)) return this.scrollToPage(this.page - 1);
    if (['PageDown', 'ArrowRight'].includes(event.key)) return this.scrollToPage(this.page + 1);
    if (event.key === 'ArrowUp') return this.pan(0, 60);
    if (event.key === 'ArrowDown') return this.pan(0, -60);
    if (event.key === 'Home') return this.pan(0, this.scrollY);
    if (event.key === 'End') return this.pan(0, this.scrollY - this.maxScroll);
    if (['+', '='].includes(event.key)) return this.setZoom(this.zoom + 15);
    if (event.key === '-') return this.setZoom(this.zoom - 15);
    if (event.key === '0') return this.setZoom(100);
    if (['f', 'F'].includes(event.key)) return this.toggleFit();
    if (['s', 'S'].includes(event.key)) return this.toggleSidebar();
    if (['r', 'R'].includes(event.key)) return this.rotate();
    if (['l', 'L'].includes(event.key) && this.host?.links) return this.askForLink();
    return false;
  }

  // ---- drawing ----

  themeChanged() {
    this.base = null; // The page and thumbnail bitmaps contain only document colors.
  }

  async thumbnail(number) {
    const cached = this.thumbnails.get(number);
    if (cached) {
      this.thumbnails.delete(number);
      this.thumbnails.set(number, cached);
      return cached;
    }
    const page = await this.document.getPage(number);
    try {
      const base = pageSize(page);
      const viewport = page.getViewport({scale: Math.min(120 / base.width, 160 / base.height)});
      const canvas = createCanvas(Math.max(1, Math.ceil(viewport.width)), Math.max(1, Math.ceil(viewport.height)));
      await drawPage(page, canvas, canvas.getContext('2d'), viewport, 0, 0);
      this.thumbnails.set(number, canvas);
      if (this.thumbnails.size > thumbnailLimit) this.thumbnails.delete(this.thumbnails.keys().next().value);
      return canvas;
    } finally {
      page.cleanup();
    }
  }

  async paintRail(context, width, height) {
    if (!width) return;
    const palette = this.colors;
    // COMPAT(preview-theme): Hosts without theme messages keep the original rail surface.
    // The host panel color replaces it when provided. No removal is scheduled.
    fill(context, palette.themed ? palette.chrome : palette.surface, 0, 0, width, height);
    fill(context, palette.line, width - 1, 0, 1, height);
    if (width < 18) return;
    const current = this.page;
    const first = Math.max(0, Math.floor((this.railOffset - railPadding) / thumbHeight));
    const count = Math.min(this.document.numPages, Math.ceil((this.railOffset + height - railPadding) / thumbHeight));
    context.save();
    clip(context, 0, 0, width - 1, height);
    context.textAlign = 'center';
    for (let index = first; index < count; index++) {
      const top = railPadding + index * thumbHeight - this.railOffset;
      const number = index + 1;
      const selected = number === current;
      // A broken thumbnail should not keep readable pages from opening.
      const thumbnail = await this.thumbnail(number).catch(() => null);
      if (thumbnail) {
        const scale = Math.min(Math.min(65, width - 12) / thumbnail.width, 83 / thumbnail.height);
        const w = Math.max(1, Math.round(thumbnail.width * scale));
        const h = Math.max(1, Math.round(thumbnail.height * scale));
        const left = Math.round((width - w) / 2);
        const y = Math.round(top + (83 - h) / 2);
        fill(context, selected ? palette.accent : palette.line, left - 2, y - 2, w + 4, h + 4);
        context.drawImage(thumbnail, left, y, w, h);
      }
      type(context, 11, selected ? 600 : 400);
      const ordinal = String(number).padStart(2, '0');
      const title = this.labels?.[index];
      const caption = title && title !== String(number) && title !== ordinal ? ordinal + ' ' + title : ordinal;
      text(context, selected ? palette.accent : palette.muted, caption, width / 2, top + 96, width - 12);
    }
    // An overlay bar like the tables': no track and no space of its own, lighter while it is held.
    paintThumb(context, this.railBar, true, width - 1, this.drag?.type === 'bar', palette);
    context.restore();
  }

  /** Learns the real size of visible pages that were only estimated, keeping the view in place. */
  async measureVisible() {
    for (let pass = 0; pass < 3; pass++) {
      const {first, last} = this.visible();
      const missing = [];
      for (let index = first; index <= last; index++) if (!this.column.sizes[index].measured) missing.push(index);
      if (!missing.length) return;
      const anchor = this.anchor();
      for (const index of missing) this.column.sizes[index] = await measurePage(this.document, index + 1);
      this.column.version++;
      this.restore(anchor);
    }
  }

  /** A rendered page for scrolling, or null when it is too large to keep. */
  async bitmap(index, page, viewport) {
    const width = Math.ceil(viewport.width);
    const height = Math.ceil(viewport.height);
    if (width * height > bitmapLimit) return null;
    const key = `${index}|${viewport.scale.toFixed(4)}|${viewport.rotation}`;
    const cached = this.bitmaps.get(key);
    if (cached) {
      this.bitmaps.delete(key);
      this.bitmaps.set(key, cached);
      return cached;
    }
    const canvas = createCanvas(width, height);
    await drawPage(page, canvas, canvas.getContext('2d'), viewport, 0, 0);
    this.bitmaps.set(key, canvas);
    this.bitmapPixels += width * height;
    for (const [oldest, old] of this.bitmaps) {
      if (this.bitmapPixels <= bitmapBudget || oldest === key) break;
      this.bitmaps.delete(oldest);
      this.bitmapPixels -= old.width * old.height;
    }
    return canvas;
  }

  async paintPages(canvas, context, left, width, height) {
    if (!width) return;
    await this.measureVisible();
    const layout = this.layout;
    const {first, last} = this.visible();
    context.save();
    clip(context, left, 0, width, height);
    try {
      for (let index = first; index <= last; index++) {
        const page = await this.document.getPage(index + 1);
        try {
          const viewport = page.getViewport({scale: layout.scale, rotation: turned(page, this.rotation)});
          const x = Math.round(left + (width - viewport.width) / 2 + this.x);
          const y = Math.round(layout.tops[index] - this.scrollY);
          const kept = await this.bitmap(index, page, viewport);
          if (kept) context.drawImage(kept, x, y);
          else await drawPage(page, canvas, context, viewport, x, y);
        } finally {
          page.cleanup();
        }
      }
    } finally {
      context.restore();
    }
  }

  /** What the pages and rail picture depends on; the dock is not part of it. */
  get baseState() {
    const {width, height} = this.size;
    return [width, height, this.scrollY, this.x, this.zoom, this.rotation, this.sidebar, this.railOffset, this.column.version, this.drag?.type === 'bar'].join('|');
  }

  async paintBase() {
    const {width, height} = this.size;
    const canvas = createCanvas(width, height);
    const context = canvas.getContext('2d');
    fill(context, this.colors.stage, 0, 0, width, height);
    const rail = this.railWidth;
    await this.paintPages(canvas, context, rail, width - rail, height);
    this.followRail();
    await this.paintRail(context, rail, height);
    this.base = canvas;
    this.baseKey = this.baseState;
  }

  async paint() {
    if (!this.base || this.baseKey !== this.baseState) await this.paintBase();
    const {width, height} = this.size;
    const canvas = createCanvas(width, height);
    const context = canvas.getContext('2d');
    context.drawImage(this.base, 0, 0);
    // The dock, or the mark at the edge that tells where it is while it is hidden.
    this.dock.paint(context, this.size, this.dockState(), this.colors);
    return context.getImageData(0, 0, width, height).data;
  }

  dispose() {
    return this.task.destroy();
  }
}

console.log = (...args) => console.error(...args);
/**
 * Gives pdf.js the file in the ranges it asks for, so a large PDF is never held whole: it
 * reads the cross-reference data at the end and then the objects of the pages that are shown.
 */
class SourceRanges extends PDFDataRangeTransport {
  constructor(source) {
    // The first chunk saves the first requests, which are almost always for the header.
    super(source.length, new Uint8Array(source.read(0, 65536)));
    this.source = source;
  }

  requestDataRange(begin, end) {
    // A copy: a buffer can share one memory block with others, and pdf.js transfers what it is given.
    const chunk = new Uint8Array(this.source.read(begin, end - begin));
    queueMicrotask(() => this.onDataRange(begin, chunk));
  }
}

await runPreview(async (source, size, palette) => {
  const task = getDocument({
    range: new SourceRanges(source),
    disableAutoFetch: true,
    disableStream: true,
    cMapUrl: assets + '/cmaps/',
    cMapPacked: true,
    standardFontDataUrl: assets + '/standard_fonts/',
    iccUrl: assets + '/iccs/',
    wasmUrl: assets + '/wasm/',
    useSystemFonts: true,
    enableXfa: false,
    maxImageSize: 32 * 1024 * 1024,
  });
  try {
    const document = await task.promise;
    const labels = await document.getPageLabels().catch(() => null);
    return new PdfView(document, size, task, labels, await measureAll(document), palette);
  } catch (error) {
    await task.destroy();
    if (error.name === 'PasswordException') throw new Error('Password-protected PDFs cannot be previewed.');
    if (error.name === 'InvalidPDFException') throw new Error('This file is not a readable PDF.');
    throw error;
  }
});
