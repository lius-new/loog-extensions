// The front page of a database file, as cards: one per table or view with its first rows and chips to
// the tables it points to or is referenced by. The biggest table comes first and the views last. It is
// drawn like the rest of the preview and scrolls; a press on a card or a chip opens that table. The
// facts of the file are two lines on top. This module also holds what the other pages ask about the
// tables: their counts, relations and the details the navigator opens out to.
import {createCanvas} from '@napi-rs/canvas';
import {clipText, fill, roundRect, text, type} from './chrome.mjs';
import {drawIcon} from './icons.mjs';
import {paintThumb, scrollbar, SIZE as barSize} from './scrollbar.mjs';
import {clamp, countText, number, paintTip, sizeText, TipTimer, wheelDistance} from './ui.mjs';

const pad = 18;
const gap = 12;
const minCard = 340;
const headHeight = 34;
const sampleRows = 3;
const bodyHeight = 4 + 22 + 2 + sampleRows * 21 + 6;
const footHeight = 38;
const cardHeight = headHeight + bodyHeight + footHeight;
const factsHeight = 36;
const chipHeight = 20;
const chipIcon = 12; // the width the icon of a chip takes
const maxColumns = 4;
const longText = 40; // a column with a longer text in its first rows is left out of a card
const autoCount = 5_000_000; // tables whose estimate is no more than this are counted without being asked

export class Overview {
  constructor(database, {name, size}) {
    this.database = database;
    this.name = name;
    this.fileSize = size;
    this.facts = database.facts();
    this.wal = database.hasWal();
    this.edges = database.edges();
    this.indexes = database.indexCount();
    this.entries = database.objects.map(({name: table, type}) => {
      const info = database.describe(table);
      const to = [...new Set(this.edges.filter(edge => edge.from === table).map(edge => edge.to))];
      const by = [...new Set(this.edges.filter(edge => edge.to === table).map(edge => edge.from))];
      return {name: table, type, columns: info.columns.length, to, by, estimate: database.estimate(table), count: null};
    });
    // Biggest first by the estimate, which does not change while the counts come in; views last.
    this.order = [...this.entries].sort((a, b) => (a.type === 'view') - (b.type === 'view')
      || (b.estimate ?? 0) - (a.estimate ?? 0) || a.name.localeCompare(b.name));
    this.measure = createCanvas(1, 1).getContext('2d');
    this.samples = new Map();
    this.y = 0;
    this.hover = null; // {kind: 'card' | 'chip', index, chip}
    this.drag = null;
    // A name on a card is cut off at the end of its room, not shortened with an ellipsis, and resting
    // the pointer on it shows all of it. `over` is filled by paint with what is cut off, in page coordinates.
    this.over = [];
    this.pointerAt = null; // the pointer in page coordinates
    this.timer = new TipTimer();
  }

  /** Draws text cut off at the end of its room and remembers it when something is cut off. */
  cut(context, color, value, x, y, room) {
    const label = String(value).replace(/\r\n|\r|\n/g, ' ↵ ').replace(/\t/g, ' ⇥ ');
    if (clipText(context, color, label, x, y, room) > room + 0.5) this.over.push({x, y: y - 10, width: Math.max(0, room), height: 20, text: label});
  }

  /** The cut-off text under a point of the page, or undefined. */
  overAt(x, y) {
    return this.over.find(item => x >= item.x && x < item.x + item.width && y >= item.y && y < item.y + item.height);
  }

  /** Where the pointer is, as a point of the page: starts the wait for a tip when it is on a new cut-off name. */
  look(x, y) {
    this.pointerAt = {x, y: y + this.y};
    const item = this.overAt(x, y + this.y);
    return this.timer.point(item ? `${item.x}:${item.y}` : undefined);
  }

  tipWait() {
    if (!this.hover) {
      this.timer.leave();
      return undefined;
    }
    return this.timer.wait();
  }

  tipTick() {
    return Boolean(this.hover) && this.timer.tick();
  }

  /** Draws the tip for the cut-off name under the pointer, in the window's coordinates. `origin` is where the page is. */
  paintTip(context, origin, window, colors) {
    if (!this.hover) this.timer.leave();
    const item = this.timer.showing && this.pointerAt ? this.overAt(this.pointerAt.x, this.pointerAt.y) : null;
    if (!item) return;
    const top = origin.y + item.y - this.y;
    paintTip(context, item.text, {x: origin.x + item.x, top, bottom: top + item.height}, window, colors);
  }

  entry(name) {
    return this.entries.find(item => item.name === name);
  }

