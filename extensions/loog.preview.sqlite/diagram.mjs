// The Overview as a diagram: a card for every table and view, a line for every foreign key. Select a
// card to light its lines; double-click it, or press Open table, to go in. Drag to pan, Ctrl and the
// wheel to zoom, 0 to fit. The cards are placed by what points to what: a table is to the right of
// the tables it refers to.
import {createCanvas} from '@napi-rs/canvas';
import {fill, roundRect, text, type} from './chrome.mjs';
import {drawIcon} from './icons.mjs';
import {inside, paintButton, wheelDistance} from './ui.mjs';

const cardWidth = 200;
const head = 30;
const row = 20;
const gapX = 50;
const gapY = 36;
const maxColumn = 760; // px of cards stacked in one column of the world before the next column starts
const shownRows = 16; // columns of a card; a table with more says how many it leaves out
const barHeight = 34;
const doubleClick = 400; // ms
const minZoom = 0.3;
const maxZoom = 2;

export class Diagram {
  constructor(database, overview) {
    this.database = database;
    this.overview = overview;
    this.sel = null;
    this.view = {x: 0, y: 0, k: 1, fit: true};
    this.drag = null;
    this.hover = null;
    this.last = null;
    this.measure = createCanvas(1, 1).getContext('2d');
    this.cards = new Map();
    this.world = {width: 0, height: 0};
    this.build();
  }

  // ---- the world: where each card is ----

  build() {
    const {entries, edges} = this.overview;
    const names = entries.map(entry => entry.name);
    const linked = new Set(edges.flatMap(edge => [edge.from, edge.to]));
    const layer = new Map(names.map(name => [name, 0]));
    // A table is one layer to the right of the tables it refers to; a loop of references is cut after one round.
    for (let round = 0; round < names.length; round++) {
      let changed = false;
      for (const edge of edges) {
        if (edge.from === edge.to) continue;
        const wanted = layer.get(edge.to) + 1;
        if (layer.get(edge.from) < wanted && wanted <= names.length) {
          layer.set(edge.from, wanted);
          changed = true;
        }
      }
      if (!changed) break;
    }
    const connected = names.filter(name => linked.has(name));
    const loose = names.filter(name => !linked.has(name));
    const last = Math.max(0, ...connected.map(name => layer.get(name)));
    const positions = new Map(); // name -> row in its layer, to order the next layer by where its neighbours are
    let slot = 0;
    let tallest = 0;
    for (let level = 0; level <= last; level++) {
      const members = connected.filter(name => layer.get(name) === level);
      const key = name => {
        const neighbours = edges.filter(edge => edge.from === name && positions.has(edge.to)).map(edge => positions.get(edge.to));
        return neighbours.length ? neighbours.reduce((sum, value) => sum + value, 0) / neighbours.length : Infinity;
      };
      members.sort((a, b) => key(a) - key(b) || a.localeCompare(b));
      let y = 24;
      let sub = 0;
      members.forEach((name, index) => {
        const height = this.cardHeight(name);
        if (y > 24 && y + height > maxColumn) {
          sub++;
          y = 24;
        }
        this.cards.set(name, {name, x: 20 + (slot + sub) * (cardWidth + gapX), y, height});
        positions.set(name, index);
        y += height + gapY;
        tallest = Math.max(tallest, y);
      });
      slot += sub + 1;
    }
    // What nothing points to or from goes underneath, in rows as wide as the diagram above.
    const perRow = Math.max(1, slot);
    let y = connected.length ? tallest + 10 : 24;
    for (let start = 0; start < loose.length; start += perRow) {
      const group = loose.slice(start, start + perRow);
      const height = Math.max(...group.map(name => this.cardHeight(name)));
      group.forEach((name, index) => this.cards.set(name, {name, x: 20 + index * (cardWidth + gapX), y, height: this.cardHeight(name)}));
      y += height + gapY;
    }
    const all = [...this.cards.values()];
    this.world = {width: Math.max(...all.map(card => card.x + cardWidth), 0) + 20, height: Math.max(...all.map(card => card.y + card.height), 0) + 20};
  }

