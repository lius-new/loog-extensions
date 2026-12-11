// The structure of one table or view: its CREATE statement, its columns, its indexes and what refers
// to it. A name that is a link opens that table.
import {createCanvas} from '@napi-rs/canvas';
import {fill, text, type, withAlpha} from './chrome.mjs';
import {paintThumb, scrollbar, SIZE as barSize} from './scrollbar.mjs';
import {clamp, paintBox, paintHeading, wheelDistance} from './ui.mjs';

const pad = 14;
const rowHeight = 26;
const codeLine = 19;
const code = '"JetBrains Mono", "Cascadia Mono", Consolas, ui-monospace, monospace';
const keywords = new Set(['CREATE', 'TABLE', 'VIEW', 'INDEX', 'UNIQUE', 'PRIMARY', 'KEY', 'NOT', 'NULL', 'REFERENCES', 'WITHOUT', 'ROWID', 'ON',
  'AS', 'SELECT', 'FROM', 'JOIN', 'WHERE', 'GROUP', 'BY', 'ORDER', 'LEFT', 'INNER', 'OUTER', 'DEFAULT', 'CHECK', 'CONSTRAINT', 'FOREIGN', 'IF',
  'EXISTS', 'AND', 'OR', 'IN', 'USING', 'TRIGGER', 'BEGIN', 'END', 'AFTER', 'BEFORE', 'INSERT', 'UPDATE', 'DELETE', 'COLLATE', 'AUTOINCREMENT',
  'TEMP', 'TEMPORARY', 'HAVING', 'LIMIT', 'UNION', 'DISTINCT', 'CASE', 'WHEN', 'THEN', 'ELSE', 'IS', 'LIKE', 'BETWEEN', 'DESC', 'ASC']);
const types = new Set(['INTEGER', 'INT', 'TEXT', 'REAL', 'BLOB', 'NUMERIC', 'VARCHAR', 'CHAR', 'BOOLEAN', 'DATE', 'DATETIME', 'FLOAT', 'DOUBLE', 'DECIMAL']);

export class Schema {
  constructor(database, overview) {
    this.database = database;
    this.overview = overview;
    this.name = null;
    this.y = 0;
    this.hover = null; // the name of the table whose link the pointer is on
    this.drag = null;
    this.measure = createCanvas(1, 1).getContext('2d');
    this.cache = null;
  }

  show(name) {
    if (name === this.name) return;
    this.name = name;
    this.y = 0;
    const {database} = this;
    const info = database.describe(name);
    const unique = new Set(database.indexes(name).filter(index => index.unique && index.columns.length === 1).map(index => index.columns[0]));
    const links = new Map();
    for (const edge of database.edges().filter(item => item.from === name)) {
      edge.columns.forEach((column, index) => links.set(column, {table: edge.to, column: edge.toColumns[index]}));
    }
    this.data = {
      sql: database.sql(name),
      view: this.overview.entry(name).type === 'view',
      columns: info.columns.map(column => ({
        name: column.name, type: column.type || '—', link: links.get(column.name),
        notes: [column.key ? 'primary key' : '', column.notnull && !column.key ? 'not null' : '', unique.has(column.name) ? 'unique' : ''].filter(Boolean).join(', '),
      })),
      indexes: database.indexes(name),
      by: database.edges().filter(edge => edge.to === name),
    };
    this.cache = null;
  }

  /** The statement cut into lines of syntax tokens for a width. */
  codeLines(width) {
    if (this.cache?.width === width) return this.cache.lines;
    const context = this.measure;
    context.font = `11.5px ${code}`;
    const lines = [];
    let line = [];
    let x = 0;
    const flush = () => {
      lines.push(line);
      line = [];
      x = 0;
    };
    for (const part of this.data.sql.split('\n')) {
      for (const token of part.match(/\s+|[A-Za-z_]\w*|./g) ?? []) {
        const word = token.toUpperCase();
        const color = keywords.has(word) ? 'link' : types.has(word) ? 'soft' : 'text';
        const size = context.measureText(token).width;
        if (x > 0 && x + size > width && !/^\s/.test(token)) {
          flush();
          x = 16;
          line.push({text: '', color, x: 0, width: 16});
        }
        line.push({text: token, color, x, width: size});
        x += size;
      }
      flush();
    }
    this.cache = {width, lines};
    return lines;
  }