  /** What the navigator opens a table out to: its columns, what it points to and is referenced by, indexes, triggers. */
  details(name) {
    const entry = this.entry(name);
    entry.detail ??= (() => {
      const linked = new Set(this.edges.filter(edge => edge.from === name).flatMap(edge => edge.columns));
      return {
        columns: this.database.describe(name).columns.map(column => ({name: column.name, type: column.type, key: column.key > 0, link: linked.has(column.name)})),
        to: entry.to.filter(other => other !== name),
        by: entry.by.filter(other => other !== name),
        indexes: this.database.indexes(name).filter(index => !index.automatic),
        triggers: this.database.triggers(name),
      };
    })();
    return entry.detail;
  }

  /** The tables that are counted in the background: not the very large ones, which are counted when opened. */
  get pending() {
    return this.entries.filter(entry => entry.type === 'table' && entry.count === null && (entry.estimate ?? 0) <= autoCount).length;
  }

  /** Counts the rows of the next table. A count reads the whole table, so one is done between redraws. */
  countNext() {
    const entry = this.entries.find(item => item.type === 'table' && item.count === null && (item.estimate ?? 0) <= autoCount);
    if (!entry) return false;
    try {
      entry.count = this.database.count(entry.name);
    } catch {
      entry.count = -1;
    }
    return true;
  }

  /** A table that has been read whole says how many rows it has. */
  setCount(name, count) {
    const entry = this.entry(name);
    if (entry && entry.count === null) entry.count = count;
  }

  /** `30`, or `≈2.2M` while the table has not been counted; views have no count. */
  rowsText(entry) {
    if (entry.type === 'view') return '';
    if (entry.count !== null && entry.count >= 0) return countText(entry.count, true);
    return countText(entry.estimate, false);
  }

  totals() {
    const tables = this.entries.filter(entry => entry.type === 'table');
    const exact = tables.every(entry => entry.count !== null && entry.count >= 0);
    const total = tables.reduce((sum, entry) => sum + Math.max(0, entry.count ?? entry.estimate ?? 0), 0);
    return countText(total, exact);
  }

  /** The first rows of a table for its card, and the columns that are shown: at most four, no blobs, no long texts. */
  sample(name) {
    let sample = this.samples.get(name);
    if (sample) return sample;
    const read = this.database.sample(name, sampleRows);
    const shown = [];
    read.columns.forEach((column, index) => {
      const blob = read.kinds.length ? read.kinds.every(kinds => kinds[index] === 'blob') : /blob/i.test(column.type ?? '');
      const long = read.rows.some(row => row[index].length > longText);
      if (!blob && !long && shown.length < maxColumns) shown.push(index);
    });
    if (!shown.length && read.columns.length) shown.push(0);
    sample = {heads: shown.map(index => read.columns[index].name), rows: read.rows.map((row, at) => shown.map(index => ({text: row[index], kind: read.kinds[at][index]})))};
    this.samples.set(name, sample);
    return sample;
  }

  // ---- layout: where everything is for a width, from the top of the content ----

  /** The chips of a card: {icon, target} for every other table it points to or is referenced by. */
  chipsOf(entry) {
    if (entry.type === 'view') return [];
    return [...entry.to.filter(other => other !== entry.name).map(target => ({icon: 'refers', target})),
      ...entry.by.filter(other => other !== entry.name).map(target => ({icon: 'referred', target}))];
  }

  chipWidth(chip) {
    type(this.measure, 11);
    return Math.ceil(chipIcon + 6 + this.measure.measureText(chip.target).width) + 16;
  }

  plan(width) {
    const inner = Math.max(0, width - pad * 2);
    const perRow = Math.max(1, Math.floor((inner + gap) / (minCard + gap)));
    const cardWidth = Math.max(0, (inner - (perRow - 1) * gap) / perRow);
    const top = pad + factsHeight + 14;
    const cards = this.order.map((entry, index) => {
      const x = pad + (index % perRow) * (cardWidth + gap);
      const y = top + Math.floor(index / perRow) * (cardHeight + gap);
      // The chips of the footer: as many as fit on one line, and a count of those that do not.
      const chips = [];
      const all = this.chipsOf(entry);
      let at = x + 12;
      const limit = x + cardWidth - 12;
      for (let position = 0; position < all.length; position++) {
        const chipWidth = this.chipWidth(all[position]);
        const rest = all.length - position;
        const moreWidth = 34;
        if (at + chipWidth > limit - (rest > 1 ? moreWidth : 0)) {
          if (rest > 0 && at + moreWidth <= limit) chips.push({more: rest, x: at, y: y + headHeight + bodyHeight + (footHeight - chipHeight) / 2, width: moreWidth, height: chipHeight});
          break;
        }
        chips.push({...all[position], x: at, y: y + headHeight + bodyHeight + (footHeight - chipHeight) / 2, width: chipWidth, height: chipHeight});
        at += chipWidth + 6;
      }
      return {entry, index, x, y, width: cardWidth, height: cardHeight, chips};
    });
    const rows = Math.ceil(cards.length / perRow);
    return {height: top + rows * (cardHeight + gap) - (rows ? gap : 0) + pad + 8, cards, inner, perRow};
  }

