// The navigator on the left: the file (its Overview), then the tables and the views as a tree. A table
// opens out into its columns with their types, and below them into what it points to, what points at
// it (each with its own icon), and its indexes and triggers. The arrow in front of a table opens it out without showing it.
import {clipText, fill, roundRect, text, type, withAlpha} from './chrome.mjs';
import {drawIcon} from './icons.mjs';
import {paintThumb, scrollbar, SIZE as barSize} from './scrollbar.mjs';
import {clamp, paintTip, sizeText, TipTimer, wheelDistance} from './ui.mjs';

export const navWidth = 236; // what it starts as; the divider on its right edge moves it
export const navMin = 180;
export const navMax = 480;
const itemHeight = 26;
const cardHeight = 44; // the file card at the top
const rowHeight = 22; // a column, a relation, an index
const ruleHeight = 9;
const toggleWidth = 30; // a press left of this on a table opens it out or closes it

export class Navigator {
  constructor() {
    this.y = 0;
    this.hover = undefined; // the id of the row under the pointer, undefined for none
    this.drag = null;
    this.file = {name: '', size: 0, version: ''};
    this.open = new Set(); // tables the user opened out
    this.auto = null; // the table shown opens out by itself, and closes again when another is shown
    this.flash = null; // {table, column}: the column just pressed
    // A name is never shortened with an ellipsis: it runs on to the edge of its room and is cut off
    // there, and resting the pointer on the row shows all of it. `over` is filled by paint with the
    // rows (by id) whose text is cut off.
    this.over = new Map();
    this.timer = new TipTimer(); // a press or the wheel hides the tip until the pointer is on another row
  }

  /** Milliseconds until a tip is due for the hovered row, undefined when none is waiting. */
  tipWait() {
    if (this.hover === undefined) {
      this.timer.leave();
      return undefined;
    }
    return this.timer.wait();
  }

  /** Makes a tip that is due show, and says whether that changed what is drawn. */
  tipTick() {
    return this.hover !== undefined && this.timer.tick();
  }

  /** The full text and the row it belongs to, while a tip is showing. */
  tip() {
    if (this.hover === undefined) this.timer.leave();
    return this.timer.showing ? this.over.get(this.hover) ?? null : null;
  }

  isOpen(name) {
    return this.open.has(name) || this.auto === name;
  }

  toggle(name) {
    if (this.isOpen(name)) {
      this.open.delete(name);
      if (this.auto === name) this.auto = null;
    } else this.open.add(name);
    return true;
  }

  /**
   * The rows of the tree. `entries` are {name, type, count, details()}, where details() gives
   * {columns: [{name, type, key, link}], to, by, indexes: [{name, columns}], triggers: [{name, when}]}.
   */
  plan(entries) {
    const items = [];
    let y = 12;
    items.push({kind: 'overview', id: 'overview', page: null, y, height: cardHeight});
    y += cardHeight + 8;
    for (const [title, type] of [['Tables', 'table'], ['Views', 'view']]) {
      const group = entries.filter(entry => entry.type === type);
      if (!group.length && type === 'view') continue;
      if (items.length > 1) y += 12;
      items.push({kind: 'heading', label: title, count: group.length, y, height: 16});
      y += 22;
      for (const entry of group) {
        const open = this.isOpen(entry.name);
        const row = {kind: 'table', id: `t:${entry.name}`, page: entry.name, type, count: entry.count, open, y, height: itemHeight};
        items.push(row);
        y += itemHeight;
        if (!open) continue;
        const top = y;
        const details = entry.details();
        for (const column of details.columns) {
          items.push({kind: 'column', id: `c:${entry.name}:${column.name}`, table: entry.name, column, y, height: rowHeight});
          y += rowHeight;
        }
        const extras = [
          ...details.to.map(target => ({kind: 'link', icon: 'refers', target})),
          ...details.by.map(target => ({kind: 'link', icon: 'referred', target})),
          ...details.indexes.map(index => ({kind: 'index', index})),
          ...details.triggers.map(trigger => ({kind: 'trigger', trigger})),
        ];
        if (extras.length) {
          items.push({kind: 'rule', y, height: ruleHeight});
          y += ruleHeight;
          extras.forEach((extra, index) => {
            items.push({...extra, id: `x:${entry.name}:${index}`, table: entry.name, y, height: rowHeight});
            y += rowHeight;
          });
        }
        row.guide = {y: top, height: y - top};
        y += 8;
      }
    }
    return {items, height: y + 12};
  }