  plan(width) {
    const inner = Math.max(0, width - pad * 2);
    let y = pad;
    const items = [];
    items.push({type: 'heading', y, label: this.data.view ? 'View definition' : 'Definition'});
    y += 22;
    const lines = this.codeLines(inner - 24);
    const height = lines.length * codeLine + 24;
    items.push({type: 'code', y, height, lines});
    y += height + 18;
    items.push({type: 'heading', y, label: 'Columns'});
    y += 22;
    const shares = [0.28, 0.16, 0.26, 0.3];
    const stops = [];
    let at = pad;
    for (const share of shares) {
      stops.push(at);
      at += inner * share;
    }
    stops.push(pad + inner);
    for (const column of this.data.columns) {
      items.push({type: 'column', y, height: rowHeight, column, stops});
      y += rowHeight;
    }
    if (this.data.indexes.length) {
      y += 18;
      items.push({type: 'heading', y, label: 'Indexes'});
      y += 22;
      for (const index of this.data.indexes) {
        items.push({type: 'index', y, height: rowHeight, index, stops});
        y += rowHeight;
      }
    }
    if (this.data.by.length) {
      y += 18;
      items.push({type: 'heading', y, label: 'Referenced by'});
      y += 22;
      for (const edge of this.data.by) {
        items.push({type: 'by', y, height: rowHeight, edge, stops, rows: this.overview.entry(edge.from)});
        y += rowHeight;
      }
    }
    return {items, height: y + pad, inner, stops};
  }

  scroll(delta, size) {
    const next = clamp(this.y + delta, Math.max(0, this.plan(size.width).height - size.height));
    const changed = next !== this.y;
    this.y = next;
    return changed;
  }

  /** The table a link under a point names, or null. */
  linkAt(x, y, size) {
    if (!this.name || x >= size.width - barSize || y < 0 || y >= size.height) return null;
    const content = y + this.y;
    for (const item of this.plan(size.width).items) {
      if (content < item.y || content >= item.y + (item.height ?? 0)) continue;
      const {stops} = item;
      if (item.type === 'column' && item.column.link && x >= stops[3] && x < stops[4]) return item.column.link.table;
      if (item.type === 'by' && x >= stops[0] && x < stops[1]) return item.edge.from;
    }
    return null;
  }

  handle(event, size) {
    if (event.kind === 'wheel' && Number.isFinite(event.y)) return this.scroll(-wheelDistance(event.y), size);
    if (event.kind === 'key' && !event.alt && !event.ctrl && !event.meta) {
      const page = Math.max(rowHeight, size.height - rowHeight);
      switch (event.key) {
        case 'ArrowUp': return this.scroll(-rowHeight, size);
        case 'ArrowDown': return this.scroll(rowHeight, size);
        case 'PageUp': return this.scroll(-page, size);
        case 'PageDown': return this.scroll(page, size);
        case 'Home': return this.scroll(-Infinity, size);
        case 'End': return this.scroll(Infinity, size);
      }
    }
    return false;
  }