  bars(size, plan = this.plan(size.width)) {
    return scrollbar(0, size.height, size.height, plan.height, this.y);
  }

  scroll(dy, size) {
    const plan = this.plan(size.width);
    const next = clamp(this.y + dy, Math.max(0, plan.height - size.height));
    const changed = next !== this.y;
    this.y = next;
    if (changed) this.timer.hide();
    return changed;
  }

  /** What is under a point: a chip or a card, or null. */
  at(x, y, size) {
    if (x >= size.width - barSize || y < 0 || y >= size.height) return null;
    const plan = this.plan(size.width);
    const content = y + this.y;
    for (const card of plan.cards) {
      if (content < card.y || content >= card.y + card.height || x < card.x || x >= card.x + card.width) continue;
      const chip = card.chips.findIndex(item => !item.more && x >= item.x && x < item.x + item.width && content >= item.y && content < item.y + item.height);
      if (chip >= 0) return {kind: 'chip', index: card.index, chip, table: card.chips[chip].target};
      return {kind: 'card', index: card.index, chip: -1, table: card.entry.name};
    }
    return null;
  }

  // ---- events ----

  handle(event, size) {
    if (event.kind === 'wheel' && Number.isFinite(event.y)) return this.scroll(-wheelDistance(event.y), size);
    if (event.kind === 'key' && !event.alt && !event.ctrl && !event.meta) {
      const step = 40;
      const page = Math.max(step, size.height - step);
      switch (event.key) {
        case 'ArrowUp': return this.scroll(-step, size);
        case 'ArrowDown': return this.scroll(step, size);
        case 'PageUp': return this.scroll(-page, size);
        case 'PageDown': return this.scroll(page, size);
        case 'Home': return this.scroll(-Infinity, size);
        case 'End': return this.scroll(Infinity, size);
      }
    }
    return false;
  }

  /** Returns {redraw, open}: `open` is a table to show. */
  pointer({x, y, phase, button}, size) {
    const plan = this.plan(size.width);
    const bar = this.bars(size, plan);
    if (phase === 'up') {
      const was = this.drag !== null;
      this.drag = null;
      return {redraw: was};
    }
    if (this.drag && phase === 'move') {
      const offset = (y - bar.start - this.drag.grab) / (bar.travel || 1) * bar.range;
      return {redraw: this.scroll(offset - this.y, size)};
    }
    if (phase === 'move') {
      const next = this.at(x, y, size);
      const changed = next?.kind !== this.hover?.kind || next?.index !== this.hover?.index || next?.chip !== this.hover?.chip;
      this.hover = next;
      const tipGone = this.look(x, y);
      return {redraw: changed || tipGone};
    }
    if (phase !== 'down' || button !== 'primary') return {redraw: false};
    this.timer.hide();
    if (bar.range && x >= size.width - barSize) {
      const relative = y - bar.start - bar.offset;
      this.drag = {grab: relative >= 0 && relative <= bar.thumb ? relative : bar.thumb / 2};
      const offset = (y - bar.start - this.drag.grab) / (bar.travel || 1) * bar.range;
      this.scroll(offset - this.y, size);
      return {redraw: true};
    }
    return {redraw: false, open: this.at(x, y, size)?.table};
  }

  // ---- drawing ----