  columnsOf(name) {
    return this.database.describe(name).columns;
  }

  cardHeight(name) {
    const count = this.columnsOf(name).length;
    return head + (Math.min(count, shownRows) + (count > shownRows ? 1 : 0)) * row + 8;
  }

  /** The line of a foreign key, from the row of its column to the row of the column it points to. */
  edgePath(edge) {
    const a = this.cards.get(edge.from);
    const b = this.cards.get(edge.to);
    const rowOf = (name, column) => Math.min(shownRows - 1, Math.max(0, this.columnsOf(name).findIndex(item => item.name === column)));
    const y1 = a.y + head + rowOf(edge.from, edge.columns[0]) * row + row / 2;
    const y2 = b.y + head + rowOf(edge.to, edge.toColumns[0]) * row + row / 2;
    let sx;
    let ex;
    let ds;
    let de;
    if (edge.from === edge.to) {
      sx = a.x + cardWidth;
      ex = sx;
      ds = de = 1;
    } else if (a.x >= b.x + cardWidth + 20) {
      sx = a.x;
      ex = b.x + cardWidth;
      ds = -1;
      de = 1;
    } else if (b.x >= a.x + cardWidth + 20) {
      sx = a.x + cardWidth;
      ex = b.x;
      ds = 1;
      de = -1;
    } else {
      sx = a.x + cardWidth;
      ex = b.x + cardWidth;
      ds = de = 1;
    }
    const d = edge.from === edge.to ? 44 : Math.max(26, Math.min(72, Math.abs(sx - ex) / 2 + (ds === de ? 34 : 0)));
    return {sx, y1, ex, y2, c1: sx + ds * d, c2: ex + de * d};
  }

  // ---- view: where the world is on screen ----

  stage(size) {
    return {x: 0, y: barHeight, width: size.width, height: Math.max(0, size.height - barHeight)};
  }

  fit(size) {
    const {width, height} = this.stage(size);
    const k = Math.min(1, (width - 32) / this.world.width, (height - 32) / this.world.height);
    this.view.k = Math.max(minZoom, k);
    this.view.x = (width - this.world.width * this.view.k) / 2;
    this.view.y = Math.max(12, (height - this.world.height * this.view.k) / 2);
  }

  /** The place of the world on screen; a view that is still fitted follows the size of the window. */
  place(size) {
    if (this.view.fit) this.fit(size);
    return this.view;
  }

  zoom(factor, size, at) {
    const stage = this.stage(size);
    const view = this.place(size);
    const cx = at ? at.x - stage.x : stage.width / 2;
    const cy = at ? at.y - stage.y : stage.height / 2;
    const k = Math.max(minZoom, Math.min(maxZoom, view.k * factor));
    view.x = cx - (cx - view.x) * (k / view.k);
    view.y = cy - (cy - view.y) * (k / view.k);
    view.k = k;
    view.fit = false;
    return true;
  }

  // ---- what is connected ----

  hot(edge) {
    return this.sel !== null && (edge.from === this.sel || edge.to === this.sel);
  }

  connected() {
    const set = new Set();
    if (this.sel === null) return set;
    set.add(this.sel);
    for (const edge of this.overview.edges) if (this.hot(edge)) set.add(edge.from).add(edge.to);
    return set;
  }

  clearSelection() {
    const was = this.sel !== null;
    this.sel = null;
    return was;
  }

  // ---- layout of the bar ----

