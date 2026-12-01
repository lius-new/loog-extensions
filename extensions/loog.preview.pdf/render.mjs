import {dirname, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createCanvas} from '@napi-rs/canvas';
import {getDocument} from 'pdfjs-dist/legacy/build/pdf.mjs';
import {colors, fill, text, type} from './chrome.mjs';
import {runPreview} from './worker.mjs';

const assets = dirname(fileURLToPath(import.meta.resolve('pdfjs-dist/package.json'))).split(sep).join('/');
const railPadding = 10;
const thumbHeight = 118;
const thumbnailLimit = 48;
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

function clip(context, x, y, width, height) {
  context.beginPath();
  context.rect(x, y, width, height);
  context.clip();
}

function pageSize(page) {
  const size = page.getViewport({scale: 1});
  if (![size.width, size.height].every(value => Number.isFinite(value) && value > 0)) {
    throw new Error('Invalid PDF page dimensions.');
  }
  return size;
}

function drawPage(page, canvas, context, viewport, x, y) {
  fill(context, '#fff', x, y, viewport.width, viewport.height);
  return page.render({
    canvas, canvasContext: context, viewport, transform: [1, 0, 0, 1, x, y],
    background: 'rgba(0,0,0,0)',
  }).promise;
}

class PdfView {
  constructor(document, size, task, labels) {
    this.document = document;
    this.size = size;
    this.task = task;
    this.labels = labels;
    this.page = 1;
    this.zoom = 100;
    this.x = 0;
    this.y = 0;
    this.panLimit = {x: 0, y: 0};
    this.railOffset = 0;
    this.pointerX = Infinity;
    this.drag = null;
    this.thumbnails = new Map();
  }

  get railWidth() {
    return Math.min(130, Math.floor(this.size.width * .26));
  }

  get railRange() {
    return Math.max(0, railPadding * 2 + this.document.numPages * thumbHeight - this.size.height);
  }

  setRailOffset(offset) {
    const next = clamp(offset, 0, this.railRange);
    if (next === this.railOffset) return false;
    this.railOffset = next;
    return true;
  }

  resize(size) {
    this.size = size;
    this.setRailOffset(this.railOffset);
    this.drag = null;
  }

  select(page) {
    const next = clamp(page, 1, this.document.numPages);
    if (this.page === next) return false;
    this.page = next;
    this.x = this.y = 0;
    this.drag = null;
    const thumbTop = railPadding + (next - 1) * thumbHeight;
    if (thumbTop < this.railOffset) {
      this.setRailOffset(thumbTop - railPadding);
    } else if (thumbTop + thumbHeight > this.railOffset + this.size.height) {
      this.setRailOffset(thumbTop + thumbHeight - this.size.height + railPadding);
    }
    return true;
  }

  setZoom(zoom) {
    const next = clamp(zoom, 25, 400);
    if (next === this.zoom) return false;
    this.zoom = next;
    this.x = this.y = 0;
    this.drag = null;
    return true;
  }

  status() {
    return {
      gap: 2,
      items: [
        {id: 'file-type', kind: 'text', text: 'PDF', width: 26},
        {
          id: 'zoom-out', kind: 'button', label: '缩小', width: 22,
          icon: 'svg-path:24x24:M5 11h14v2H5z',
          onClick: () => this.setZoom(this.zoom - 15),
        },
        {
          id: 'zoom-fit', kind: 'button', label: '适合页面', width: 40,
          text: this.zoom + '%', onClick: () => this.setZoom(100),
        },
        {
          id: 'zoom-in', kind: 'button', label: '放大', width: 22,
          icon: 'svg-path:24x24:M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6z',
          onClick: () => this.setZoom(this.zoom + 15),
        },
      ],
    };
  }

  pan(x, y) {
    const nextX = clamp(this.x + x, -this.panLimit.x, this.panLimit.x);
    const nextY = clamp(this.y + y, -this.panLimit.y, this.panLimit.y);
    const changed = nextX !== this.x || nextY !== this.y;
    this.x = nextX;
    this.y = nextY;
    return changed;
  }

  pointer(event) {
    if (!Number.isFinite(event.x) || !Number.isFinite(event.y)) return false;
    this.pointerX = event.x;
    if (event.phase === 'up') {
      this.drag = null;
      return false;
    }
    if (event.phase === 'move' && this.drag) {
      const previous = this.drag;
      this.drag = event;
      return this.pan(event.x - previous.x, event.y - previous.y);
    }
    if (event.phase !== 'down' || event.button !== 'primary') return false;
    this.drag = null;
    if (event.x < this.railWidth) {
      const relativeY = event.y + this.railOffset - railPadding;
      const index = Math.floor(relativeY / thumbHeight);
      if (relativeY < 0 || index >= this.document.numPages) return false;
      return this.select(index + 1);
    }
    if (this.zoom > 100) this.drag = event;
    return false;
  }

