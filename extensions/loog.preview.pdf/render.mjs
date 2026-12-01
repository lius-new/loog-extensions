import {once} from 'node:events';
import {stdin, stdout} from 'node:process';
import {dirname, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createCanvas} from '@napi-rs/canvas';
import {getDocument} from 'pdfjs-dist/legacy/build/pdf.mjs';

const assets = dirname(fileURLToPath(import.meta.resolve('pdfjs-dist/package.json'))).split(sep).join('/');
const maxInput = 64 * 1024 * 1024;
const reader = stdin[Symbol.asyncIterator]();
let buffered = Buffer.alloc(0);

async function read(length, allowEnd = false) {
  if (length === 0) return Buffer.alloc(0);
  const result = Buffer.allocUnsafe(length);
  let offset = 0;
  while (offset < length) {
    if (buffered.length === 0) {
      const next = await reader.next();
      if (next.done) {
        if (allowEnd && offset === 0) return null;
        throw new Error('The preview input ended halfway through a message.');
      }
      buffered = next.value;
    }
    const copied = buffered.copy(result, offset, 0, Math.min(buffered.length, length - offset));
    offset += copied;
    buffered = buffered.subarray(copied);
  }
  return result;
}

async function receive() {
  const header = await read(4, true);
  if (header === null) return null;
  const length = header.readUInt32LE();
  if (length < 2 || length > 4096) throw new Error('Invalid preview event length.');
  return JSON.parse(await read(length));
}

async function send(chunk) {
  if (!stdout.write(chunk)) await once(stdout, 'drain');
}

function checkViewport({width, height} = {}) {
  if (![width, height].every(size => Number.isInteger(size) && size > 0 && size <= 2048))
    throw new Error('Invalid preview viewport.');
  return {width, height};
}

function toolbar(view) {
  const {width, height} = view.viewport;
  const barHeight = Math.min(38, height);
  const controls = [
    {label: '‹', key: 'previous', enabled: view.page > 1, width: 27},
    {label: 'Page ' + view.page + ' of ' + view.document.numPages, width: 118},
    {label: '›', key: 'next', enabled: view.page < view.document.numPages, width: 27},
    {label: '−', key: 'out', enabled: view.zoom > 0.5, width: 27},
    {label: view.zoom === 1 ? 'Fit' : Math.round(view.zoom * 100) + '%', key: 'fit', enabled: view.zoom !== 1, width: 60},
    {label: '+', key: 'in', enabled: view.zoom < 4, width: 27},
  ];
  const naturalWidth = controls.reduce((sum, item) => sum + item.width, 0);
  const compact = Math.min(1, width / naturalWidth);
  let left = (width - naturalWidth * compact) / 2;
  for (const item of controls) {
    item.left = left;
    left += item.width * compact;
    item.right = left;
  }
  return {controls, barHeight, compact};
}

class PdfView {
  constructor(document, viewport) {
    this.document = document;
    this.viewport = viewport;
    this.page = 1;
    this.zoom = 1;
    this.x = 0;
    this.y = 0;
    this.drag = null;
  }

  action(key) {
    const oldPage = this.page;
    const oldZoom = this.zoom;
    switch (key) {
      case 'previous': this.page = Math.max(1, this.page - 1); break;
      case 'next': this.page = Math.min(this.document.numPages, this.page + 1); break;
      case 'out': this.zoom = Math.max(0.5, this.zoom - 0.25); break;
      case 'in': this.zoom = Math.min(4, this.zoom + 0.25); break;
      case 'fit': this.zoom = 1; break;
      default: return false;
    }
    if (this.page === oldPage && this.zoom === oldZoom) return false;
    this.x = 0;
    this.y = 0;
    this.drag = null;
    return true;
  }

  handle(event) {
    switch (event.kind) {
      case 'resize':
        this.viewport = checkViewport(event.viewport);
        this.drag = null;
        return true;
      case 'pointer': {
        if (event.phase === 'up') {
          this.drag = null;
          return false;
        }
        if (event.phase === 'move') {
          if (!this.drag) return false;
          this.x += event.x - this.drag.x;
          this.y += event.y - this.drag.y;
          this.drag = event;
          return true;
        }
        if (event.phase !== 'down' || event.button !== 'primary') return false;
        const {controls, barHeight} = toolbar(this);
        if (event.y >= barHeight) {
          if (this.zoom > 1) this.drag = event;
          return false;
        }
        const target = controls.find(item => item.enabled && item.left <= event.x && event.x < item.right);
        return target ? this.action(target.key) : false;
      }
      case 'wheel':
        if (this.zoom > 1) {
          this.x += event.x;
          this.y += event.y;
          return event.x !== 0 || event.y !== 0;
        }
        return event.y !== 0 && this.action(event.y > 0 ? 'previous' : 'next');
      case 'key':
        if (event.ctrl || event.meta || event.alt) return false;
        if (['PageUp', 'ArrowLeft'].includes(event.key)) return this.action('previous');
        if (['PageDown', 'ArrowRight'].includes(event.key)) return this.action('next');
        if (['+', '='].includes(event.key)) return this.action('in');
        if (event.key === '-') return this.action('out');
        if (['0', 'f', 'F'].includes(event.key)) return this.action('fit');
        return false;
      default:
        return false;
    }
  }