  bar(size) {
    const middle = barHeight / 2;
    const right = size.width - 10;
    const buttons = {fit: {x: right - 26, y: middle - 13, width: 26, height: 26},
      in: {x: right - 58, y: middle - 13, width: 26, height: 26},
      out: {x: right - 58 - 26 - 48, y: middle - 13, width: 26, height: 26}};
    const percent = {x: right - 58 - 48, width: 48};
    let open = null;
    if (this.sel !== null) {
      type(this.measure, 11);
      const width = Math.ceil(this.measure.measureText('Open table').width) + 20;
      open = {x: buttons.out.x - 14 - width, y: middle - 11, width, height: 22};
    }
    return {middle, buttons, percent, open, infoRight: (open ?? buttons.out).x - 12};
  }

  // ---- events ----

  /** `at` is where the pointer is, for zooming around it. */
  handle(event, size, at) {
    if (event.kind === 'wheel' && Number.isFinite(event.x) && Number.isFinite(event.y)) {
      if ((event.ctrl || event.meta) && !event.alt) {
        // One notch is 36 px; smooth scrolling adds up to a notch.
        return this.zoom(event.y > 0 ? 1.1 : 1 / 1.1, size, at);
      }
      const view = this.place(size);
      view.x += wheelDistance(event.x);
      view.y += wheelDistance(event.y);
      view.fit = false;
      return true;
    }
    if (event.kind === 'key' && !event.alt && !event.ctrl && !event.meta) {
      if (event.key === '0') {
        this.view.fit = true;
        return true;
      }
      if (event.key === '+' || event.key === '=') return this.zoom(1.2, size);
      if (event.key === '-') return this.zoom(1 / 1.2, size);
    }
    return false;
  }

  cardAt(x, y, size) {
    const stage = this.stage(size);
    const view = this.place(size);
    if (y < stage.y) return null;
    const wx = (x - stage.x - view.x) / view.k;
    const wy = (y - stage.y - view.y) / view.k;
    let found = null;
    for (const card of this.cards.values()) {
      if (wx >= card.x && wx < card.x + cardWidth && wy >= card.y && wy < card.y + card.height) found = card;
    }
    return found;
  }

  /** Returns {redraw, open}: `open` is the table to show. */
  pointer({x, y, phase, button}, size) {
    const stage = this.stage(size);
    if (phase === 'up') return {redraw: this.release()};
    if (phase === 'move') {
      if (this.drag) {
        const view = this.view;
        view.x = this.drag.mx + x - this.drag.x;
        view.y = this.drag.my + y - this.drag.y;
        view.fit = false;
        if (Math.abs(x - this.drag.x) + Math.abs(y - this.drag.y) > 3) this.drag.moved = true;
        return {redraw: true};
      }
      const bar = this.bar(size);
      let over = null;
      if (y < barHeight) {
        over = Object.entries(bar.buttons).find(([, box]) => inside(box, x, y))?.[0] ?? (bar.open && inside(bar.open, x, y) ? 'open' : null);
      } else over = this.cardAt(x, y, size)?.name ?? null;
      const changed = over !== this.hover;
      this.hover = over;
      return {redraw: changed};
    }
    if (phase !== 'down' || button !== 'primary') return {redraw: false};
    if (y < barHeight) {
      const bar = this.bar(size);
      if (inside(bar.buttons.fit, x, y)) {
        this.view.fit = true;
        return {redraw: true};
      }
      if (inside(bar.buttons.in, x, y)) return {redraw: this.zoom(1.2, size)};
      if (inside(bar.buttons.out, x, y)) return {redraw: this.zoom(1 / 1.2, size)};
      if (bar.open && inside(bar.open, x, y)) return {redraw: false, open: this.sel};
      return {redraw: false};
    }
    const card = this.cardAt(x, y, size);
    if (card) {
      const now = Date.now();
      const again = this.last && this.last.name === card.name && now - this.last.time < doubleClick;
      this.last = again ? null : {name: card.name, time: now};
      if (again) return {redraw: false, open: card.name};
      this.sel = this.sel === card.name ? null : card.name;
      return {redraw: true};
    }
    const view = this.place(size);
    this.drag = {x, y, mx: view.x, my: view.y, moved: false, start: this.sel !== null};
    // A press on the empty stage that does not drag ends the selection when it is let go; here it
    // only starts the drag, so a pan keeps what is selected.
    return {redraw: false};
  }