  /** Returns {redraw, open}. */
  pointer({x, y, phase, button}, size) {
    const plan = this.plan(size.width);
    const bar = scrollbar(0, size.height, size.height, plan.height, this.y);
    if (phase === 'up') {
      const was = this.drag !== null;
      this.drag = null;
      return {redraw: was};
    }
    if (this.drag && phase === 'move') {
      return {redraw: this.scroll((y - bar.start - this.drag.grab) / (bar.travel || 1) * bar.range - this.y, size)};
    }
    if (phase === 'move') {
      const next = this.linkAt(x, y, size);
      const changed = next !== this.hover;
      this.hover = next;
      return {redraw: changed};
    }
    if (phase !== 'down' || button !== 'primary') return {redraw: false};
    if (bar.range && x >= size.width - barSize) {
      const relative = y - bar.start - bar.offset;
      this.drag = {grab: relative >= 0 && relative <= bar.thumb ? relative : bar.thumb / 2};
      this.scroll((y - bar.start - this.drag.grab) / (bar.travel || 1) * bar.range - this.y, size);
      return {redraw: true};
    }
    return {redraw: false, open: this.linkAt(x, y, size) ?? undefined};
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
    for (const item of plan.items) {
      if (item.type !== 'heading' && (item.y + item.height - this.y < 0 || item.y - this.y > height)) continue;
      const {stops} = plan;
      const middle = item.y + (item.height ?? 0) / 2;
      switch (item.type) {
        case 'heading':
          paintHeading(context, item.label, pad, item.y + 8, width - pad * 2, colors);
          break;
        case 'code':
          paintBox(context, {x: pad, y: item.y, width: width - pad * 2, height: item.height}, colors.chrome, colors.line, 6);
          item.lines.forEach((line, index) => {
            for (const piece of line) {
              if (!piece.text.trim()) continue;
              context.font = `11.5px ${code}`;
              context.fillStyle = colors[piece.color];
              context.textBaseline = 'middle';
              context.fillText(piece.text, pad + 12 + piece.x, item.y + 12 + index * codeLine + codeLine / 2);
            }
          });
          break;
        case 'column': {
          fill(context, colors.line, pad, item.y + rowHeight - 1, width - pad * 2, 1);
          type(context, 12);
          text(context, colors.text, item.column.name, stops[0] + 8, middle, stops[1] - stops[0] - 16);
          text(context, colors.muted, item.column.type, stops[1] + 8, middle, stops[2] - stops[1] - 16);
          type(context, 11);
          text(context, colors.muted, item.column.notes, stops[2] + 8, middle, stops[3] - stops[2] - 16);
          if (item.column.link) this.paintLink(context, `→ ${item.column.link.table}.${item.column.link.column}`, item.column.link.table, stops[3] + 8, middle, stops[4] - stops[3] - 16, colors);
          break;
        }
        case 'index':
          fill(context, colors.line, pad, item.y + rowHeight - 1, width - pad * 2, 1);
          type(context, 12);
          text(context, colors.text, item.index.name, stops[0] + 8, middle, stops[2] - stops[0] - 16);
          type(context, 11);
          text(context, colors.muted, item.index.columns.join(', '), stops[2] + 8, middle, stops[3] - stops[2] - 16);
          text(context, colors.soft, [item.index.unique ? 'unique' : '', item.index.automatic ? 'automatic' : ''].filter(Boolean).join(', '), stops[3] + 8, middle, stops[4] - stops[3] - 16);
          break;
        case 'by': {
          fill(context, colors.line, pad, item.y + rowHeight - 1, width - pad * 2, 1);
          const label = `${item.edge.from}.${item.edge.columns.join(', ')}`;
          this.paintLink(context, label, item.edge.from, stops[0] + 8, middle, stops[2] - stops[0] - 16, colors);
          type(context, 11);
          const count = item.rows.type === 'view' ? '' : `${this.overview.rowsText(item.rows)} rows`;
          text(context, colors.soft, count, stops[2] + 8, middle, stops[4] - stops[2] - 16);
          break;
        }
      }
    }
    context.restore();
    paintThumb(context, scrollbar(0, height, height, plan.height, this.y), true, width, this.drag !== null, colors);
  }

  paintLink(context, label, table, x, middle, width, colors) {
    type(context, 12);
    const hovered = this.hover === table;
    text(context, hovered ? colors.text : colors.link, label, x, middle, width);
    const used = Math.min(width, context.measureText(label).width);
    fill(context, withAlpha(colors.link, .3), x, middle + 7, used, 1);
  }
}
