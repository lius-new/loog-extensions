// Lays a document model out as pages. Everything here is in points and independent of how text is
// drawn: the text is measured through `env`, so the same layout serves any zoom and is testable.
//
// env.measure(rp, size, text)  the width of the text in the run formatting `rp` at `size` points
// env.metrics(rp, size)        {ascent, descent} of that font in points
//
// A page is {width, height, items, section}. Its items are drawn in order:
//   {k: 't', x, y, text, rp, size, w, dy, para, off}   text with its baseline at y; `para` and `off` locate it
//                                                       in `paragraphs[para].text`, for Find
//   {k: 'r', x, y, w, h, color}                         a filled rectangle
//   {k: 'l', x1, y1, x2, y2, w, color}                  a line
//   {k: 'i', x, y, w, h, ref} / {k: 'o', x, y, w, h, label}  an image, or a stand-in for what is not drawn

const defaultTab = 36;
const maxPages = 3000;
const defaultSize = 10;
const closing = /[\uff0c\u3002\u3001\uff1b\uff1a\uff01\uff1f\uff09\u300d\u300f\u300b\u3009\u3011\u3015,.;:!?)\]}%\u00bb\u201d\u2019\u2026]/;
const opening = /[\uff08\u300c\u300e\u300a\u3008\u3010\u3014(\[{\u00ab\u201c\u2018]/;
const cjk = /[\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef\u3000-\u303f]/;

const sizeOf = rp => {
  const base = rp.size ?? defaultSize;
  return rp.vertAlign === 'superscript' || rp.vertAlign === 'subscript' ? base * .65 : base;
};

// ---- atoms: the pieces a paragraph breaks into ----

/** The pieces of a paragraph: words, spaces, tabs, breaks and objects, with where each starts in the paragraph's text. */
function atomsOf(block, env, fieldText) {
  const atoms = [];
  let text = '';
  const push = atom => {
    atom.off = atom.searchable === false ? -1 : text.length;
    if (atom.searchable !== false) text += atom.text ?? '';
    atoms.push(atom);
  };
  if (block.label) {
    const rp = block.label.rp;
    const size = sizeOf(rp);
    push({kind: 'w', text: block.label.text, rp, size, width: env.measure(rp, size, block.label.text), breakAfter: false, searchable: false});
    if (block.label.suffix === 'tab') push({kind: 't', text: '\t', rp, size, width: 0, breakAfter: true, searchable: false});
    else if (block.label.suffix === 'space') push({kind: 's', text: ' ', rp, size, width: env.measure(rp, size, ' '), breakAfter: true, searchable: false});
  }
  const word = (value, rp, size, breakAfter) => push({kind: 'w', text: value, rp, size, width: env.measure(rp, size, value), breakAfter});
  for (const run of block.runs) {
    const rp = run.rp;
    const size = sizeOf(rp);
    if (run.k === 'text' || run.k === 'field') {
      const value = run.k === 'field' ? fieldText(run.type) : run.text;
      let buffer = '';
      let glue = false;
      const flush = breakAfter => {
        if (buffer) word(buffer, rp, size, breakAfter);
        buffer = '';
      };
      for (const character of value) {
        if (character === ' ' || character === '\u3000' || character === '\u2003' || character === '\u2002') {
          flush(true);
          const previous = atoms[atoms.length - 1];
          if (previous?.kind === 's' && previous.rp === rp && previous.searchable !== false) {
            previous.text += character;
            previous.width = env.measure(rp, size, previous.text);
            text += character;
          } else push({kind: 's', text: character, rp, size, width: env.measure(rp, size, character), breakAfter: true});
        } else if (cjk.test(character)) {
          if (closing.test(character) && (buffer || atoms.length)) {
            // A closing mark stays with what comes before it.
            buffer += character;
            flush(true);
          } else if (glue) {
            buffer += character;
            glue = opening.test(character);
            if (!glue) flush(true);
          } else {
            flush(true);
            buffer = character;
            glue = opening.test(character);
            if (!glue) flush(true);
          }
        } else {
          buffer += character;
          if (character === '-' || character === '\u2010') flush(true);
        }
      }
      flush(false);
    } else if (run.k === 'tab') {
      push({kind: 't', text: '\t', rp, size, width: 0, breakAfter: true});
      // A tab is one character of the text so that a search across it still matches.
    } else if (run.k === 'br') {
      push({kind: 'b', text: '\n', rp, size, page: run.type === 'page', width: 0, breakAfter: true});
    } else if (run.k === 'image' || run.k === 'object') {
      push({kind: 'o', run, rp, size, width: run.w, text: '', breakAfter: true, searchable: false});
    }
  }
  return {atoms, text};
}

// ---- one paragraph into lines ----

/**
 * Lays a paragraph out in `width` points. Returns its lines (each with its height and its items relative
 * to the top left of the paragraph's box), the space around it, and the flags pagination needs.
 */
function flowParagraph(block, width, env, ctx) {
  const pp = block.pp;
  const ind = pp.ind ?? {};
  const left = Math.max(0, ind.left ?? 0);
  const right = Math.max(0, ind.right ?? 0);
  const hanging = ind.hanging ?? 0;
  const firstLine = hanging ? -hanging : (ind.firstLine ?? 0);
  const firstLeft = Math.max(-36, left + firstLine);
  const limit = Math.max(24, width - right);
  const {atoms, text} = atomsOf(block, env, ctx.fieldText);
  const paragraph = ctx.paragraphs ? ctx.paragraphs.length : -1;
  // `cell` says which table cell the paragraph is in, so that copied text can keep a row's cells apart.
  if (ctx.paragraphs) ctx.paragraphs.push({text, items: [], cell: ctx.cell ?? null});
  const stops = [...(pp.tabs ?? [])].sort((a, b) => a.pos - b.pos);
  const stopAfter = (x, first) => {
    for (const stop of stops) if (stop.pos > x + .5) return stop;
    if (first && hanging && left > x + .5) return {pos: left, kind: 'left', leader: 'none'};
    return {pos: Math.ceil((x + .5) / defaultTab) * defaultTab, kind: 'left', leader: 'none'};
  };

  // Breaking: greedy, back to the last place a break is allowed.
  const lines = [];
  let current = {atoms: [], width: 0, breakAt: 0};
  const lineLeft = () => (lines.length ? left : firstLeft);
  const widthOf = atom => (atom.kind === 't' ? tabWidth(atom, lineLeft() + current.width) : atom.width);
  const tabWidth = (atom, x) => {
    const stop = stopAfter(x, lines.length === 0);
    return stop.kind === 'left' || stop.kind === undefined ? Math.max(0, stop.pos - x) : 0;
  };
  const contentWidth = line => {
    let total = 0;
    let trimmed = 0;
    for (const atom of line.atoms) {
      total += atom.w;
      trimmed = atom.kind === 's' ? trimmed : total;
    }
    return trimmed;
  };
  const finish = () => {
    lines.push(current);
    current = {atoms: [], width: 0, breakAt: 0};
  };
  const add = atom => {
    const w = widthOf(atom);
    current.atoms.push({...atom, w});
    current.width += w;
    if (atom.breakAfter) current.breakAt = current.atoms.length;
  };
  const pending = [...atoms];
  while (pending.length) {
    const atom = pending.shift();
    if (atom.kind === 'b') {
      current.atoms.push({...atom, w: 0});
      current.forced = true;
      current.pageBreak = atom.page;
      finish();
      continue;
    }
    const w = widthOf(atom);
    const room = limit - lineLeft();
    if (atom.kind !== 's' && contentWidth(current) + w > room + .01 && current.atoms.some(a => a.kind !== 's')) {
      if (current.breakAt > 0) {
        const carry = current.atoms.splice(current.breakAt);
        current.width = current.atoms.reduce((sum, a) => sum + a.w, 0);
        finish();
        pending.unshift(atom);
        for (let k = carry.length - 1; k >= 0; k--) pending.unshift(carry[k]);
        continue;
      }
      // Nothing to break at: the word goes to the next line whole when it fits there.
      finish();
      pending.unshift(atom);
      continue;
    }
    if (atom.kind === 'w' && w > room + .01 && !current.atoms.some(a => a.kind !== 's')) {
      // Wider than a whole line: it is cut where the line ends.
      let cut = 1;
      const characters = Array.from(atom.text);
      while (cut < characters.length && env.measure(atom.rp, atom.size, characters.slice(0, cut + 1).join('')) <= room) cut++;
      if (cut < characters.length) {
        const head = characters.slice(0, cut).join('');
        const tail = characters.slice(cut).join('');
        add({...atom, text: head, width: env.measure(atom.rp, atom.size, head), breakAfter: true});
        finish();
        pending.unshift({...atom, text: tail, off: atom.off + head.length, width: env.measure(atom.rp, atom.size, tail)});
        continue;
      }
    }
    add(atom);
  }
  if (current.atoms.length || !lines.length) finish();

  // Placing: each line's atoms get their positions and become items.
  const lineSpacing = pp.spacing ?? {};
  const outLines = [];
  const markSize = sizeOf(block.markRun ?? {});
  lines.forEach((line, index) => {
    const first = index === 0;
    const originX = first ? firstLeft : left;
    const room = limit - originX;
    let drawn = line.atoms;
    while (drawn.length && drawn[drawn.length - 1].kind === 's') drawn = drawn.slice(0, -1);
    const lastOfParagraph = index === lines.length - 1 || line.forced;
    const align = pp.jc === 'center' ? 'center' : pp.jc === 'right' || pp.jc === 'end' ? 'right' : (pp.jc === 'both' || pp.jc === 'distribute') && !lastOfParagraph ? 'both' : 'left';
    // Heights.
    let ascent = 0;
    let descent = 0;
    for (const atom of drawn) {
      if (atom.kind === 'o') ascent = Math.max(ascent, atom.run.h);
      else if (atom.kind === 'w' || atom.kind === 's' || atom.kind === 't') {
        const m = env.metrics(atom.rp, atom.size);
        ascent = Math.max(ascent, m.ascent);
        descent = Math.max(descent, m.descent);
      }
    }
    if (!drawn.length) {
      const m = env.metrics(block.markRun ?? {}, markSize);
      ascent = m.ascent;
      descent = m.descent;
    }
    const natural = ascent + descent;
    let height = natural;
    const rule = lineSpacing.lineRule ?? 'auto';
    const amount = lineSpacing.line;
    if (amount !== undefined) {
      if (rule === 'auto') height = natural * Math.max(.2, amount / 240);
      else if (rule === 'exact') height = Math.max(2, amount / 20);
      else if (rule === 'atLeast') height = Math.max(natural, amount / 20);
    }
    const baseline = height - descent;
    // Positions.
    const hasTab = drawn.some(a => a.kind === 't');
    const natural_width = drawn.reduce((sum, a) => sum + a.w, 0);
    let extra = 0;
    let offset = 0;
    if (!hasTab) {
      if (align === 'center') offset = Math.max(0, (room - natural_width) / 2);
      else if (align === 'right') offset = Math.max(0, room - natural_width);
      else if (align === 'both') {
        const spaces = drawn.filter(a => a.kind === 's').length;
        if (spaces && natural_width < room && natural_width > room * .5) extra = (room - natural_width) / spaces;
      }
    }
    const items = [];
    let x = originX + offset;
    const emit = (atom, at) => {
      const dy = atom.rp.vertAlign === 'superscript' ? -atom.size * .5 : atom.rp.vertAlign === 'subscript' ? atom.size * .2 : 0;
      const previous = items[items.length - 1];
      // Neighbouring pieces of one run on a line are drawn as one piece of text.
      if (previous && previous.k === 't' && previous.rp === atom.rp && previous.size === atom.size && previous.para === paragraph &&
          Math.abs(previous.x + previous.w - at) < .01 && atom.kind !== 'o' && !extra && atom.off !== -1 && previous.off !== -1 &&
          previous.off + previous.text.length === atom.off) {
        previous.text += atom.text;
        previous.w += atom.w;
        return;
      }
      items.push({k: 't', x: at, y: baseline + dy, text: atom.text, rp: atom.rp, size: atom.size, w: atom.w, dy, para: paragraph, off: atom.off});
    };
    for (let k = 0; k < drawn.length; k++) {
      const atom = drawn[k];
      if (atom.kind === 't') {
        const stop = stopAfter(x, first);
        let target = stop.pos;
        if (stop.kind === 'right' || stop.kind === 'center' || stop.kind === 'decimal') {
          let following = 0;
          for (let j = k + 1; j < drawn.length && drawn[j].kind !== 't'; j++) following += drawn[j].w;
          target = stop.kind === 'center' ? stop.pos - following / 2 : stop.pos - following;
        }
        target = Math.max(target, x);
        if (stop.leader && stop.leader !== 'none' && target - x > 4) {
          const mark = stop.leader === 'underscore' || stop.leader === 'heavy' ? '_' : stop.leader === 'hyphen' ? '-' : '.';
          const markWidth = Math.max(1, env.measure(atom.rp, atom.size, mark));
          const count = Math.floor((target - x - 2) / markWidth);
          if (count > 0) items.push({k: 't', x: x + 1, y: baseline, text: mark.repeat(count), rp: atom.rp, size: atom.size, w: count * markWidth, dy: 0, para: paragraph, off: -1});
        }
        x = target;
      } else if (atom.kind === 'o') {
        items.push({...(atom.run.k === 'image' ? {k: 'i', ref: atom.run.ref} : {k: 'o', label: atom.run.label}), x, y: baseline - atom.run.h, w: atom.run.w, h: atom.run.h});
        x += atom.w;
      } else {
        const width = atom.kind === 's' ? atom.w + extra : atom.w;
        if (atom.kind === 'w' || (atom.kind === 's' && items.length)) emit({...atom, w: width}, x);
        x += width;
      }
    }
    outLines.push({h: height, items, breakAfter: Boolean(line.pageBreak), first: index === 0});
  });
  return {
    type: 'para', lines: outLines, para: paragraph,
    before: lineSpacing.before ?? 0, after: lineSpacing.after ?? 0,
    keepNext: Boolean(pp.keepNext), keepLines: Boolean(pp.keepLines), pageBreakBefore: Boolean(pp.pageBreakBefore),
    widow: pp.widowControl !== false, left, right, shade: pp.shade, borders: pp.borders,
    outline: block.outline, label: block.label?.text ?? '', text, markHeight: outLines[0]?.h ?? 0,
  };
}

// ---- tables ----

const sum = (values, from = 0, to = values.length) => {
  let total = 0;
  for (let i = from; i < to; i++) total += values[i];
  return total;
};

/** The boxes of a list of blocks stacked in a cell, and their total height. */
function stack(blocks, width, env, ctx) {
  const boxes = [];
  let y = 0;
  let previousAfter = 0;
  for (const block of blocks) {
    if (block.type === 'p') {
      const flow = flowParagraph(block, width, env, ctx);
      y += (boxes.length ? flow.before : 0);
      for (const line of flow.lines) {
        boxes.push({y, h: line.h, items: line.items.map(item => ({...item, y: item.y}))});
        y += line.h;
      }
      y += flow.after;
      previousAfter = flow.after;
    } else if (block.type === 'table') {
      const flow = flowTable(block, width, env, ctx);
      const items = [];
      let top = 0;
      for (const row of flow.rows) {
        items.push(...rowItems(flow, row, top, row.height));
        top += row.height;
      }
      boxes.push({y, h: top, items});
      y += top;
    }
  }
  // The space after the last paragraph is not part of a cell's content.
  return {boxes, height: Math.max(0, y - previousAfter)};
}

function flowTable(block, available, env, ctx) {
  const columns = Math.max(block.grid.length, ...block.rows.map(row => sum(row.cells.map(cell => cell.span))));
  const grid = block.grid.length ? [...block.grid] : [];
  while (grid.length < columns) grid.push(0);
  const missing = grid.filter(w => !w).length;
  if (missing) {
    const known = sum(grid);
    const share = Math.max(24, (Math.max(available - block.indent, known + 24 * missing) - known) / missing);
    for (let i = 0; i < grid.length; i++) if (!grid[i]) grid[i] = share;
  }
  const room = Math.max(24, available - block.indent);
  const total = sum(grid);
  if (total > room) for (let i = 0; i < grid.length; i++) grid[i] *= room / total;
  const width = sum(grid);
  const origin = block.indent + (block.jc === 'center' ? (room - width) / 2 : block.jc === 'right' || block.jc === 'end' ? room - width : 0);
  const lefts = [0];
  for (const w of grid) lefts.push(lefts[lefts.length - 1] + w);
  const id = ctx.tables = (ctx.tables ?? 0) + 1;
  const rows = block.rows.map((row, rowIndex) => {
    const cells = row.cells.map((cell, cellIndex) => {
      const margins = {...block.margins, ...cell.margins};
      const cellWidth = lefts[Math.min(lefts.length - 1, cell.column + cell.span)] - lefts[Math.min(lefts.length - 1, cell.column)];
      const inner = Math.max(12, cellWidth - margins.left - margins.right);
      const outer = ctx.cell;
      ctx.cell = {table: id, row: rowIndex, cell: cellIndex};
      const content = cell.merge === 'continue' ? {boxes: [], height: 0} : stack(cell.blocks, inner, env, ctx);
      ctx.cell = outer;
      return {...cell, margins, x: lefts[Math.min(cell.column, lefts.length - 1)], w: cellWidth, boxes: content.boxes, contentHeight: content.height};
    });
    let height = Math.max(0, ...cells.map(cell => (cell.merge === 'continue' ? 0 : cell.contentHeight + cell.margins.top + cell.margins.bottom)));
    if (row.height !== undefined) height = row.exact ? row.height : Math.max(height, row.height);
    return {cells, height: Math.max(height, 2), header: row.header, cantSplit: row.cantSplit, exact: row.exact, index: rowIndex};
  });
  return {type: 'table', rows, grid, lefts, origin, width, borders: block.borders, rowCount: rows.length};
}

/** The border of a cell side: its own, else the table's outer or inner border. */
function borderOf(table, row, cell, side) {
  const own = cell.borders[side];
  if (own !== undefined) return own;
  const lastColumn = cell.column + cell.span >= table.grid.length;
  const edge = side === 'top' ? row.index === 0 : side === 'bottom' ? row.index === table.rowCount - 1 : side === 'left' ? cell.column === 0 : lastColumn;
  const name = edge ? side : side === 'top' || side === 'bottom' ? 'insideH' : 'insideV';
  return table.borders[name] ?? null;
}

/** The items of a row, or of a part of it, at `top` with the height `height`; `part` selects the boxes of each cell. */
function rowItems(table, row, top, height, part) {
  const items = [];
  row.cells.forEach((cell, index) => {
    const x = table.origin + cell.x;
    if (cell.shade) items.push({k: 'r', x, y: top, w: cell.w, h: height, color: cell.shade});
    const boxes = part ? part[index] : cell.boxes;
    let shift = cell.margins.top;
    if (!part && (cell.valign === 'center' || cell.valign === 'bottom') && height > cell.contentHeight + cell.margins.top + cell.margins.bottom) {
      const slack = height - cell.contentHeight - cell.margins.top - cell.margins.bottom;
      shift += cell.valign === 'center' ? slack / 2 : slack;
    }
    for (const box of boxes) {
      for (const item of box.items) items.push({...item, x: item.x + x + cell.margins.left, y: item.y + top + shift + box.y});
    }
    for (const side of ['top', 'bottom', 'left', 'right']) {
      if (side === 'top' && cell.merge === 'continue') continue;
      const border = borderOf(table, row, cell, side);
      if (!border) continue;
      const x1 = side === 'right' ? x + cell.w : x;
      const y1 = side === 'bottom' ? top + height : top;
      items.push(side === 'top' || side === 'bottom'
        ? {k: 'l', x1: x, y1, x2: x + cell.w, y2: y1, w: border.width, color: border.color}
        : {k: 'l', x1, y1: top, x2: x1, y2: top + height, w: border.width, color: border.color});
    }
  });
  return items;
}

// ---- pages ----

export function layoutDocument(model, env) {
  const pages = [];
  const paragraphs = [];
  const headings = [];
  let truncated = model.truncated;
  let section = model.sections[0].props;
  let page = null;
  let y = 0;
  let forcedBreak = false;
  let inheritedHeader = {};
  let inheritedFooter = {};

  const content = () => ({left: section.left, right: section.width - section.right, top: section.top, bottom: section.height - section.bottom});
  const newPage = () => {
    if (pages.length >= maxPages) {
      truncated = true;
      return false;
    }
    page = {width: section.width, height: section.height, items: [], section, refs: {headers: {...inheritedHeader}, footers: {...inheritedFooter}}, number: pages.length + 1};
    pages.push(page);
    y = section.top;
    forcedBreak = false;
    return true;
  };
  const place = (items, dx, dy) => {
    for (const item of items) {
      const moved = {...item, page: pages.length - 1};
      if (item.k === 'l') {
        moved.x1 = item.x1 + dx; moved.x2 = item.x2 + dx; moved.y1 = item.y1 + dy; moved.y2 = item.y2 + dy;
      } else {
        moved.x = item.x + dx;
        moved.y = item.y + dy;
      }
      page.items.push(moved);
      if (item.k === 't' && item.para >= 0) paragraphs[item.para].items.push(moved);
    }
  };

  const placeParagraph = (flow, next) => {
    const area = content();
    if (!page && !newPage()) return false;
    const lines = flow.lines;
    const total = sum(lines.map(line => line.h));
    const pageHeight = area.bottom - area.top;
    const atTop = () => y <= area.top + .5;
    if ((flow.pageBreakBefore && !atTop()) || forcedBreak) {
      if (!atTop() || forcedBreak) if (!newPage()) return false;
    }
    // Keeping with the next paragraph: this one must fit with the start of the next.
    let need = (atTop() ? 0 : flow.before) + (flow.keepLines ? total : lines[0].h + (lines[1] && flow.widow ? lines[1].h : 0));
    if (flow.keepNext && next) {
      const first = next.type === 'para' ? next.lines[0].h + next.before : next.rows?.[0]?.height ?? 0;
      need = (atTop() ? 0 : flow.before) + total + first;
    }
    if (flow.keepLines || flow.keepNext) {
      if (y + need > area.bottom + .5 && !atTop() && need <= pageHeight) if (!newPage()) return false;
    }
    if (!atTop()) y += flow.before;
    let index = 0;
    while (index < lines.length) {
      if (forcedBreak && !newPage()) return false;
      let fit = 0;
      let used = 0;
      while (index + fit < lines.length && y + used + lines[index + fit].h <= area.bottom + .5) {
        used += lines[index + fit].h;
        fit++;
      }
      if (index + fit < lines.length) {
        // The paragraph goes on on the next page: no lone first line below, no lone last line above.
        const remaining = lines.length - index;
        if (flow.widow && fit === 1 && index === 0 && remaining >= 2 && !atTop()) fit = 0;
        else if (flow.widow && remaining - fit === 1 && fit >= 2) { fit--; used -= lines[index + fit].h; }
      }
      if (fit === 0) {
        if (atTop() && index < lines.length) {
          // A line taller than a page is placed anyway.
          fit = 1;
          used = lines[index].h;
        } else {
          if (!newPage()) return false;
          continue;
        }
      }
      // A page break inside the paragraph ends the part placed here.
      const hard = lines.findIndex((line, i) => i >= index && i < index + fit && line.breakAfter);
      if (hard >= 0) {
        fit = hard - index + 1;
        used = sum(lines.slice(index, index + fit).map(line => line.h));
      }
      const slice = lines.slice(index, index + fit);
      if (flow.shade) place([{k: 'r', x: 0, y: 0, w: area.right - area.left - flow.right - flow.left, h: used, color: flow.shade}], area.left + flow.left, y);
      let top = y;
      slice.forEach(line => {
        place(line.items, area.left, top);
        top += line.h;
      });
      if (flow.borders && index === 0 && flow.borders.top) place([{k: 'l', x1: 0, y1: 0, x2: area.right - area.left, y2: 0, w: flow.borders.top.width, color: flow.borders.top.color}], area.left, y);
      if (flow.borders && index + fit >= lines.length && flow.borders.bottom) place([{k: 'l', x1: 0, y1: 0, x2: area.right - area.left, y2: 0, w: flow.borders.bottom.width, color: flow.borders.bottom.color}], area.left, y + used);
      if (index === 0 && flow.outline !== undefined && flow.outline < 3 && flow.text.trim()) {
        headings.push({level: flow.outline + 1, text: (flow.label ? flow.label + ' ' : '') + flow.text.trim(), page: pages.length - 1, y, para: flow.para});
      }
      y += used;
      index += fit;
      if (slice.some(line => line.breakAfter)) forcedBreak = true;
    }
    y += flow.after;
    return true;
  };
  const placeTable = flow => {
    const area = content();
    if (!page && !newPage()) return false;
    const headerRows = [];
    for (const row of flow.rows) {
      if (!row.header) break;
      headerRows.push(row);
    }
    const headerHeight = sum(headerRows.map(row => row.height));
    let base = area.top;
    const placeRow = (row, part, height) => {
      place(rowItems(flow, row, 0, height, part), area.left, y);
      y += height;
    };
    // A new page for a row; a table that goes on repeats its heading rows there.
    const nextPage = row => {
      if (!newPage()) return false;
      base = y;
      if (headerRows.length && !row.header) {
        for (const header of headerRows) placeRow(header, undefined, header.height);
        base = y;
      }
      return true;
    };
    for (const row of flow.rows) {
      if (forcedBreak && !nextPage(row)) return false;
      let piece = row;
      for (;;) {
        const room = area.bottom - y;
        if (piece.height <= room + .5) {
          placeRow(piece, undefined, piece.height);
          break;
        }
        const top = y <= base + .5;
        const fresh = piece.height <= area.bottom - area.top - (row.header ? 0 : headerHeight);
        if (!top && (piece.cantSplit || piece.exact || fresh)) {
          if (!nextPage(row)) return false;
          continue;
        }
        // A row taller than the space left is cut between the lines of its cells.
        const cut = splitRow(piece, room);
        if (!cut) {
          if (top) {
            placeRow(piece, undefined, piece.height);
            break;
          }
          if (!nextPage(row)) return false;
          continue;
        }
        placeRow(piece, cut.part, cut.height);
        if (!cut.rest) break;
        piece = cut.rest;
        if (!nextPage(row)) return false;
      }
    }
    return true;
  };

  /** The part of a row that fits `room`, as boxes per cell, with what is left of the row; null if nothing fits. */
  const splitRow = (row, room) => {
    const part = [];
    const restBoxes = [];
    let used = 0;
    let moved = false;
    for (const cell of row.cells) {
      const limit = room - cell.margins.top - cell.margins.bottom;
      const head = [];
      const tail = [];
      for (const box of cell.boxes) (box.y + box.h <= limit + .01 && !tail.length ? head : tail).push(box);
      part.push(head);
      restBoxes.push(tail);
      if (head.length) moved = true;
      used = Math.max(used, head.length ? head[head.length - 1].y + head[head.length - 1].h + cell.margins.top + cell.margins.bottom : 0);
    }
    if (!moved) return null;
    const remaining = restBoxes.some(list => list.length);
    if (!remaining) return {part, height: Math.max(used, 2), rest: null};
    const rest = {
      ...row,
      cells: row.cells.map((cell, i) => {
        const tail = restBoxes[i];
        const origin = tail.length ? tail[0].y : 0;
        const boxes = tail.map(box => ({...box, y: box.y - origin}));
        const contentHeight = boxes.length ? boxes[boxes.length - 1].y + boxes[boxes.length - 1].h : 0;
        return {...cell, boxes, contentHeight};
      }),
    };
    rest.height = Math.max(2, ...rest.cells.map(cell => cell.contentHeight + cell.margins.top + cell.margins.bottom));
    return {part, height: Math.max(used, 2), rest};
  };

  // ---- the sections in order ----
  const ctx = {paragraphs, fieldText: () => ''};
  model.sections.forEach((entry, sectionIndex) => {
    if (truncated && pages.length >= maxPages) return;
    section = entry.props;
    const sameSize = page && page.width === section.width && page.height === section.height;
    inheritedHeader = {...inheritedHeader, ...section.headers};
    inheritedFooter = {...inheritedFooter, ...section.footers};
    if (sectionIndex === 0) page = null;
    else if (!(section.type === 'continuous' && sameSize)) {
      page = null;
    }
    const area = content();
    const width = area.right - area.left;
    const flows = [];
    for (const block of entry.blocks) {
      if (block.type === 'p') flows.push(flowParagraph(block, width, env, ctx));
      else flows.push(flowTable(block, width, env, ctx));
    }
    if (!page) {
      if (!newPage()) return;
    }
    flows.forEach((flow, i) => {
      if (pages.length >= maxPages) return;
      const next = flows[i + 1];
      if (flow.type === 'para') placeParagraph(flow, next);
      else placeTable(flow);
    });
  });

  // Empty paragraphs at the very end must not leave a page of nothing behind.
  // A white fill alone (a shaded empty paragraph) leaves nothing to see either.
  const blank = page => page.items.every(item => item.k === 'r' && /^#f{6}$/i.test(item.color));
  while (pages.length > 1 && blank(pages[pages.length - 1])) pages.pop();

  // ---- headers and footers: laid out per page, because they can hold the page number ----
  const total = pages.length;
  const cache = new Map();
  pages.forEach((entry, index) => {
    const first = entry.section.titlePage && (index === 0 || pages[index - 1].section !== entry.section);
    for (const [kind, store, group] of [['header', model.headers, entry.refs.headers], ['footer', model.footers, entry.refs.footers]]) {
      const id = first ? group.first : group.default;
      const blocks = id ? store.get(id) : undefined;
      if (!blocks) continue;
      const key = `${kind}|${id}|${index + 1}`;
      const width = entry.width - entry.section.left - entry.section.right;
      const fieldText = type => String(type === 'page' ? index + 1 : total);
      let result = cache.get(key);
      if (!result) {
        const laid = stack(blocks.map(block => ({...block})), width, env, {paragraphs: null, fieldText});
        result = laid;
        cache.set(key, result);
      }
      const top = kind === 'header' ? entry.section.header : entry.height - entry.section.footer - result.height;
      for (const box of result.boxes) {
        for (const item of box.items) {
          entry.items.push({...item, x: item.x + entry.section.left, y: item.y + top + box.y, para: -1, page: index});
        }
      }
    }
  });
  return {pages, paragraphs, headings, truncated};
}