  /** A press on the empty stage, let go without a drag, clears the selection. */
  release() {
    const drag = this.drag;
    this.drag = null;
    if (drag && !drag.moved && this.sel !== null) {
      this.sel = null;
      return true;
    }
    return drag !== null;
  }

  // ---- drawing ----

  paint(context, size, colors) {
    const {width, height} = size;
    const stage = this.stage(size);
    const view = this.place(size);
    fill(context, colors.surface, 0, 0, width, height);
    this.paintBar(context, size, colors);
    context.save();
    context.beginPath();
    context.rect(0, stage.y, stage.width, stage.height);
    context.clip();
    fill(context, colors.map, 0, stage.y, stage.width, stage.height);
    context.fillStyle = colors.dot;
    for (let dx = 11; dx < width; dx += 22) for (let dy = stage.y + 11; dy < height; dy += 22) context.fillRect(dx, dy, 1.5, 1.5);
    context.translate(view.x, stage.y + view.y);
    context.scale(view.k, view.k);
    const connected = this.connected();
    for (const edge of this.overview.edges) this.paintEdge(context, edge, colors);
    for (const card of this.cards.values()) this.paintCard(context, card, connected, colors);
    context.restore();
  }

  paintEdge(context, edge, colors) {
    const {sx, y1, ex, y2, c1, c2} = this.edgePath(edge);
    const hot = this.hot(edge);
    const dim = this.sel !== null && !hot;
    const color = hot ? colors.accent : colors.edge;
    context.save();
    context.globalAlpha = dim ? 0.35 : 1;
    context.strokeStyle = color;
    context.lineWidth = hot ? 2 : 1.5;
    context.beginPath();
    context.moveTo(sx, y1);
    context.bezierCurveTo(c1, y1, c2, y2, ex, y2);
    context.moveTo(ex, y2 - 5);
    context.lineTo(ex, y2 + 5);
    context.stroke();
    context.fillStyle = color;
    context.beginPath();
    context.arc(sx, y1, 3, 0, Math.PI * 2);
    context.fill();
    context.restore();
  }

