// The header above the page: Back, the name of what is shown, its size, Go to, the switch between
// two views of the page, and a menu. A menu is drawn over the page, beside the button that opened it.
import {createCanvas} from '@napi-rs/canvas';
import {fill, roundRect, text, type} from './chrome.mjs';
import {drawIcon} from './icons.mjs';
import {inside} from './ui.mjs';

export const headerHeight = 38;
const buttonSize = 26;

export class Header {
  constructor() {
    this.measure = createCanvas(1, 1).getContext('2d');
    this.hover = null;
  }

  width(label, size, weight = 400) {
    type(this.measure, size, weight);
    return Math.ceil(this.measure.measureText(label).width);
  }

  /**
   * Where everything is for a width. `state` is {back, icon, name, count, switch, selected, menu, narrow}:
   * `switch` lists the views of the page as {id, label}, `selected` is the id shown, and `menu` says whether
   * the page has a menu of its own.
   */
  layout(width, state) {
    const middle = headerHeight / 2;
    let x = 10;
    const out = {middle};
    if (state.back) {
      const labelWidth = Math.min(120, this.width(state.back, 11));
      out.back = {x, y: middle - 12, width: 4 + 15 + 3 + labelWidth + 9, height: 24, label: state.back, labelWidth};
      x += out.back.width + 10;
    }
    const nameWidth = this.width(state.name, 13, 700);
    out.title = {x, y: middle - 13, width: 20 + nameWidth + (state.narrow ? 20 : 0), height: 26, nameWidth};
    x += out.title.width + 10;
    out.count = {x, width: 0};
    let right = width - 10;
    if (state.menu) {
      out.more = {x: right - buttonSize, y: middle - 13, width: buttonSize, height: buttonSize};
      right -= buttonSize + 8;
    }
    const labels = state.switch.map(item => ({...item, width: this.width(item.label, 11) + 20}));
    const total = labels.reduce((sum, item) => sum + item.width, 0) + (labels.length - 1) + 6;
    out.switch = {x: right - total, y: middle - 14, width: total, height: 28, items: []};
    let at = out.switch.x + 3;
    for (const item of labels) {
      out.switch.items.push({id: item.id, label: item.label, x: at, y: middle - 11, width: item.width, height: 22});
      at += item.width + 1;
    }
    out.count.width = Math.max(0, out.switch.x - 12 - out.count.x);
    return out;
  }

  /** What is at a point: {id} of a button or a switch, or null. */
  hitAt(layout, x, y) {
    if (layout.back && inside(layout.back, x, y)) return 'back';
    if (layout.title && inside(layout.title, x, y)) return 'title';
    if (layout.more && inside(layout.more, x, y)) return 'more';
    for (const item of layout.switch.items) if (inside(item, x, y)) return item.id;
    return null;
  }

  paint(context, width, state, colors) {
    const layout = this.layout(width, state);
    fill(context, colors.surface, 0, 0, width, headerHeight);
    fill(context, colors.line, 0, headerHeight - 1, width, 1);
    const {middle} = layout;
    context.textAlign = 'left';
    if (layout.back) {
      const {back} = layout;
      context.fillStyle = this.hover === 'back' ? colors.hover : colors.chrome;
      roundRect(context, back.x, back.y, back.width, back.height, 5);
      context.fill();
      context.strokeStyle = colors.line;
      context.lineWidth = 1;
      roundRect(context, back.x + .5, back.y + .5, back.width - 1, back.height - 1, 4.5);
      context.stroke();
      drawIcon(context, 'left', back.x + 11, middle, colors.muted);
      type(context, 11);
      context.textAlign = 'left';
      text(context, this.hover === 'back' ? colors.text : colors.muted, back.label, back.x + 22, middle, back.labelWidth);
    }
    const {title} = layout;
    if (this.hover === 'title') {
      context.fillStyle = colors.hover;
      roundRect(context, title.x - 6, title.y, title.width + 8, title.height, 5);
      context.fill();
    }
    drawIcon(context, state.icon, title.x + 7, middle, colors.muted, 1.2, 0.95);
    type(context, 13, 700);
    context.textAlign = 'left';
    text(context, colors.text, state.name, title.x + 20, middle, Math.max(0, width - title.x - 40));
    if (state.narrow) drawIcon(context, 'down', title.x + 20 + title.nameWidth + 9, middle, colors.muted);
    if (state.count) {
      type(context, 12);
      text(context, colors.soft, state.count, layout.count.x, middle, layout.count.width);
    }
    const button = (box, icon, id) => {
      if (this.hover === id) {
        context.fillStyle = colors.hover;
        roundRect(context, box.x, box.y, box.width, box.height, 5);
        context.fill();
      }
      drawIcon(context, icon, box.x + box.width / 2, box.y + box.height / 2, this.hover === id ? colors.text : colors.muted, 1.3);
    };
    if (layout.more) button(layout.more, 'more', 'more');
    const box = layout.switch;
    context.fillStyle = colors.surface;
    roundRect(context, box.x, box.y, box.width, box.height, 6);
    context.fill();
    context.strokeStyle = colors.line;
    roundRect(context, box.x + .5, box.y + .5, box.width - 1, box.height - 1, 5.5);
    context.stroke();
    for (const item of box.items) {
      const selected = item.id === state.selected;
      if (selected) {
        context.fillStyle = colors.sel;
        roundRect(context, item.x, item.y, item.width, item.height, 4);
        context.fill();
      }
      type(context, 11);
      context.textAlign = 'center';
      const color = selected ? colors.selectedText : this.hover === item.id ? colors.text : colors.muted;
      text(context, color, item.label, item.x + item.width / 2, middle, item.width);
    }
    context.textAlign = 'left';
    return layout;
  }
}

