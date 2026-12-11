// The floating toolbar of the Word preview: the pill the PDF preview has at the right edge, which appears
// when the pointer reaches the edge and hides a moment after it leaves. It is drawn into the frame, so its
// layout, hit testing and hide timing live here, apart from the document view.
import {colors, fill, text, type} from './chrome.mjs';

const EDGE = 64; // the pointer within this many px of the right edge reveals the dock
const WIDTH = 38;
const MARGIN = 14;
const PAD = 4;
const BUTTON = 28;
const GAP = 2;
const SEPARATOR = 9;
const REVEAL_MS = 1800; // shown once when the file opens
const LEAVE_MS = 1200; // hide delay after the pointer is away from the edge
const REST_MS = 3000; // hide delay for a pointer that rests at the edge

// COMPAT(preview-theme): Keep the original dock chrome for hosts without a palette.
// Hosts that send a theme supply these colors. No removal is scheduled.
const legacyLook = {
  panel: 'rgba(20,22,27,.92)', hover: '#1a1d24', on: '#1f232d', onIcon: '#c7ccff',
  icon: colors.muted, off: '#52525b', text: '#d4d4d8', tip: '#08090b',
};

function roundPath(context, x, y, width, height, radius) {
  context.moveTo(x + radius, y);
  context.arcTo(x + width, y, x + width, y + height, radius);
  context.arcTo(x + width, y + height, x, y + height, radius);
  context.arcTo(x, y + height, x, y, radius);
  context.arcTo(x, y, x + width, y, radius);
  context.closePath();
}

function round(context, x, y, width, height, radius) {
  context.beginPath();
  roundPath(context, x, y, width, height, radius);
}

// 16 x 16 line icons, drawn at 15 px. The first six are the PDF preview's own.
const icons = {
  side(c) { roundPath(c, 2, 3, 12, 10, 1.6); c.moveTo(6, 3); c.lineTo(6, 13); },
  up(c) { c.moveTo(4, 10); c.lineTo(8, 6); c.lineTo(12, 10); },
  down(c) { c.moveTo(4, 6); c.lineTo(8, 10); c.lineTo(12, 6); },
  plus(c) { c.moveTo(8, 3); c.lineTo(8, 13); c.moveTo(3, 8); c.lineTo(13, 8); },
  minus(c) { c.moveTo(3, 8); c.lineTo(13, 8); },
  fitpage(c) {
    c.moveTo(3, 6); c.lineTo(3, 3); c.lineTo(6, 3);
    c.moveTo(10, 3); c.lineTo(13, 3); c.lineTo(13, 6);
    c.moveTo(13, 10); c.lineTo(13, 13); c.lineTo(10, 13);
    c.moveTo(6, 13); c.lineTo(3, 13); c.lineTo(3, 10);
    c.rect(6, 5.5, 4, 5);
  },
  fitwidth(c) {
    c.moveTo(2, 8); c.lineTo(14, 8);
    c.moveTo(5, 5); c.lineTo(2, 8); c.lineTo(5, 11);
    c.moveTo(11, 5); c.lineTo(14, 8); c.lineTo(11, 11);
  },
  // The outline: headings at two levels, drawn in the same line style.
  list(c) {
    c.moveTo(2.5, 4); c.lineTo(4.5, 4); c.moveTo(7, 4); c.lineTo(13.5, 4);
    c.moveTo(5, 8); c.lineTo(7, 8); c.moveTo(9, 8); c.lineTo(13.5, 8);
    c.moveTo(5, 12); c.lineTo(7, 12); c.moveTo(9, 12); c.lineTo(13.5, 12);
  },
  find(c) { c.moveTo(11, 7); c.arc(7, 7, 4, 0, Math.PI * 2); c.moveTo(10, 10); c.lineTo(13.5, 13.5); },
};

function drawIcon(context, name, cx, cy, color) {
  const scale = 15 / 16;
  context.save();
  context.translate(cx - 8 * scale, cy - 8 * scale);
  context.scale(scale, scale);
  context.beginPath();
  icons[name](context);
  context.strokeStyle = color;
  context.lineWidth = 1.4;
  context.lineCap = 'round';
  context.lineJoin = 'round';
  context.stroke();
  context.restore();
}