  paintCard(context, card, connected, colors) {
    const {name, x, y, height} = card;
    const entry = this.overview.entry(name);
    const dim = this.sel !== null && !connected.has(name);
    const selected = this.sel === name;
    context.save();
    context.globalAlpha = dim ? 0.5 : 1;
    context.shadowColor = 'rgba(0,0,0,.35)';
    context.shadowBlur = 16;
    context.shadowOffsetY = 4;
    context.fillStyle = selected ? colors.sel : colors.surface;
    roundRect(context, x, y, cardWidth, height, 8);
    context.fill();
    context.restore();
    context.save();
    context.globalAlpha = dim ? 0.5 : 1;
    context.beginPath();
    roundRect(context, x, y, cardWidth, height, 8);
    context.clip();
    fill(context, selected ? colors.sel : colors.chrome, x, y, cardWidth, head);
    fill(context, colors.line, x, y + head - 1, cardWidth, 1);
    context.restore();
    context.save();
    context.globalAlpha = dim ? 0.5 : 1;
    context.strokeStyle = this.hover === name ? colors.hoverBorder : colors.line;
    context.lineWidth = 1;
    if (entry.type === 'view') context.setLineDash([4, 3]);
    roundRect(context, x + .5, y + .5, cardWidth - 1, height - 1, 7.5);
    context.stroke();
    context.setLineDash([]);
    context.textAlign = 'left';
    type(context, 12, 700);
    const titleColor = selected ? colors.selectedText : colors.text;
    const detailColor = selected && colors.themed ? colors.selectedText : colors.faint;
    text(context, titleColor, name, x + 10, y + head / 2, cardWidth - 70);
    type(context, 10.5);
    context.textAlign = 'right';
    text(context, detailColor, entry.type === 'view' ? 'view' : this.overview.rowsText(entry), x + cardWidth - 10, y + head / 2, 60);
    context.textAlign = 'left';
    const columns = this.columnsOf(name);
    const links = new Set(this.overview.edges.filter(edge => edge.from === name).flatMap(edge => edge.columns));
    columns.slice(0, shownRows).forEach((column, index) => {
      const middle = y + head + index * row + row / 2;
      type(context, 11);
      text(context, selected && colors.themed ? colors.selectedText : colors.muted, column.name, x + 10, middle, cardWidth - 90);
      let at = x + 10 + Math.min(context.measureText(column.name).width, cardWidth - 90) + 5;
      type(context, 9);
      for (const tag of [column.key ? 'PK' : '', links.has(column.name) ? 'FK' : ''].filter(Boolean)) {
        text(context, selected && colors.themed ? colors.selectedText : colors.soft, tag, at, middle, 20);
        at += context.measureText(tag).width + 4;
      }
      type(context, 10);
      context.textAlign = 'right';
      text(context, detailColor, column.type.toLowerCase(), x + cardWidth - 10, middle, 60);
      context.textAlign = 'left';
    });
    if (columns.length > shownRows) {
      type(context, 10);
      text(context, detailColor, `+ ${columns.length - shownRows} more`, x + 10, y + head + shownRows * row + row / 2, cardWidth - 20);
    }
    context.restore();
  }

  paintBar(context, size, colors) {
    const {width} = size;
    const bar = this.bar(size);
    fill(context, colors.chrome, 0, 0, width, barHeight);
    fill(context, colors.line, 0, barHeight - 1, width, 1);
    const {middle} = bar;
    context.textAlign = 'left';
    const room = Math.max(0, bar.infoRight - 10);
    if (this.sel === null) {
      const {entries, edges} = this.overview;
      type(context, 12);
      const first = `${entries.length} tables and views · ${edges.length} relationships`;
      text(context, colors.soft, first, 10, middle, room);
      const used = context.measureText(first).width + 14;
      text(context, colors.faint, 'Select a table to follow its lines. Double-click to open it.', 10 + used, middle, Math.max(0, room - used));
    } else {
      const entry = this.overview.entry(this.sel);
      let x = 10;
      const part = (label, color, weight = 400) => {
        type(context, 12, weight);
        const width = context.measureText(label).width;
        if (x + width > 10 + room) return;
        text(context, color, label, x, middle, room);
        x += width + 14;
      };
      part(entry.name, colors.text, 700);
      part(entry.type === 'view' ? 'view' : `${this.overview.rowsText(entry)} rows`, colors.soft);
      part(`points to ${entry.to.join(', ') || 'nothing'}`, colors.soft);
      part(`referenced by ${entry.by.join(', ') || 'nothing'}`, colors.soft);
    }
    if (bar.open) paintButton(context, bar.open, 'Open table', this.hover === 'open', colors);
    const button = (box, icon, id) => {
      if (this.hover === id) {
        context.fillStyle = colors.hover;
        roundRect(context, box.x, box.y, box.width, box.height, 5);
        context.fill();
      }
      drawIcon(context, icon, box.x + 13, box.y + 13, this.hover === id ? colors.text : colors.muted, 1.3);
    };
    button(bar.buttons.out, 'minus', 'out');
    button(bar.buttons.in, 'plus', 'in');
    button(bar.buttons.fit, 'fit', 'fit');
    type(context, 12);
    context.textAlign = 'center';
    text(context, colors.text, Math.round(this.place(size).k * 100) + '%', bar.percent.x + bar.percent.width / 2, middle, bar.percent.width);
    context.textAlign = 'left';
  }
}
