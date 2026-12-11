// The record panel: one row in full, the rows it points to, and the rows that point to it. It is
// drawn beside the table. A click on a value that is a foreign key, or on a row that refers to this
// one, shows that record in the panel; Back returns. The panel keeps the trail it has followed.
import {createCanvas} from '@napi-rs/canvas';
import {wrapLines} from './cell-peek.mjs';
import {fill, text, type, withAlpha} from './chrome.mjs';
import {quote} from './database.mjs';
import {drawIcon} from './icons.mjs';
import {paintThumb, scrollbar, SIZE as barSize} from './scrollbar.mjs';
import {clamp, number, paintBox, paintButton, paintHeading, wheelDistance} from './ui.mjs';

const header = 46;
const pad = 14;
const lineHeight = 17;
const fieldLines = 10; // lines of one value the panel shows
const lookupRows = 50_000; // tables up to this size are searched without being asked to
const referrerRows = 5;

/** A value as SQL text, for a filter that finds the rows a record is referred to by. */
function literal(value, kind) {
  return kind === 'integer' || kind === 'real' ? value : `'${value.replaceAll("'", "''")}'`;
}

/** JSON text laid out in lines, or null when the text is not JSON. */
function prettyJson(value) {
  if (!/^\s*[{[]/.test(value)) return null;
  try {
    return JSON.stringify(JSON.parse(value), null, 2);
  } catch {
    return null;
  }
}

export class RecordPanel {
  constructor(database) {
    this.database = database;
    this.measure = createCanvas(1, 1).getContext('2d');
    this.trail = [];
    this.y = 0;
    this.version = 0;
    this.cache = null;
    this.hover = null; // {zone: 'header' | 'body', index}
    this.drag = null;
  }

  get entry() {
    return this.trail.at(-1) ?? null;
  }

  get depth() {
    return this.trail.length;
  }

  // ---- what is shown ----

  /** Whether looking a row up through this column answers at once, because of an index or a small table. */
  quick(table, column) {
    return this.database.describe(table).indexed.has(column) || (this.database.estimate(table) ?? 0) <= lookupRows;
  }

  /** Starts the trail again at one record. `extra` says where it came from: {row, grid}. */
  open(table, record, extra = {}) {
    this.trail = [this.build(table, record, extra)];
    this.reset();
  }

  push(table, record) {
    this.trail.push(this.build(table, record));
    this.reset();
  }

  back() {
    if (this.trail.length < 2) return false;
    this.trail.pop();
    this.reset();
    return true;
  }

  reset() {
    this.y = 0;
    this.hover = null;
    this.changed();
  }

  changed() {
    this.version++;
    this.cache = null;
  }

  build(table, record, extra = {}) {
    const {database} = this;
    const info = database.describe(table);
    const at = name => info.columns.findIndex(column => column.name === name);
    const edges = database.edges();
    const outgoing = edges.filter(edge => edge.from === table).map(edge => {
      const values = edge.columns.map(name => record.values[at(name)]);
      const kinds = edge.columns.map(name => record.kinds[at(name)]);
      return this.resolve({edge, values, kinds});
    });
    const incoming = edges.filter(edge => edge.to === table).map(edge => this.refer({edge}, record));
    return {table, record, label: database.label(table, record), title: database.title(table, record), outgoing, incoming, ...extra};
  }

  /** The record a foreign key points to, unless the lookup is left until it is asked for. */
  resolve(link, force = false) {
    const {edge, values, kinds} = link;
    if (kinds.includes('null')) return {...link, state: 'null'};
    if (!force && !this.quick(edge.to, edge.toColumns[0])) return {...link, state: 'pending'};
    const found = this.database.find(edge.to, edge.toColumns, values);
    return found
      ? {...link, state: 'found', target: found, name: this.database.title(edge.to, found)}
      : {...link, state: 'missing'};
  }

  /** The rows of another table that point to a record; not looked up at once in a big table without an index. */
  refer(incoming, record, force = false, count = false) {
    const {edge} = incoming;
    if (!force && !this.quick(edge.from, edge.columns[0])) return {...incoming, lookup: null};
    return {...incoming, lookup: this.database.referrers(edge, record, {count, rows: referrerRows})};
  }

  // ---- layout ----

  /** Everything the panel draws, by position, for a width. Hits are the places a press does something. */
  layout(width, height) {
    const key = `${this.version}:${width}`;
    if (this.cache?.key !== key) this.cache = this.compute(width, key);
    const body = Math.max(0, height - header);
    this.y = clamp(this.y, Math.max(0, this.cache.height - body));
    return this.cache;
  }

  /** The buttons of the bar at the top, from the right. */
  bar(width) {
    const close = {x: width - 34, y: 10, width: 26, height: 26, action: {type: 'close'}};
    type(this.measure, 11);
    const showWidth = Math.ceil(this.measure.measureText('Show in table').width) + 20;
    const show = {x: close.x - 6 - showWidth, y: 11, width: showWidth, height: 24, action: {type: 'show'}};
    const back = this.depth > 1 ? {x: 8, y: 10, width: 26, height: 26, action: {type: 'back'}} : null;
    return {close, show, back, titleX: back ? 40 : pad};
  }

  compute(width, key) {
    const entry = this.entry;
    const inner = Math.max(40, width - pad * 2 - 6);
    const items = [];
    const hits = [];
    const add = (item, target) => {
      items.push(item);
      if (target) hits.push({x: item.x ?? 0, y: item.y, width: item.width ?? width, height: item.height, target, item});
    };
    let y = 12;
    const info = this.database.describe(entry.table);
    info.columns.forEach((column, index) => {
      const link = entry.outgoing.find(item => item.edge.columns.includes(column.name));
      const kind = entry.record.kinds[index];
      const value = entry.record.values[index];
      const json = kind === 'text' ? prettyJson(value) : null;
      let lines = kind === 'null' || kind === 'blob' ? [value] : wrapLines(this.measure, json ?? value, json ? inner - 20 : inner, 12);
      if (lines.length > fieldLines + (json ? 2 : 0)) lines = [...lines.slice(0, fieldLines - 1), lines[fieldLines - 1] + '…'];
      const linked = link && link.state !== 'null';
      const state = link?.state;
      const action = state === 'found' ? {type: 'follow', link} : state === 'pending' ? {type: 'resolve', link} : null;
      const valueHeight = json ? lines.length * lineHeight + 16 : lines.length * lineHeight;
      // A foreign key shows what it points to on one line; the number is the value it holds.
      const target = linked ? (state === 'found' ? {table: link.edge.to, name: link.name}
        : {table: link.edge.to, name: state === 'missing' ? 'no such row' : 'look up'}) : null;
      const height = 15 + 3 + (target ? lineHeight + 2 : 0) + (target && !json ? 0 : 0) + (target ? 0 : valueHeight) + 12;
      add({type: 'field', y, height, name: column.name, key: column.key > 0,
        lines, kind, json: Boolean(json), target, state, value, valueHeight: target ? 0 : valueHeight}, action);
      y += height;
    });
    if (entry.incoming.length) {
      y += 4;
      add({type: 'heading', y, height: 16, label: 'Referenced by'});
      y += 22;
      entry.incoming.forEach((incoming, position) => {
        const {edge, lookup} = incoming;
        const card = {type: 'card', y, edge, lookup, position, rows: [], height: 30};
        const count = lookup ? (lookup.count === null ? `${lookup.rows.length}+` : number(lookup.count)) : '?';
        card.count = count;
        let at = 30;
        if (!lookup) {
          card.note = 'Not looked up: the table is large and the column has no index.';
          card.noteY = at;
          at += 28;
          card.lookupButton = {x: 10, y: at + 2, width: 84, height: 24};
          hits.push({x: pad + 10, y: y + at + 2, width: 84, height: 24, target: {type: 'lookup', position}, item: card, part: 'lookup'});
          at += 32;
        } else if (!lookup.rows.length) {
          card.note = 'Nothing points here.';
          card.noteY = at;
          at += 32;
        } else {
          for (const [index, row] of lookup.rows.entries()) {
            card.rows.push({y: at, label: this.database.label(edge.from, row), detail: this.database.detail(edge.from, row)});
            hits.push({x: pad, y: y + at, width: width - pad * 2, height: 28, target: {type: 'refer', position, index}, item: card, part: `row${index}`});
            at += 28;
          }
          if (lookup.count === null || lookup.count > lookup.rows.length) {
            card.all = {y: at, label: lookup.count === null ? 'All →' : `All ${number(lookup.count)} →`};
            hits.push({x: pad, y: y + at, width: width - pad * 2, height: 28, target: {type: 'all', position}, item: card, part: 'all'});
            if (lookup.count === null) {
              card.countButton = true;
              hits.push({x: width - pad - 64, y: y + at, width: 64, height: 28, target: {type: 'count', position}, item: card, part: 'count'});
            }
            at += 28;
          }
        }
        card.height = at;
        items.push(card);
        y += at + 10;
      });
    }
    return {key, items, hits, height: y + 14, inner, bar: this.bar(width)};
  }

  // ---- events ----

  /** Moves the body by `delta` px; `rect` is where the panel is on screen: {x, y, width, height}. */
  scroll(delta, rect) {
    const layout = this.layout(rect.width, rect.height);
    const next = clamp(this.y + delta, Math.max(0, layout.height - Math.max(0, rect.height - header)));
    const changed = next !== this.y;
    this.y = next;
    return changed;
  }

  /** What is under a screen position: {zone, index} of a hit, or null. A part inside a block wins over the block. */
  hitAt(x, y, rect) {
    const localX = x - rect.x;
    const localY = y - rect.y;
    const layout = this.layout(rect.width, rect.height);
    if (localY < header) {
      const buttons = [layout.bar.back, layout.bar.show, layout.bar.close];
      const index = buttons.findIndex(button => button && localX >= button.x && localX < button.x + button.width
        && localY >= button.y && localY < button.y + button.height);
      if (index >= 0) return {zone: 'bar', button: buttons[index]};
      // The title is part of Back when there is a trail to go back along.
      return layout.bar.back && localX < layout.bar.show.x ? {zone: 'bar', button: layout.bar.back} : null;
    }
    const content = localY - header + this.y;
    let found = -1;
    layout.hits.forEach((hit, index) => {
      if (content >= hit.y && content < hit.y + hit.height && localX >= hit.x && localX < hit.x + hit.width) found = index;
    });
    return found >= 0 ? {zone: 'body', index: found, hit: layout.hits[found]} : null;
  }

  wheel(dy, rect) {
    return this.scroll(-wheelDistance(dy), rect);
  }

  /**
   * Returns {redraw, action}. An action is for the view: {type: 'close'}, {type: 'show', entry} or
   * {type: 'filter', table, filter}. The rest the panel does itself.
   */
  pointer({x, y, phase, button}, rect) {
    const layout = this.layout(rect.width, rect.height);
    const body = Math.max(0, rect.height - header);
    const bar = scrollbar(header, body, body, layout.height, this.y);
    const localX = x - rect.x;
    const localY = y - rect.y;
    if (phase === 'up') {
      const was = this.drag !== null;
      this.drag = null;
      return {redraw: was};
    }
    if (this.drag && phase === 'move') {
      const offset = (localY - bar.start - this.drag.grab) / (bar.travel || 1) * bar.range;
      return {redraw: this.scroll(offset - this.y, rect)};
    }
    if (phase === 'move') {
      const over = localX < rect.width - barSize || localY < header ? this.hitAt(x, y, rect) : null;
      const key = over ? (over.zone === 'bar' ? `bar${over.button.action.type}` : `body${over.index}`) : null;
      const before = this.hover;
      this.hover = key;
      return {redraw: key !== before};
    }
    if (phase !== 'down' || button !== 'primary') return {redraw: false};
    if (localY >= header && bar.range && localX >= rect.width - barSize) {
      const relative = localY - bar.start - bar.offset;
      this.drag = {grab: relative >= 0 && relative <= bar.thumb ? relative : bar.thumb / 2};
      const offset = (localY - bar.start - this.drag.grab) / (bar.travel || 1) * bar.range;
      this.scroll(offset - this.y, rect);
      return {redraw: true};
    }
    const over = this.hitAt(x, y, rect);
    if (!over) return {redraw: false};
    return this.perform(over.zone === 'bar' ? over.button.action : over.hit.target);
  }

  perform(action) {
    const entry = this.entry;
    switch (action.type) {
      case 'close':
        return {redraw: false, action: {type: 'close'}};
      case 'back':
        return {redraw: this.back()};
      case 'show':
        return {redraw: false, action: {type: 'show', entry}};
      case 'follow':
        this.push(action.link.edge.to, action.link.target);
        return {redraw: true};
      case 'resolve': {
        const at = entry.outgoing.findIndex(item => item.edge === action.link.edge);
        entry.outgoing[at] = this.resolve(entry.outgoing[at], true);
        this.changed();
        return {redraw: true};
      }
      case 'lookup':
      case 'count': {
        const incoming = entry.incoming[action.position];
        entry.incoming[action.position] = this.refer(incoming, entry.record, true, action.type === 'count');
        this.changed();
        return {redraw: true};
      }
      case 'refer': {
        const {edge, lookup} = entry.incoming[action.position];
        this.push(edge.from, lookup.rows[action.index]);
        return {redraw: true};
      }
      case 'all': {
        const {edge, lookup} = entry.incoming[action.position];
        const info = this.database.describe(edge.to);
        const kinds = edge.toColumns.map(name => entry.record.kinds[info.columns.findIndex(column => column.name === name)]);
        const filter = edge.columns.map((name, index) => `${quote(name)} = ${literal(lookup.values[index], kinds[index])}`).join(' AND ');
        return {redraw: false, action: {type: 'filter', table: edge.from, filter}};
      }
    }
    return {redraw: false};
  }

  // ---- drawing ----

  /** Paints into `context` with the panel's top-left at `rect`. */
  paint(context, rect, colors) {
    const {x, y: top, width, height} = rect;
    const layout = this.layout(width, height);
    const body = Math.max(0, height - header);
    const entry = this.entry;
    context.save();
    context.translate(x, top);
    context.beginPath();
    context.rect(0, 0, width, height);
    context.clip();
    fill(context, colors.chrome, 0, 0, width, height);
    fill(context, colors.line, 0, 0, 1, height);
    fill(context, colors.line, 0, header - 1, width, 1);
    // The bar at the top: Back, the table and the title of the record, Show in table, Close.
    const {back, show, close, titleX} = layout.bar;
    const hoverBar = name => this.hover === `bar${name}`;
    if (back) {
      if (hoverBar('back')) fill(context, colors.hover, 1, 0, show.x - 8, header - 1);
      drawIcon(context, 'left', back.x + 13, back.y + 13, colors.text);
    }
    context.textAlign = 'left';
    type(context, 10);
    text(context, colors.faint, entry.table, titleX, 16, show.x - titleX - 8);
    type(context, 13, 700);
    text(context, colors.text, entry.title, titleX, 32, show.x - titleX - 8);
    paintButton(context, show, 'Show in table', hoverBar('show'), colors);
    if (hoverBar('close')) fill(context, colors.hover, close.x, close.y, close.width, close.height);
    drawIcon(context, 'close', close.x + 13, close.y + 13, colors.muted);
    // The body
    context.save();
    context.beginPath();
    context.rect(1, header, width - 1, body);
    context.clip();
    context.translate(0, header - this.y);
    context.textAlign = 'left';
    for (const item of layout.items) {
      if (item.y + item.height - this.y < 0 || item.y - this.y > body) continue;
      this.paintItem(context, item, width, layout, colors);
    }
    context.restore();
    paintThumb(context, scrollbar(header, body, body, layout.height, this.y), true, width, this.drag !== null, colors);
    context.restore();
  }

  hovered(item, part) {
    const key = this.hover;
    if (!key?.startsWith('body')) return false;
    const hit = this.cache?.hits[Number(key.slice(4))];
    return hit?.item === item && (part === undefined || hit.part === part);
  }

  paintItem(context, item, width, layout, colors) {
    const inner = layout.inner;
    context.textAlign = 'left';
    switch (item.type) {
      case 'heading':
        paintHeading(context, item.label, pad, item.y + 8, inner, colors);
        break;
      case 'field': {
        if (item.target && this.hovered(item)) fill(context, colors.hover, 1, item.y - 2, width - 1, item.height - 6);
        type(context, 11);
        text(context, colors.soft, item.name, pad, item.y + 8, inner - 90);
        const used = context.measureText(item.name).width;
        type(context, 10);
        let at = pad + used + 6;
        if (item.key) {
          text(context, colors.faint, 'PK', at, item.y + 8, 30);
          at += context.measureText('PK').width + 6;
        }
        const valueY = item.y + 18;
        if (item.target) {
          type(context, 11);
          text(context, colors.soft, item.target.table, pad, valueY + lineHeight / 2, 120);
          const prefix = context.measureText(item.target.table).width + 6;
          type(context, 12);
          const color = item.state === 'missing' ? colors.error : colors.link;
          text(context, color, item.target.name, pad + prefix, valueY + lineHeight / 2, Math.max(0, inner - prefix - 56));
          const nameWidth = Math.min(context.measureText(item.target.name).width, Math.max(0, inner - prefix - 56));
          if (item.state === 'found') fill(context, withAlpha(colors.link, .3), pad + prefix, valueY + lineHeight / 2 + 7, nameWidth, 1);
          type(context, 11);
          text(context, colors.soft, `#${item.value}`, pad + prefix + nameWidth + 6, valueY + lineHeight / 2, 50);
        } else if (item.json) {
          paintBox(context, {x: pad, y: valueY, width: inner, height: item.valueHeight}, colors.surface, colors.line, 6);
          type(context, 11.5);
          item.lines.forEach((line, index) => text(context, colors.text, line, pad + 10, valueY + 8 + index * lineHeight + lineHeight / 2, inner - 20));
        } else {
          type(context, 12);
          const color = item.kind === 'null' || item.kind === 'blob' ? colors.faint : colors.text;
          item.lines.forEach((line, index) => text(context, color, line, pad, valueY + index * lineHeight + lineHeight / 2, inner));
        }
        break;
      }
      case 'card': {
        const box = {x: pad, y: item.y, width: width - pad * 2, height: item.height};
        paintBox(context, box, colors.surface, colors.line);
        type(context, 12);
        context.textAlign = 'left';
        drawIcon(context, 'table', pad + 16, item.y + 15, colors.soft, 1.2, 0.9);
        type(context, 12);
        text(context, colors.text, item.edge.from, pad + 30, item.y + 15, inner - 80);
        const used = context.measureText(item.edge.from).width;
        type(context, 11);
        text(context, colors.faint, item.edge.columns.join(', '), pad + 30 + used + 6, item.y + 15, Math.max(0, inner - 80 - used));
        context.textAlign = 'right';
        text(context, colors.soft, item.count, width - pad - 10, item.y + 15, 50);
        context.textAlign = 'left';
        fill(context, colors.line, pad, item.y + 30, width - pad * 2, 1);
        if (item.note) {
          type(context, 11);
          text(context, colors.faint, item.note, pad + 10, item.y + item.noteY + 14, inner - 16);
        }
        if (item.lookupButton) {
          const button = {x: pad + item.lookupButton.x, y: item.y + item.lookupButton.y, width: item.lookupButton.width, height: item.lookupButton.height};
          paintButton(context, button, 'Look up', this.hovered(item, 'lookup'), colors);
        }
        item.rows.forEach((row, index) => {
          const hovered = this.hovered(item, `row${index}`);
          if (hovered) fill(context, colors.hover, pad + 1, item.y + row.y, width - pad * 2 - 2, 28);
          fill(context, colors.hover, pad + 1, item.y + row.y + 27, width - pad * 2 - 2, 1);
          type(context, 12);
          const labelWidth = Math.min(context.measureText(row.label).width, inner * 0.62);
          text(context, colors.text, row.label, pad + 10, item.y + row.y + 14, labelWidth);
          type(context, 11);
          context.textAlign = 'right';
          text(context, colors.soft, row.detail, width - pad - 10, item.y + row.y + 14, Math.max(0, inner - labelWidth - 28));
          context.textAlign = 'left';
        });
        if (item.all) {
          if (this.hovered(item, 'all')) fill(context, colors.hover, pad + 1, item.y + item.all.y, width - pad * 2 - 2, 27);
          type(context, 11);
          text(context, colors.link, item.all.label, pad + 10, item.y + item.all.y + 14, inner - 90);
          if (item.countButton) {
            context.textAlign = 'right';
            text(context, this.hovered(item, 'count') ? colors.text : colors.soft, 'Count', width - pad - 10, item.y + item.all.y + 14, 60);
            context.textAlign = 'left';
          }
        }
        break;
      }
    }
  }
}