  scroll(delta, size, entries) {
    const next = clamp(this.y + delta, Math.max(0, this.plan(entries).height - size.height));
    const changed = next !== this.y;
    this.y = next;
    if (changed) this.hideTip();
    return changed;
  }

  /** A press or the wheel hides the tip; it comes back when the pointer is on another row. */
  hideTip() {
    return this.timer.hide();
  }

  /** The row at a point, or null. A press on some rows does nothing: an index, a trigger. */
  at(x, y, size, entries) {
    if (x < 0 || x >= size.width || y < 0 || y >= size.height) return null;
    const content = y + this.y;
    const item = this.plan(entries).items.find(row => content >= row.y && content < row.y + row.height);
    return item && item.kind !== 'heading' && item.kind !== 'rule' ? item : null;
  }

  wheel(dy, size, entries) {
    return this.scroll(-wheelDistance(dy), size, entries);
  }

  /** Returns {redraw, page, column}: `page` is what was pressed (`null` for the Overview), `column` is {table, name}. */
  pointer({x, y, phase, button}, size, entries) {
    const plan = this.plan(entries);
    const bar = scrollbar(0, size.height, size.height, plan.height, this.y);
    if (phase === 'up') {
      const was = this.drag !== null;
      this.drag = null;
      return {redraw: was};
    }
    if (this.drag && phase === 'move') {
      return {redraw: this.scroll((y - bar.start - this.drag.grab) / (bar.travel || 1) * bar.range - this.y, size, entries)};
    }
    if (phase === 'move') {
      const id = this.at(x, y, size, entries)?.id;
      const changed = id !== this.hover;
      this.hover = id;
      // `over` was filled by the last paint, so it says whether the name of the row under the pointer is cut off.
      if (changed) this.timer.point(id !== undefined && this.over.has(id) ? id : undefined);
      return {redraw: changed};
    }
    if (phase !== 'down' || button !== 'primary') return {redraw: false};
    this.hideTip();
    if (bar.range && x >= size.width - barSize) {
      const relative = y - bar.start - bar.offset;
      this.drag = {grab: relative >= 0 && relative <= bar.thumb ? relative : bar.thumb / 2};
      this.scroll((y - bar.start - this.drag.grab) / (bar.travel || 1) * bar.range - this.y, size, entries);
      return {redraw: true};
    }
    const item = this.at(x, y, size, entries);
    if (!item) return {redraw: false};
    switch (item.kind) {
      case 'overview': return {redraw: false, page: null};
      case 'table': return x < toggleWidth ? {redraw: this.toggle(item.page)} : {redraw: false, page: item.page};
      case 'column': return {redraw: false, column: {table: item.table, name: item.column.name}};
      case 'link': return {redraw: false, page: item.target};
    }
    return {redraw: false};
  }