export class Dock {
  constructor(now = Date.now()) {
    this.visible = true;
    this.hideAt = now + REVEAL_MS;
    this.hover = null;
  }

  /** Groups of items from top to bottom; `state` describes the view. */
  groups(state) {
    const button = (id, icon, tip, extra = {}) => ({id, kind: 'button', icon, tip, w: BUTTON, h: BUTTON, ...extra});
    return [
      [
        // The sidebar icon opens and closes the sidebar; the list icon switches what it lists.
        button('sidebar', 'side', 'Toggle sidebar · S', {on: state.sidebar}),
        button('view', 'list', state.hasOutline ? 'Switch Pages / Outline · O' : 'Pages / Outline · no headings in this file',
          {on: state.sidebar && state.mode === 'outline', disabled: !state.hasOutline}),
      ],
      [
        button('previous', 'up', 'Previous page · PageUp', {disabled: state.page <= 1}),
        {id: 'page', kind: 'page', w: 34, h: 44, current: state.page, total: state.pages},
        button('next', 'down', 'Next page · PageDown', {disabled: state.page >= state.pages}),
      ],
      [
        button('zoom-in', 'plus', 'Zoom in · Ctrl +', {disabled: state.zoom >= 400}),
        {id: 'zoom', kind: 'readout', w: 34, h: 22, label: state.zoom + '%', tip: 'Fit page · Ctrl 0'},
        button('zoom-out', 'minus', 'Zoom out · Ctrl −', {disabled: state.zoom <= 25}),
        // At the page fit the button offers the width fit, and the other way round.
        button('fit', state.fit === 'page' ? 'fitwidth' : 'fitpage',
          (state.fit === 'page' ? 'Fit width' : 'Fit page') + ' · F', {disabled: state.fitDisabled}),
      ],
      [
        button('find', 'find', 'Find · Ctrl F'),
      ],
    ];
  }

  /** The placed items, or null when the window is too small to hold the dock. */
  layout(size, state) {
    const groups = this.groups(state);
    let height = PAD * 2 + SEPARATOR * (groups.length - 1);
    for (const group of groups) height += group.reduce((sum, item) => sum + item.h, 0) + GAP * (group.length - 1);
    if (size.height < height + 16 || size.width < WIDTH + MARGIN * 2 + 120) return null;
    const x = size.width - MARGIN - WIDTH;
    const y = Math.round((size.height - height) / 2);
    const items = [];
    const separators = [];
    let top = y + PAD;
    groups.forEach((group, index) => {
      if (index) {
        separators.push(top + Math.floor(SEPARATOR / 2));
        top += SEPARATOR;
      }
      group.forEach((item, position) => {
        if (position) top += GAP;
        items.push({...item, x: x + Math.round((WIDTH - item.w) / 2), y: top});
        top += item.h;
      });
    });
    return {x, y, width: WIDTH, height, items, separators};
  }

  /** The item under the point (null on the panel itself), or undefined outside the dock. */
  hit(box, px, py) {
    if (!box || px < box.x || px >= box.x + box.width || py < box.y || py >= box.y + box.height) return undefined;
    const item = box.items.find(it => px >= it.x && px < it.x + it.w && py >= it.y && py < it.y + it.h);
    return item && item.kind !== 'page' ? item : null;
  }

  /**
   * A pointer event. Returns whether the picture changed and, for a primary press
   * on a visible dock, the id of the pressed button ('' when it hit the panel).
   */
  pointer(event, size, state, now = Date.now()) {
    let changed = this.expire(now);
    const near = event.x >= size.width - EDGE;
    const wasVisible = this.visible;
    if (near) this.visible = true;
    if (this.visible) this.hideAt = now + (near ? REST_MS : LEAVE_MS);
    changed ||= this.visible !== wasVisible;
    const found = this.visible ? this.hit(this.layout(size, state), event.x, event.y) : undefined;
    const hover = found && !found.disabled ? found.id : null;
    if (hover !== this.hover) {
      this.hover = hover;
      changed = true;
    }
    const pressed = wasVisible && found !== undefined && event.phase === 'down' && event.button === 'primary';
    return {changed, action: pressed ? (hover ?? '') : null};
  }