/** A list of choices drawn over the page. */
export class Menu {
  constructor() {
    this.measure = createCanvas(1, 1).getContext('2d');
    this.items = null; // [{id, label, hint, selected}]
    this.kind = null;
    this.anchor = null; // {x, y, align: 'left' | 'right'}
    this.hover = -1;
    this.y = 0;
  }

  get open() {
    return this.items !== null;
  }

  show(kind, items, anchor) {
    this.kind = kind;
    this.items = items;
    this.anchor = anchor;
    this.hover = -1;
    this.y = 0;
  }

  close() {
    const was = this.open;
    this.items = null;
    this.kind = null;
    this.hover = -1;
    return was;
  }

  /** The box of the menu inside `area`, and the rows in it. */
  layout(area) {
    type(this.measure, 12);
    const widest = this.items.reduce((most, item) => Math.max(most, this.measure.measureText(item.label).width
      + (item.hint ? this.measure.measureText(item.hint).width + 18 : 0)), 0);
    const width = Math.min(area.width - 12, Math.max(224, Math.ceil(widest) + 38));
    const rows = this.items.length;
    const height = Math.min(area.height - 12, rows * 26 + 8);
    const x = this.anchor.align === 'right' ? this.anchor.x - width : this.anchor.x;
    const box = {x: Math.max(6, Math.min(x, area.width - width - 6)), y: this.anchor.y, width, height};
    box.height = Math.min(height, area.height - box.y - 6);
    return {box, rows: this.items.map((item, index) => ({...item, index, x: box.x + 4, y: box.y + 4 + index * 26 - this.y, width: width - 8, height: 26}))};
  }

  hitAt(area, x, y) {
    if (!this.open) return null;
    const {box, rows} = this.layout(area);
    if (!inside(box, x, y)) return null;
    return rows.find(row => y >= row.y && y < row.y + row.height && row.y >= box.y)?.id ?? null;
  }

  insideBox(area, x, y) {
    return this.open && inside(this.layout(area).box, x, y);
  }

  paint(context, area, colors) {
    if (!this.open) return;
    const {box, rows} = this.layout(area);
    context.save();
    context.shadowColor = 'rgba(0,0,0,.55)';
    context.shadowBlur = 24;
    context.shadowOffsetY = 8;
    context.fillStyle = colors.surface;
    roundRect(context, box.x, box.y, box.width, box.height, 8);
    context.fill();
    context.restore();
    context.strokeStyle = colors.line;
    context.lineWidth = 1;
    roundRect(context, box.x + .5, box.y + .5, box.width - 1, box.height - 1, 7.5);
    context.stroke();
    context.save();
    context.beginPath();
    context.rect(box.x, box.y + 2, box.width, box.height - 4);
    context.clip();
    for (const row of rows) {
      if (row.y + row.height < box.y || row.y > box.y + box.height) continue;
      const hovered = row.index === this.hover;
      if (hovered || row.selected) {
        context.fillStyle = hovered ? colors.hover : colors.sel;
        roundRect(context, row.x, row.y, row.width, row.height, 5);
        context.fill();
      }
      type(context, 12);
      context.textAlign = 'left';
      const selected = row.selected && !hovered;
      text(context, selected ? colors.selectedText : colors.text, row.label, row.x + 9, row.y + row.height / 2, row.width - 20 - (row.hint ? 70 : 0));
      if (row.hint) {
        context.textAlign = 'right';
        text(context, selected && colors.themed ? colors.selectedText : colors.faint, row.hint, row.x + row.width - 9, row.y + row.height / 2, 70);
        context.textAlign = 'left';
      }
    }
    context.restore();
  }

  /** The hovered row for a point; returns whether it changed. */
  move(area, x, y) {
    if (!this.open) return false;
    const {box, rows} = this.layout(area);
    const row = inside(box, x, y) ? rows.find(item => y >= item.y && y < item.y + item.height) : null;
    const next = row ? row.index : -1;
    const changed = next !== this.hover;
    this.hover = next;
    return changed;
  }

  wheel(area, dy) {
    const {box} = this.layout(area);
    const full = this.items.length * 26 + 8;
    const next = Math.max(0, Math.min(this.y - dy, Math.max(0, full - box.height)));
    const changed = next !== this.y;
    this.y = next;
    return changed;
  }
}
