// What the parts of the SQLite preview have in common: colours, number formats and small drawing helpers.
import {clipText, fill, roundRect, text, type} from './chrome.mjs';

export function sqliteColors(base) {
  if (base.themed) return {
    ...base, sel: base.selected, link: base.accent, faint: base.muted, soft: base.muted,
    hoverBorder: base.accent, map: base.stage, dot: base.line, edge: base.muted, errorBorder: base.error,
  };
  // COMPAT(preview-theme-fallback): Preserve the existing SQLite appearance without
  // a host palette. Use the resolved colors when provided; no removal is scheduled.
  return {
    ...base, hover: '#1a1d24', sel: '#1f232d', link: '#c7ccff', faint: '#52525b', soft: '#71717a',
    hoverBorder: '#343947', map: '#0e0f13', dot: '#1b1e27', edge: '#3b4050',
    selectedText: base.text, error: '#e08a8a', errorBorder: '#7a3d3d', warning: '#eab308',
  };
}

const tipDelay = 450; // ms the pointer rests on a cut-off name before the full name shows

/**
 * The delay of a tip. A name is never shortened with an ellipsis: it is cut off at the end of its room,
 * and resting the pointer on it shows all of it. `target(...)` is whatever says what the pointer is on
 * (a string or undefined); a change of it starts the wait again, and a press or the wheel hides the tip
 * until the target changes.
 */
export class TipTimer {
  constructor() {
    this.target = undefined;
    this.since = 0;
    this.ready = false;
    this.held = false;
  }

  /** Sets what the pointer is on. Returns whether a tip that was showing is gone. */
  point(target) {
    if (target === this.target) return false;
    const was = this.ready;
    this.target = target;
    this.since = Date.now();
    this.ready = false;
    this.held = false;
    return was;
  }

  /** The pointer is on nothing any more. */
  leave() {
    this.target = undefined;
    this.ready = false;
    this.held = false;
  }

  hide() {
    const was = this.ready;
    this.ready = false;
    this.held = true;
    return was;
  }

  /** Milliseconds until the tip is due; undefined when nothing is waiting. */
  wait() {
    if (this.target === undefined || this.ready || this.held) return undefined;
    return Math.max(1, tipDelay - (Date.now() - this.since));
  }

  /** Shows a tip that is due, and says whether that changed what is drawn. */
  tick() {
    if (this.wait() === undefined || Date.now() - this.since < tipDelay) return false;
    this.ready = true;
    return true;
  }

  get showing() {
    return this.ready && !this.held && this.target !== undefined;
  }
}

/**
 * Draws a tip with all of `value` in the window's coordinates. `anchor` is the row or cell it belongs to,
 * {x, top, bottom}: the tip goes under it, or over it when there is no room below.
 */
export function paintTip(context, value, anchor, window, colors) {
  type(context, 11.5);
  const width = Math.min(window.width - 8, Math.ceil(context.measureText(value).width) + 20);
  const height = 24;
  let y = anchor.bottom + 2;
  if (y + height > window.height - 4) y = anchor.top - height - 2;
  const x = Math.max(4, Math.min(anchor.x, window.width - width - 4));
  context.fillStyle = colors.header;
  roundRect(context, x, y, width, height, 5);
  context.fill();
  context.strokeStyle = colors.line;
  roundRect(context, x + .5, y + .5, width - 1, height - 1, 5);
  context.stroke();
  clipText(context, colors.text, value, x + 10, y + height / 2, width - 20);
}
const units = ['B', 'KB', 'MB', 'GB', 'TB'];

export const number = value => value.toLocaleString('en-US');
export const clamp = (value, max) => Math.max(0, Math.min(value, max));
const notch = 36; // what the host reports for one wheel notch
/** A notch scrolls three times what the host reports; smooth scrolling is taken as sent. */
export const wheelDistance = value => (value !== 0 && Math.abs(value) % notch === 0 ? value * 3 : value);

export function sizeText(length) {
  let value = length;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return (unit === 0 || value >= 100 ? Math.round(value) : value.toFixed(1)) + ' ' + units[unit];
}

/** A row count: whole numbers up to a million, then in millions; `≈` says it is an estimate. */
export function countText(value, exact) {
  if (value === null || value === undefined) return '';
  const text = value >= 1_000_000 ? (value / 1e6).toFixed(exact ? 2 : 1) + 'M' : number(value);
  return exact ? text : '≈' + text;
}

/** A bordered button with a label, the way the record panel and the headers draw one. */
export function paintButton(context, {x, y, width, height}, label, hovered, colors) {
  fill(context, hovered ? colors.hover : colors.surface, x, y, width, height);
  context.strokeStyle = hovered ? colors.hoverBorder : colors.line;
  context.lineWidth = 1;
  roundRect(context, x + .5, y + .5, width - 1, height - 1, 5);
  context.stroke();
  type(context, 11);
  context.textAlign = 'center';
  text(context, colors.text, label, x + width / 2, y + height / 2, width - 12);
  context.textAlign = 'left';
}

/** A small heading in capitals, like TABLES. */
export function paintHeading(context, label, x, y, width, colors) {
  type(context, 10, 600);
  context.textAlign = 'left';
  text(context, colors.faint, label.toUpperCase(), x, y, width);
}

/** A rounded box with a border. */
export function paintBox(context, {x, y, width, height}, background, border, radius = 8) {
  context.fillStyle = background;
  roundRect(context, x, y, width, height, radius);
  context.fill();
  context.strokeStyle = border;
  context.lineWidth = 1;
  roundRect(context, x + .5, y + .5, width - 1, height - 1, Math.max(0, radius - .5));
  context.stroke();
}

export const inside = (box, x, y) => x >= box.x && x < box.x + box.width && y >= box.y && y < box.y + box.height;