  paintCard(context, card, colors) {
    const {entry, x, y, width, height} = card;
    const hovered = this.hover?.index === card.index;
    const sample = this.sample(entry.name);
    const view = entry.type === 'view';
    context.fillStyle = colors.surface;
    roundRect(context, x, y, width, height, 8);
    context.fill();
    context.save();
    roundRect(context, x + .5, y + .5, width - 1, height - 1, 7.5);
    context.clip();
    fill(context, colors.chrome, x, y, width, headHeight);
    fill(context, colors.line, x, y + headHeight - 1, width, 1);
    fill(context, colors.line, x, y + headHeight + bodyHeight, width, 1);
    context.restore();
    context.strokeStyle = hovered ? colors.hoverBorder : colors.line;
    context.lineWidth = 1;
    if (view) context.setLineDash([4, 3]);
    roundRect(context, x + .5, y + .5, width - 1, height - 1, 7.5);
    context.stroke();
    context.setLineDash([]);
    // The head: its name, and how many rows it has.
    const middle = y + headHeight / 2;
    drawIcon(context, entry.type, x + 20, middle, colors.faint, 1.2, 0.95);
    const rows = this.rowsText(entry);
    const label = view ? 'view' : rows ? `${rows} rows` : '';
    type(context, 11);
    context.textAlign = 'right';
    const labelWidth = Math.min(110, context.measureText(label).width);
    text(context, colors.soft, label, x + width - 12, middle, labelWidth);
    type(context, 12, 700);
    context.textAlign = 'left';
    this.cut(context, colors.text, entry.name, x + 34, middle, Math.max(0, width - 34 - 12 - labelWidth - 8));
    // The body: the names of the columns, and the first rows.
    const columns = Math.max(1, sample.heads.length);
    const inner = width - 24;
    const cell = (inner - (columns - 1) * gap) / columns;
    const cellX = index => x + 12 + index * (cell + gap);
    const headY = y + headHeight + 4 + 11;
    type(context, 10.5);
    sample.heads.forEach((head, index) => this.cut(context, colors.faint, head, cellX(index), headY, cell));
    fill(context, colors.line, x + 12, y + headHeight + 4 + 22, inner, 1);
    type(context, 11);
    sample.rows.forEach((row, at) => {
      const rowY = y + headHeight + 4 + 22 + 2 + at * 21 + 10.5;
      row.forEach((value, index) => {
        const faint = value.kind === 'null' || value.kind === 'blob';
        this.cut(context, faint ? colors.faint : colors.muted, value.text, cellX(index), rowY, cell);
      });
    });
    if (!sample.rows.length) text(context, colors.faint, this.database.describe(entry.name).columns.length ? 'No rows' : 'No columns', x + 12, y + headHeight + 4 + 22 + 2 + 10.5, inner);
    // The foot: the tables it points to or is referenced by.
    const footMiddle = y + headHeight + bodyHeight + footHeight / 2;
    if (view) {
      type(context, 11);
      text(context, colors.faint, 'Its rows are computed from other tables', x + 12, footMiddle, inner);
    } else if (!card.chips.length) {
      type(context, 11);
      text(context, colors.faint, 'No relationships', x + 12, footMiddle, inner);
    }
    card.chips.forEach((chip, index) => {
      const lit = this.hover?.kind === 'chip' && this.hover.index === card.index && this.hover.chip === index;
      if (lit) fill(context, colors.hover, chip.x, chip.y, chip.width, chip.height);
      context.strokeStyle = lit ? colors.hoverBorder : colors.line;
      roundRect(context, chip.x + .5, chip.y + .5, chip.width - 1, chip.height - 1, 10);
      context.stroke();
      type(context, 11);
      context.textAlign = 'left';
      if (chip.more) {
        text(context, colors.faint, `+${chip.more}`, chip.x + 8, chip.y + chip.height / 2, chip.width - 12);
        return;
      }
      drawIcon(context, chip.icon, chip.x + 8 + chipIcon / 2, chip.y + chip.height / 2, lit ? colors.soft : colors.faint, 1.2, 0.95);
      text(context, lit ? colors.text : colors.muted, chip.target, chip.x + 8 + chipIcon + 6, chip.y + chip.height / 2, chip.width - 16 - chipIcon - 6);
    });
  }

  paint(context, size, colors) {
    const {width, height} = size;
    const plan = this.plan(width);
    this.y = clamp(this.y, Math.max(0, plan.height - height));
    fill(context, colors.surface, 0, 0, width, height);
    context.save();
    context.beginPath();
    context.rect(0, 0, width, height);
    context.clip();
    context.translate(0, -this.y);
    context.textAlign = 'left';
    this.over = [];
    type(context, 11);
    const tables = this.entries.filter(entry => entry.type === 'table').length;
    const views = this.entries.length - tables;
    const {pageSize, encoding, journal, version} = this.facts;
    text(context, colors.soft,
      `${number(tables)} tables · ${number(views)} ${views === 1 ? 'view' : 'views'} · ${number(this.edges.length)} relationships · ${number(this.indexes)} indexes · ${this.totals()} rows`,
      pad, pad + 8, width - pad * 2);
    text(context, colors.soft,
      `${sizeText(this.fileSize)} · SQLite ${version} · ${encoding} · page size ${pageSize} · journal mode ${journal} · ${this.wal ? 'write-ahead log present' : 'no write-ahead log'}`,
      pad, pad + 26, width - pad * 2);
    for (const card of plan.cards) {
      if (card.y + card.height - this.y < 0 || card.y - this.y > height) continue;
      this.paintCard(context, card, colors);
    }
    context.restore();
    paintThumb(context, this.bars(size, plan), true, width, this.drag !== null, colors);
  }
}