  hide() {
    this.visible = false;
    this.hover = null;
    this.hideAt = null;
    return true;
  }

  /** Hides a dock whose delay has passed. Needed on hosts that send no ticks. */
  expire(now) {
    // COMPAT(preview-ticks): An older host sends no `tick`, so a lapsed delay is
    // noticed on the next pointer event. Remove with the worker's `wake` check;
    // no removal is scheduled.
    return this.visible && this.hideAt !== null && now >= this.hideAt ? this.hide() : false;
  }

  /** The host reports that the requested wake delay passed with nothing else happening. */
  tick() {
    return this.visible && this.hideAt !== null ? this.hide() : false;
  }

  /** Milliseconds until the dock should hide, or undefined when no timer is needed. */
  wake(now = Date.now()) {
    if (!this.visible || this.hideAt === null) return undefined;
    return Math.min(5000, Math.max(50, Math.ceil(this.hideAt - now)));
  }

  /** A short bar at the right edge, where the dock appears. */
  paintMark(context, box, size, palette) {
    context.fillStyle = palette.scrollbar;
    round(context, size.width - 8, Math.round(box.y + box.height / 2 - 22), 4, 44, 2);
    context.fill();
  }

  paint(context, size, state, palette = colors) {
    const box = this.layout(size, state);
    if (!box) return;
    if (!this.visible) {
      this.paintMark(context, box, size, palette);
      return;
    }
    const look = palette.themed ? {
      panel: palette.chrome, hover: palette.hover, on: palette.selected, onIcon: palette.selectedText,
      icon: palette.muted, off: palette.dim, text: palette.text, tip: palette.header,
    } : legacyLook;
    context.save();
    context.shadowColor = 'rgba(0,0,0,.5)';
    context.shadowBlur = 24;
    context.shadowOffsetY = 6;
    context.fillStyle = look.panel;
    round(context, box.x, box.y, box.width, box.height, 10);
    context.fill();
    context.restore();
    context.strokeStyle = palette.line;
    context.lineWidth = 1;
    round(context, box.x + .5, box.y + .5, box.width - 1, box.height - 1, 9.5);
    context.stroke();
    for (const y of box.separators) fill(context, palette.line, box.x + 10, y, box.width - 20, 1);
    context.save(); // the labels are centred, and that must not outlast the dock
    context.textAlign = 'center';
    let tooltip = null;
    for (const item of box.items) {
      const hovered = this.hover === item.id;
      const cx = item.x + item.w / 2;
      const cy = item.y + item.h / 2;
      if (item.kind === 'page') {
        type(context, 12, 400);
        text(context, look.text, item.current, cx, item.y + 11, item.w);
        fill(context, palette.line, cx - 7, item.y + 22, 14, 1);
        type(context, 10.5, 400);
        text(context, palette.dim, item.total, cx, item.y + 34, item.w);
        continue;
      }
      if (hovered || item.on) {
        context.fillStyle = item.on && (!hovered || palette.themed) ? look.on : look.hover;
        round(context, item.x, item.y, item.w, item.h, 5);
        context.fill();
      }
      if (item.kind === 'readout') {
        type(context, 10.5, 400);
        text(context, look.text, item.label, cx, cy, item.w);
      } else {
        drawIcon(context, item.icon, cx, cy, item.disabled ? look.off : item.on ? look.onIcon : look.icon);
      }
      if (hovered && item.tip) tooltip = item;
    }
    if (tooltip) this.paintTip(context, tooltip, palette, look);
    context.restore();
  }

  paintTip(context, item, palette, look) {
    type(context, 11, 400);
    context.textAlign = 'left';
    const width = Math.ceil(context.measureText(item.tip).width) + 16;
    const x = item.x - 8 - width;
    const y = Math.round(item.y + item.h / 2 - 10);
    context.fillStyle = look.tip;
    round(context, x, y, width, 20, 5);
    context.fill();
    context.strokeStyle = palette.line;
    round(context, x + .5, y + .5, width - 1, 19, 4.5);
    context.stroke();
    text(context, look.text, item.tip, x + 8, y + 10, width - 12);
  }
}