  async paint() {
    const {width, height} = this.viewport;
    const {controls, barHeight, compact} = toolbar(this);
    const canvas = createCanvas(width, height);
    const context = canvas.getContext('2d');
    context.fillStyle = '#282b32';
    context.fillRect(0, 0, width, height);
    if (height > barHeight) {
      const page = await this.document.getPage(this.page);
      try {
        const base = page.getViewport({scale: 1});
        if (!Number.isFinite(base.width) || !Number.isFinite(base.height) || base.width <= 0 || base.height <= 0)
          throw new Error('Invalid PDF page dimensions.');
        const contentHeight = height - barHeight;
        const fit = Math.min(Math.max(1, width - 24) / base.width, Math.max(1, contentHeight - 24) / base.height);
        const viewport = page.getViewport({scale: fit * this.zoom});
        const limitX = Math.max(0, (viewport.width - width) / 2 + 12);
        const limitY = Math.max(0, (viewport.height - contentHeight) / 2 + 12);
        this.x = Math.max(-limitX, Math.min(limitX, this.x));
        this.y = Math.max(-limitY, Math.min(limitY, this.y));
        const left = Math.round((width - viewport.width) / 2 + this.x);
        const top = Math.round(barHeight + (contentHeight - viewport.height) / 2 + this.y);
        context.save();
        context.beginPath();
        context.rect(0, barHeight, width, contentHeight);
        context.clip();
        context.fillStyle = '#ffffff';
        context.fillRect(left, top, viewport.width, viewport.height);
        await page.render({
          canvas, canvasContext: context, viewport, transform: [1, 0, 0, 1, left, top],
          background: 'rgba(0,0,0,0)',
        }).promise;
        context.restore();
      } finally {
        page.cleanup();
      }
    }
    context.fillStyle = '#191b21';
    context.fillRect(0, 0, width, barHeight);
    context.font = Math.max(7, 14 * compact) + 'px sans-serif';
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    for (const item of controls) {
      if (item.enabled) {
        context.fillStyle = '#323641';
        context.fillRect(item.left + 2, 5, Math.max(0, item.right - item.left - 4), Math.max(0, barHeight - 10));
      }
      context.fillStyle = item.key && !item.enabled ? '#8e94a1' : '#ffffff';
      context.fillText(item.label, (item.left + item.right) / 2, barHeight / 2,
        Math.max(1, item.right - item.left - 4));
    }
    const pixels = context.getImageData(0, 0, width, height).data;
    // The compositor accepts a tightly packed framebuffer in premultiplied BGRA.
    for (let i = 0; i < pixels.length; i += 4) {
      const red = pixels[i];
      const alpha = pixels[i + 3] / 255;
      pixels[i] = pixels[i + 2] * alpha;
      pixels[i + 1] *= alpha;
      pixels[i + 2] = red * alpha;
    }
    const header = Buffer.alloc(8);
    header.writeUInt32LE(width, 0);
    header.writeUInt32LE(height, 4);
    await send(header);
    await send(Buffer.from(pixels.buffer, pixels.byteOffset, pixels.byteLength));
  }
}

async function run() {
  const open = await receive();
  if (open?.kind !== 'open' || !Number.isInteger(open.length) || open.length < 0 || open.length > maxInput)
    throw new Error('Invalid PDF preview request or file exceeds 64 MiB.');
  const viewport = checkViewport(open.viewport);
  const task = getDocument({
    data: Uint8Array.from(await read(open.length)),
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
    const view = new PdfView(await task.promise, viewport);
    await view.paint();
    for (let event; (event = await receive());) {
      if (view.handle(event)) await view.paint();
      else await send(Buffer.alloc(8));
    }
  } finally {
    await task.destroy();
  }
}

console.log = (...args) => console.error(...args);
try {
  await run();
} catch (error) {
  const message = error.name === 'PasswordException'
    ? 'Password-protected PDFs cannot be previewed.'
    : error.name === 'InvalidPDFException'
      ? 'This file is not a readable PDF.'
      : error.message;
  console.error(message);
  process.exitCode = 1;
}