  /** `current` is the page shown: null for the Overview. */
  paint(context, size, entries, current, colors) {
    const {width, height} = size;
    const plan = this.plan(entries);
    this.y = clamp(this.y, Math.max(0, plan.height - height));
    context.save();
    context.beginPath();
    context.rect(0, 0, width, height);
    context.clip();
    fill(context, colors.chrome, 0, 0, width, height);
    fill(context, colors.line, width - 1, 0, 1, height);
    context.translate(0, -this.y);
    const right = width - 17;
    this.over.clear();
    // Draws a name cut off at the end of its room, and remembers the row when something is cut off.
    const name = (row, color, value, x, y, room, full = value) => {
      if (clipText(context, color, value, x, y, room) > room + 0.5) this.over.set(row.id, {text: String(full), y: row.y, height: row.height});
    };
    for (const row of plan.items) {
      if (row.y + row.height - this.y < 0 || row.y - this.y > height) continue;
      const middle = row.y + row.height / 2;
      const hovered = row.id !== undefined && row.id === this.hover;
      context.textAlign = 'left';
      switch (row.kind) {
        case 'heading':
          type(context, 10, 600);
          text(context, colors.faint, row.label.toUpperCase(), 16, middle, width - 70);
          context.textAlign = 'right';
          text(context, colors.faint, String(row.count), right, middle, 50);
          break;
        case 'overview': {
          const selected = current === null;
          if (selected || hovered) {
            context.fillStyle = selected ? colors.sel : colors.hover;
            roundRect(context, 8, row.y, width - 17, row.height, 6);
            context.fill();
          }
          const titleColor = selected ? colors.selectedText : colors.text;
          const detailColor = selected && colors.themed ? colors.selectedText : colors.faint;
          drawIcon(context, 'database', 26, middle, selected && colors.themed ? colors.selectedText : colors.soft, 1.3, 1.4);
          type(context, 12.5, 700);
          name(row, titleColor, this.file.name || 'SQLite', 44, middle - 7, width - 44 - 14);
          type(context, 10.5);
          text(context, detailColor, `${sizeText(this.file.size)}${this.file.version ? ' · SQLite ' + this.file.version.split('.')[0] : ''}`, 44, middle + 8, width - 60);
          break;
        }
        case 'table': {
          const selected = row.page === current;
          if (selected || hovered) {
            context.fillStyle = selected ? colors.sel : colors.hover;
            roundRect(context, 8, row.y, width - 17, row.height, 5);
            context.fill();
          }
          if (row.guide) fill(context, colors.line, 23, row.guide.y, 1, row.guide.height);
          const detailColor = selected && colors.themed ? colors.selectedText : colors.faint;
          drawIcon(context, row.open ? 'down' : 'right', 17, middle, detailColor, 1.2, 0.85);
          drawIcon(context, row.type, 35, middle, detailColor, 1.2, 0.95);
          // The count keeps its place at the right; the name runs up to it.
          type(context, 10.5);
          const countWidth = row.count ? context.measureText(row.count).width : 0;
          if (row.count) clipText(context, detailColor, row.count, right - countWidth, middle, countWidth + 1);
          type(context, 12, selected ? 600 : 400);
          name(row, selected ? colors.selectedText : hovered ? colors.text : colors.muted,
            row.page, 47, middle, right - 47 - (countWidth ? countWidth + 8 : 0));
          break;
        }
        case 'column': {
          const lit = this.flash?.table === row.table && this.flash.column === row.column.name;
          if (lit || hovered) {
            context.fillStyle = lit ? withAlpha(colors.accent, .16) : colors.hover;
            roundRect(context, 30, row.y, width - 39, row.height, 4);
            context.fill();
          }
          // A key for the primary key, an arrow for a column that points at another table.
          if (row.column.key) drawIcon(context, 'key', 41, middle, colors.soft, 1.1, 0.95);
          else if (row.column.link) drawIcon(context, 'pointer', 41, middle, colors.soft, 1.1, 0.95);
          const typeText = row.column.type ? row.column.type.toLowerCase() : '';
          type(context, 10.5);
          const typeWidth = Math.min(100, context.measureText(typeText).width);
          clipText(context, colors.faint, typeText, right - 4 - typeWidth, middle, typeWidth + 1);
          type(context, 11.5);
          name(row, lit ? colors.link : hovered ? colors.text : colors.muted, row.column.name, 52, middle,
            Math.max(0, right - 4 - typeWidth - 52 - 8), typeText ? `${row.column.name}  ${typeText}` : row.column.name);
          break;
        }
        case 'rule':
          fill(context, colors.line, 30, row.y + 4, width - 47, 1);
          break;
        case 'link': case 'index': case 'trigger': {
          // Only a relation can be pressed, so only it lights up.
          const pressable = row.kind === 'link';
          if (hovered && pressable) {
            context.fillStyle = colors.hover;
            roundRect(context, 30, row.y, width - 39, row.height, 4);
            context.fill();
          }
          if (pressable) {
            drawIcon(context, row.icon, 41, middle, hovered ? colors.soft : colors.faint, 1.1, 0.95);
            type(context, 11);
            name(row, hovered ? colors.link : colors.muted, row.target, 52, middle, right - 52);
          } else {
            const [icon, label, note] = row.kind === 'index' ? ['lines', row.index.name, row.index.columns.join(', ')] : ['bolt', row.trigger.name, row.trigger.when];
            drawIcon(context, icon, 41, middle, colors.faint, 1.1, 0.85);
            type(context, 11);
            const used = clipText(context, colors.soft, label, 52, middle, right - 52);
            const room = Math.max(0, right - 52 - used - 8);
            type(context, 10.5);
            const noteWidth = clipText(context, colors.faint, note, 52 + used + 8, middle, room);
            if (used > right - 52 || noteWidth > room + 0.5) this.over.set(row.id, {text: `${label}  ${note}`, y: row.y, height: row.height});
          }
          break;
        }
      }
    }
    context.restore();
    paintThumb(context, scrollbar(0, height, height, plan.height, this.y), true, width - 1, this.drag !== null, colors);
  }

  /** The tip for a cut-off name, drawn in the window's coordinates over whatever is there. `origin` is where the navigator is. */
  paintTip(context, origin, window, colors) {
    const tip = this.tip();
    if (!tip) return;
    const top = origin.y + tip.y - this.y;
    paintTip(context, tip.text, {x: origin.x + 30, top, bottom: top + tip.height}, window, colors);
  }
}