  handle(event) {
    if (event.kind === 'pointer') return this.pointer(event);
    if (event.kind === 'wheel' && Number.isFinite(event.x) && Number.isFinite(event.y)) {
      if (this.pointerX < this.railWidth) return this.setRailOffset(this.railOffset - event.y);
      if (this.zoom > 100) return this.pan(event.x, event.y);
      return event.y !== 0 && this.select(this.page + (event.y > 0 ? -1 : 1));
    }
    if (event.kind !== 'key' || event.ctrl || event.meta || event.alt) return false;
    if (['PageUp', 'ArrowLeft'].includes(event.key)) return this.select(this.page - 1);
    if (['PageDown', 'ArrowRight'].includes(event.key)) return this.select(this.page + 1);
    if (['+', '='].includes(event.key)) return this.setZoom(this.zoom + 15);
    if (event.key === '-') return this.setZoom(this.zoom - 15);
    if (['0', 'f', 'F'].includes(event.key)) return this.setZoom(100);
    return false;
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
    fill(context, colors.surface, 0, 0, width, height);
    fill(context, colors.line, width - 1, 0, 1, height);
    if (width < 18) return;
    const first = Math.max(0, Math.floor((this.railOffset - railPadding) / thumbHeight));
    const count = Math.min(this.document.numPages, Math.ceil((this.railOffset + height - railPadding) / thumbHeight));
    context.save();
    clip(context, 0, 0, width - 1, height);
    context.textAlign = 'center';
    for (let index = first; index < count; index++) {
      const top = railPadding + index * thumbHeight - this.railOffset;
      const number = index + 1;
      const selected = number === this.page;
      // A broken thumbnail should not keep readable pages from opening.
      const thumbnail = await this.thumbnail(number).catch(() => null);
      if (thumbnail) {
        const scale = Math.min(Math.min(65, width - 12) / thumbnail.width, 83 / thumbnail.height);
        const w = Math.max(1, Math.round(thumbnail.width * scale));
        const h = Math.max(1, Math.round(thumbnail.height * scale));
        const left = Math.round((width - w) / 2);
        const y = Math.round(top + (83 - h) / 2);
        fill(context, selected ? colors.accent : colors.line, left - 2, y - 2, w + 4, h + 4);
        context.drawImage(thumbnail, left, y, w, h);
      }
      type(context, 11, selected ? 600 : 400);
      const ordinal = String(number).padStart(2, '0');
      const title = this.labels?.[index];
      const caption = title && title !== String(number) && title !== ordinal ? ordinal + ' ' + title : ordinal;
      text(context, selected ? colors.accent : colors.muted, caption, width / 2, top + 96, width - 12);
    }
    if (this.railRange) {
      const thumb = Math.min(height, Math.max(18, height * height / (this.railRange + height)));
      fill(context, colors.scrollbar, width - 4, (height - thumb) * this.railOffset / this.railRange, 2, thumb);
    }
    context.restore();
  }

  async paintPage(canvas, context, left, width, height) {
    if (!width) return;
    const page = await this.document.getPage(this.page);
    try {
      const base = pageSize(page);
      const fit = Math.min(Math.max(1, width - 24) / base.width, Math.max(1, height - 24) / base.height);
      const viewport = page.getViewport({scale: fit * this.zoom / 100});
      this.panLimit = {
        x: Math.max(0, (viewport.width - width) / 2 + 12),
        y: Math.max(0, (viewport.height - height) / 2 + 12),
      };
      this.pan(0, 0);
      const x = Math.round(left + (width - viewport.width) / 2 + this.x);
      const y = Math.round((height - viewport.height) / 2 + this.y);
      context.save();
      clip(context, left, 0, width, height);
      try {
        await drawPage(page, canvas, context, viewport, x, y);
      } finally {
        context.restore();
      }
    } finally {
      page.cleanup();
    }
  }

  async paint() {
    const {width, height} = this.size;
    const canvas = createCanvas(width, height);
    const context = canvas.getContext('2d');
    fill(context, colors.stage, 0, 0, width, height);
    const rail = this.railWidth;
    await this.paintPage(canvas, context, rail, width - rail, height);
    await this.paintRail(context, rail, height);
    return context.getImageData(0, 0, width, height).data;
  }

  dispose() {
    return this.task.destroy();
  }
}

console.log = (...args) => console.error(...args);
await runPreview(async (bytes, size) => {
  const task = getDocument({
    data: Uint8Array.from(bytes),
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
    return new PdfView(document, size, task, labels);
  } catch (error) {
    await task.destroy();
    if (error.name === 'PasswordException') throw new Error('Password-protected PDFs cannot be previewed.');
    if (error.name === 'InvalidPDFException') throw new Error('This file is not a readable PDF.');
    throw error;
  }
});
