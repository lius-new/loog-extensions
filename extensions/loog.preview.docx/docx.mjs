// Reads a .docx package into a model the layout can place: sections of blocks (paragraphs and tables)
// whose runs already carry their resolved formatting. Tracked changes are read as their final text.
// Everything the preview does not draw (comments, footnotes, fields' codes) is left out here.
import yauzl from 'yauzl';
import {openZip} from './zip.mjs';
import {child, children, parseXml} from './xml.mjs';

const maxXmlBytes = 128 * 1024 * 1024;
const maxParts = 8192;
const maxImageBytes = 24 * 1024 * 1024;
const maxImageTotal = 96 * 1024 * 1024;
const maxBlocks = 250_000;
const imageTypes = /\.(png|jpe?g|gif|bmp|webp)$/;

// ---- the package ----

/** The XML and relationship parts, and the images, of the .docx archive, by lower-case part name. */
export async function readPackage(source) {
  const head = source.read(0, 8);
  if (head.length >= 8 && head.readUInt32LE(0) === 0xe011cfd0) {
    throw new Error('Password-protected and legacy Word files cannot be previewed.');
  }
  if (head.length < 4 || head.readUInt32LE(0) !== 0x04034b50) {
    throw new Error('Open an unencrypted .docx document to preview it.');
  }
  const archive = await openZip(yauzl, source);
  try {
    if (archive.entryCount > maxParts) throw new Error('The document contains too many parts to preview.');
    const parts = new Map();
    const images = new Map();
    let xmlSize = 0;
    let imageSize = 0;
    for await (const entry of archive.eachEntry()) {
      const name = entry.fileName.toLowerCase();
      const isXml = name.endsWith('.xml') || name.endsWith('.rels');
      const isImage = name.startsWith('word/') && imageTypes.test(name);
      if (!isXml && !isImage) continue;
      if (parts.has(name) || images.has(name)) throw new Error('The document contains duplicate parts.');
      if (isXml) {
        xmlSize += entry.uncompressedSize;
        if (xmlSize > maxXmlBytes) throw new Error('The document exceeds the 128 MiB limit for expanded XML.');
      } else {
        if (entry.uncompressedSize > maxImageBytes || imageSize + entry.uncompressedSize > maxImageTotal) continue;
        imageSize += entry.uncompressedSize;
      }
      const stream = await archive.openReadStreamPromise(entry);
      const content = Buffer.allocUnsafe(entry.uncompressedSize);
      let offset = 0;
      for await (const chunk of stream) {
        if (offset + chunk.length > content.length) throw new Error('Invalid document part size.');
        offset += chunk.copy(content, offset);
      }
      if (offset !== content.length) throw new Error('Incomplete document part.');
      (isXml ? parts : images).set(name, content);
    }
    return {parts, images};
  } finally {
    archive.close();
  }
}

/** A part name from a relationship target written relative to the part that holds it. */
function resolve(base, target) {
  if (target.startsWith('/')) return target.slice(1).toLowerCase();
  const names = base.split('/').slice(0, -1);
  for (const segment of target.split('/')) {
    if (segment === '..') names.pop();
    else if (segment !== '.' && segment !== '') names.push(segment);
  }
  return names.join('/').toLowerCase();
}

function relationships(pkg, partName) {
  const slash = partName.lastIndexOf('/');
  const file = `${partName.slice(0, slash + 1)}_rels/${partName.slice(slash + 1)}.rels`;
  const buffer = pkg.parts.get(file);
  const map = new Map();
  if (!buffer) return map;
  for (const rel of children(parseXml(buffer), 'Relationship')) {
    const {Id: id, Type: type, Target: target, TargetMode: mode} = rel.attrs;
    if (id && target) map.set(id, {type: type ?? '', target: mode === 'External' ? null : resolve(partName, target)});
  }
  return map;
}

const byType = (rels, suffix) => [...rels.values()].find(rel => rel.type.endsWith(suffix))?.target;

// ---- units and values ----

const twips = value => (value === undefined || value === '' || Number.isNaN(Number(value)) ? undefined : Number(value) / 20);
const number = value => (value === undefined || Number.isNaN(Number(value)) ? undefined : Number(value));
const val = node => node?.attrs['w:val'];
const on = node => node !== undefined && !['0', 'false', 'off'].includes(val(node) ?? '1');
const hex = value => (/^[0-9a-fA-F]{6}$/.test(value ?? '') ? '#' + value.toLowerCase() : undefined);

const highlights = {
  yellow: '#ffff00', green: '#00ff00', cyan: '#00ffff', magenta: '#ff00ff', blue: '#0000ff', red: '#ff0000',
  darkBlue: '#000080', darkCyan: '#008080', darkGreen: '#008000', darkMagenta: '#800080', darkRed: '#800000',
  darkYellow: '#808000', darkGray: '#808080', lightGray: '#c0c0c0', black: '#000000', white: '#ffffff',
};

const sizeLimit = value => (value > 0 && value <= 1638 ? value : undefined);

// ---- run and paragraph properties ----

function readRPr(node, theme) {
  const rp = {};
  if (!node) return rp;
  for (const kid of node.kids) {
    switch (kid.name) {
      case 'w:rFonts': {
        const a = kid.attrs;
        const pick = (plain, themed) => a[plain] ?? (a[themed] ? theme[a[themed]] : undefined);
        rp.font = {
          ascii: pick('w:ascii', 'w:asciiTheme'), hAnsi: pick('w:hAnsi', 'w:hAnsiTheme'),
          eastAsia: pick('w:eastAsia', 'w:eastAsiaTheme'), cs: pick('w:cs', 'w:cstheme'),
        };
        break;
      }
      case 'w:sz': rp.size = sizeLimit(number(val(kid)) / 2); break;
      case 'w:b': rp.bold = on(kid); break;
      case 'w:i': rp.italic = on(kid); break;
      case 'w:u': rp.underline = val(kid) && val(kid) !== 'none'; break;
      case 'w:strike': case 'w:dstrike': rp.strike = on(kid); break;
      case 'w:color': rp.color = hex(val(kid)) ?? (val(kid) === 'auto' ? null : undefined); break;
      case 'w:highlight': rp.highlight = highlights[val(kid)] ?? null; break;
      case 'w:caps': rp.caps = on(kid); break;
      case 'w:smallCaps': rp.smallCaps = on(kid); break;
      case 'w:vertAlign': rp.vertAlign = val(kid); break;
      case 'w:vanish': rp.vanish = on(kid); break;
      case 'w:shd': rp.shade = hex(kid.attrs['w:fill']); break;
      default:
    }
  }
  for (const key of Object.keys(rp)) if (rp[key] === undefined) delete rp[key];
  return rp;
}

function readBorder(node) {
  if (!node) return undefined;
  const style = node.attrs['w:val'];
  if (!style || style === 'nil' || style === 'none') return null;
  return {width: Math.max(.25, (number(node.attrs['w:sz']) ?? 4) / 8), color: hex(node.attrs['w:color']) ?? '#000000'};
}

function readBorders(node, names) {
  const borders = {};
  if (!node) return borders;
  for (const name of names) {
    const border = readBorder(child(node, 'w:' + name));
    if (border !== undefined) borders[name] = border;
  }
  return borders;
}

function readPPr(node, theme) {
  const pp = {};
  if (!node) return pp;
  for (const kid of node.kids) {
    const a = kid.attrs;
    switch (kid.name) {
      case 'w:pStyle': pp.styleId = val(kid); break;
      case 'w:jc': pp.jc = val(kid); break;
      case 'w:ind':
        pp.ind = {
          left: twips(a['w:left'] ?? a['w:start']), right: twips(a['w:right'] ?? a['w:end']),
          firstLine: twips(a['w:firstLine']), hanging: twips(a['w:hanging']),
        };
        break;
      case 'w:spacing':
        pp.spacing = {
          before: a['w:beforeAutospacing'] === '1' ? 14 : twips(a['w:before']),
          after: a['w:afterAutospacing'] === '1' ? 14 : twips(a['w:after']),
          line: number(a['w:line']), lineRule: a['w:lineRule'],
        };
        break;
      case 'w:keepNext': pp.keepNext = on(kid); break;
      case 'w:keepLines': pp.keepLines = on(kid); break;
      case 'w:pageBreakBefore': pp.pageBreakBefore = on(kid); break;
      case 'w:widowControl': pp.widowControl = on(kid); break;
      case 'w:outlineLvl': pp.outline = number(val(kid)); break;
      case 'w:numPr': {
        const id = val(child(kid, 'w:numId'));
        if (id !== undefined) pp.numId = id;
        const level = val(child(kid, 'w:ilvl'));
        if (level !== undefined) pp.ilvl = number(level);
        break;
      }
      case 'w:shd': pp.shade = hex(a['w:fill']); break;
      case 'w:pBdr': pp.borders = readBorders(kid, ['top', 'bottom', 'left', 'right']); break;
      case 'w:tabs':
        pp.tabs = children(kid, 'w:tab').map(tab => ({
          pos: twips(tab.attrs['w:pos']), kind: tab.attrs['w:val'] ?? 'left', leader: tab.attrs['w:leader'] ?? 'none',
        })).filter(tab => tab.pos !== undefined && tab.kind !== 'clear');
        break;
      case 'w:rPr': pp.markRun = readRPr(kid, theme); break;
      default:
    }
  }
  for (const key of Object.keys(pp)) if (pp[key] === undefined) delete pp[key];
  return pp;
}

const defined = object => Object.fromEntries(Object.entries(object ?? {}).filter(([, value]) => value !== undefined));

const mergeParagraph = (base, over) => ({
  ...base, ...over,
  ind: {...base.ind, ...defined(over.ind)},
  spacing: {...base.spacing, ...defined(over.spacing)},
});

const mergeRun = (base, over) => {
  const merged = {...base, ...over};
  if (base.font || over.font) merged.font = {...base.font, ...defined(over.font)};
  return merged;
};

// ---- styles, numbering, theme ----

function readTheme(root) {
  const theme = {};
  const scheme = child(child(root, 'a:themeElements'), 'a:fontScheme');
  for (const kind of ['major', 'minor']) {
    const node = child(scheme, `a:${kind}Font`);
    const latin = child(node, 'a:latin')?.attrs.typeface;
    const east = child(node, 'a:ea')?.attrs.typeface;
    if (latin) theme[kind + 'Ascii'] = theme[kind + 'HAnsi'] = latin;
    if (east) theme[kind + 'EastAsia'] = east;
  }
  return theme;
}

class Styles {
  constructor(root, theme) {
    this.styles = new Map();
    this.defaultParagraph = undefined;
    this.defaultTable = undefined;
    this.theme = theme;
    this.docRun = {};
    this.docParagraph = {};
    if (!root) return;
    const defaults = child(root, 'w:docDefaults');
    this.docRun = readRPr(child(child(defaults, 'w:rPrDefault'), 'w:rPr'), theme);
    this.docParagraph = readPPr(child(child(defaults, 'w:pPrDefault'), 'w:pPr'), theme);
    for (const node of children(root, 'w:style')) {
      const id = node.attrs['w:styleId'];
      if (!id) continue;
      const type = node.attrs['w:type'];
      const conditional = {};
      for (const part of children(node, 'w:tblStylePr')) {
        conditional[part.attrs['w:type']] = {
          rPr: readRPr(child(part, 'w:rPr'), theme),
          pPr: readPPr(child(part, 'w:pPr'), theme),
          shade: hex(child(child(part, 'w:tcPr'), 'w:shd')?.attrs['w:fill']),
          borders: readBorders(child(child(part, 'w:tcPr'), 'w:tcBorders'), ['top', 'bottom', 'left', 'right']),
        };
      }
      const tblPr = child(node, 'w:tblPr');
      this.styles.set(id, {
        id, type, name: val(child(node, 'w:name')) ?? id, basedOn: val(child(node, 'w:basedOn')),
        pPr: readPPr(child(node, 'w:pPr'), theme), rPr: readRPr(child(node, 'w:rPr'), theme),
        tblBorders: readBorders(child(tblPr, 'w:tblBorders'), ['top', 'bottom', 'left', 'right', 'insideH', 'insideV']),
        cellMar: readMargins(child(tblPr, 'w:tblCellMar')),
        shade: hex(child(child(node, 'w:tcPr'), 'w:shd')?.attrs['w:fill']),
        conditional,
      });
      if (node.attrs['w:default'] === '1' && type === 'paragraph') this.defaultParagraph = id;
      if (node.attrs['w:default'] === '1' && type === 'table') this.defaultTable = id;
    }
  }

  /** The styles from the oldest ancestor to the style itself. */
  chain(id) {
    const out = [];
    const seen = new Set();
    for (let style = this.styles.get(id); style && !seen.has(style.id); style = this.styles.get(style.basedOn)) {
      seen.add(style.id);
      out.unshift(style);
    }
    return out;
  }

  /** The paragraph style's properties; `rp` is the run formatting it adds to the document defaults. */
  paragraph(id) {
    let pp = this.docParagraph;
    let rp = {};
    for (const style of this.chain(id ?? this.defaultParagraph)) {
      pp = mergeParagraph(pp, style.pPr);
      rp = mergeRun(rp, style.rPr);
    }
    return {pp, rp};
  }

  character(id) {
    let rp = {};
    for (const style of this.chain(id)) rp = mergeRun(rp, style.rPr);
    return rp;
  }

  /** The table style's own properties, merged down its chain. */
  table(id) {
    const out = {borders: {}, cellMar: {}, shade: undefined, rPr: {}, conditional: {}};
    for (const style of this.chain(id ?? this.defaultTable)) {
      Object.assign(out.borders, style.tblBorders);
      Object.assign(out.cellMar, style.cellMar);
      if (style.shade) out.shade = style.shade;
      out.rPr = mergeRun(out.rPr, style.rPr);
      for (const [kind, part] of Object.entries(style.conditional)) out.conditional[kind] = {...out.conditional[kind], ...part};
    }
    return out;
  }

  /** The outline level, 0 to 8, of a paragraph style that is a heading. */
  headingLevel(id, pp) {
    if (pp.outline !== undefined && pp.outline >= 0 && pp.outline < 9) return pp.outline;
    const style = this.styles.get(id);
    const match = /^heading\s*([1-9])$/i.exec(style?.name ?? '') ?? /^heading([1-9])$/i.exec(id ?? '');
    return match ? Number(match[1]) - 1 : undefined;
  }
}

function readMargins(node) {
  if (!node) return {};
  const side = name => twips(child(node, 'w:' + name)?.attrs['w:w'] ?? child(node, 'w:' + (name === 'left' ? 'start' : name === 'right' ? 'end' : name))?.attrs['w:w']);
  const out = {top: side('top'), left: side('left'), bottom: side('bottom'), right: side('right')};
  for (const key of Object.keys(out)) if (out[key] === undefined) delete out[key];
  return out;
}

const symbolBullets = {'': '•', '': '▪', '': '▸', '': '✓', '': '❖', '': '◦', '§': '▪', 'o': '◦'};

const roman = [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']];

function format(value, kind) {
  switch (kind) {
    case 'decimalZero': return String(value).padStart(2, '0');
    case 'lowerLetter': case 'upperLetter': {
      let text = '';
      for (let n = value; n > 0; n = Math.floor((n - 1) / 26)) text = String.fromCharCode(97 + (n - 1) % 26) + text;
      return kind === 'upperLetter' ? text.toUpperCase() : text;
    }
    case 'lowerRoman': case 'upperRoman': {
      let text = '';
      let rest = Math.min(value, 3999);
      for (const [size, glyph] of roman) while (rest >= size) { text += glyph; rest -= size; }
      return kind === 'upperRoman' ? text.toUpperCase() : text;
    }
    case 'ordinal': return value + (value % 100 >= 11 && value % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][value % 10] ?? 'th');
    case 'none': return '';
    default: return String(value);
  }
}

class Numbering {
  constructor(root, theme) {
    this.abstracts = new Map();
    this.nums = new Map();
    this.counters = new Map();
    this.started = new Set();
    if (!root) return;
    for (const node of children(root, 'w:abstractNum')) {
      const levels = new Map();
      for (const level of children(node, 'w:lvl')) {
        const index = number(level.attrs['w:ilvl']);
        if (index === undefined) continue;
        levels.set(index, {
          start: number(val(child(level, 'w:start'))) ?? 1, kind: val(child(level, 'w:numFmt')) ?? 'decimal',
          text: val(child(level, 'w:lvlText')) ?? '', suffix: val(child(level, 'w:suff')) ?? 'tab',
          pp: readPPr(child(level, 'w:pPr'), theme), rp: readRPr(child(level, 'w:rPr'), theme),
        });
      }
      this.abstracts.set(node.attrs['w:abstractNumId'], levels);
    }
    for (const node of children(root, 'w:num')) {
      const overrides = new Map();
      for (const item of children(node, 'w:lvlOverride')) {
        const start = number(val(child(item, 'w:startOverride')));
        if (start !== undefined) overrides.set(number(item.attrs['w:ilvl']), start);
      }
      this.nums.set(node.attrs['w:numId'], {abstract: val(child(node, 'w:abstractNumId')), overrides});
    }
  }

  /** The label for the next paragraph at a level of a list, or null when the list is unknown. */
  label(numId, ilvl) {
    const num = this.nums.get(numId);
    const levels = this.abstracts.get(num?.abstract);
    const level = levels?.get(ilvl);
    if (!level) return null;
    const counters = this.counters.get(num.abstract) ?? [];
    this.counters.set(num.abstract, counters);
    const key = numId + ':' + ilvl;
    const first = counters[ilvl] === undefined || (num.overrides.has(ilvl) && !this.started.has(key));
    counters[ilvl] = first ? (num.overrides.get(ilvl) ?? level.start) : counters[ilvl] + 1;
    this.started.add(key);
    counters.length = ilvl + 1;
    let text;
    if (level.kind === 'bullet') {
      text = level.text.length === 1 && (symbolBullets[level.text] ?? (/[-]/.test(level.text) ? '•' : level.text)) || '•';
    } else {
      text = level.text.replace(/%([1-9])/g, (whole, digit) => {
        const index = Number(digit) - 1;
        const other = levels.get(index);
        return format(counters[index] ?? other?.start ?? 1, other?.kind ?? 'decimal');
      });
    }
    return {text, suffix: level.suffix, pp: level.pp, rp: level.rp};
  }
}

// ---- the body ----

const drawingKinds = [
  ['c:chart', 'Chart'], ['dgm:relIds', 'Diagram'], ['wps:wsp', 'Shape'], ['wpg:wgp', 'Group of shapes'],
];

class Reader {
  constructor(pkg, styles, numbering, theme) {
    this.pkg = pkg;
    this.styles = styles;
    this.numbering = numbering;
    this.theme = theme;
    this.runCache = new Map();
    this.count = 0;
    this.truncated = false;
  }

  /** The formatting of a run: the document defaults, the table style, the paragraph style, the character style, the run itself. */
  runProps(paragraph, direct, ctx) {
    const key = `${paragraph.styleId}|${ctx.tableKey}|${JSON.stringify(direct)}`;
    let rp = this.runCache.get(key);
    if (rp) return rp;
    let merged = mergeRun(mergeRun(this.styles.docRun, ctx.tableRun), this.styles.paragraph(paragraph.styleId).rp);
    if (direct.styleId) merged = mergeRun(merged, this.styles.character(direct.styleId));
    rp = mergeRun(merged, direct.rp ?? {});
    this.runCache.set(key, rp);
    return rp;
  }

  readBody(body, ctx) {
    const blocks = [];
    const sections = [];
    for (const node of body.kids) {
      if (this.count++ > maxBlocks) {
        this.truncated = true;
        break;
      }
      if (node.name === 'w:p') {
        const block = this.paragraph(node, ctx);
        blocks.push(block);
        const sectPr = child(child(node, 'w:pPr'), 'w:sectPr');
        if (sectPr) {
          sections.push({props: readSection(sectPr), blocks: blocks.splice(0)});
        }
      } else if (node.name === 'w:tbl') {
        blocks.push(this.table(node, ctx));
      } else if (node.name === 'w:sdt') {
        const content = child(node, 'w:sdtContent');
        if (content) {
          const inner = this.readBody(content, ctx);
          blocks.push(...inner.sections.flatMap(section => section.blocks), ...inner.tail);
        }
      }
    }
    return {sections, tail: blocks};
  }

  paragraph(node, ctx) {
    const pPrNode = child(node, 'w:pPr');
    const direct = readPPr(pPrNode, this.theme);
    const {pp: styled} = this.styles.paragraph(direct.styleId);
    let pp = mergeParagraph(styled, direct);
    const outline = this.styles.headingLevel(direct.styleId ?? this.styles.defaultParagraph, pp);
    // A list level brings its own indents, unless the paragraph sets them itself.
    let label = null;
    if (pp.numId !== undefined && pp.numId !== '0') {
      const numbered = this.numbering.label(pp.numId, pp.ilvl ?? 0);
      if (numbered) {
        label = numbered;
        if (!direct.ind) pp = {...pp, ind: {...pp.ind, ...defined(numbered.pp.ind)}};
      }
    }
    const markRun = this.runProps(direct, {rp: direct.markRun ?? {}}, ctx);
    const state = {runs: [], paragraph: direct, ctx, fields: []};
    this.inline(node, state);
    return {
      type: 'p', pp, outline: outline !== undefined && !ctx.hf ? outline : undefined,
      label: label ? {text: label.text, suffix: label.suffix, rp: mergeRun(markRun, label.rp)} : null,
      runs: state.runs, markRun,
    };
  }

  inline(parent, state) {
    for (const node of parent.kids) {
      switch (node.name) {
        case 'w:r': this.run(node, state); break;
        case 'w:hyperlink': case 'w:ins': case 'w:moveTo': case 'w:smartTag': case 'w:sdtContent': case 'w:customXml':
          this.inline(node, state);
          break;
        case 'w:sdt': this.inline(child(node, 'w:sdtContent') ?? node, state); break;
        case 'w:fldSimple': {
          const type = fieldType(node.attrs['w:instr']);
          if (state.ctx.hf && type) {
            const rp = this.runProps(state.paragraph, {rp: readRPr(child(child(node, 'w:r'), 'w:rPr'), this.theme)}, state.ctx);
            state.runs.push({k: 'field', type, rp});
          } else this.inline(node, state);
          break;
        }
        case 'mc:AlternateContent': {
          const choice = child(node, 'mc:Choice') ?? child(node, 'mc:Fallback');
          if (choice) this.inline(choice, state);
          break;
        }
        default: // w:del, w:moveFrom, bookmarks, proofing marks and the rest carry no text to show
      }
    }
  }

  run(node, state) {
    const rPr = child(node, 'w:rPr');
    const direct = {rp: readRPr(rPr, this.theme), styleId: val(child(rPr, 'w:rStyle'))};
    const rp = this.runProps(state.paragraph, direct, state.ctx);
    if (rp.vanish) return;
    const push = item => {
      const field = state.fields[state.fields.length - 1];
      if (field?.phase === 'instr') return;
      if (field?.phase === 'result' && field.type) return; // a page number is drawn from the page itself
      state.runs.push(item);
    };
    const handle = kids => {
      for (const kid of kids) {
        switch (kid.name) {
          case 'w:t': if (kid.text) push({k: 'text', text: transform(kid.text, rp), rp}); break;
          case 'w:tab': case 'w:ptab': push({k: 'tab', rp}); break;
          case 'w:br': push({k: 'br', type: kid.attrs['w:type'] === 'page' || kid.attrs['w:type'] === 'column' ? 'page' : 'line', rp}); break;
          case 'w:cr': push({k: 'br', type: 'line', rp}); break;
          case 'w:noBreakHyphen': push({k: 'text', text: '‑', rp}); break;
          case 'w:sym': {
            const char = String.fromCodePoint(parseInt(kid.attrs['w:char'] ?? '25a1', 16) || 0x25a1);
            push({k: 'text', text: symbolBullets[char] ?? char, rp});
            break;
          }
          case 'w:fldChar': {
            const kind = kid.attrs['w:fldCharType'];
            if (kind === 'begin') state.fields.push({phase: 'instr', instr: '', type: undefined});
            else if (kind === 'separate') {
              const field = state.fields[state.fields.length - 1];
              if (field) {
                field.phase = 'result';
                field.type = state.ctx.hf ? fieldType(field.instr) : undefined;
                if (field.type) state.runs.push({k: 'field', type: field.type, rp});
              }
            } else if (kind === 'end') state.fields.pop();
            break;
          }
          case 'w:instrText': {
            const field = state.fields[state.fields.length - 1];
            if (field) field.instr += kid.text;
            break;
          }
          case 'w:drawing': this.drawing(kid, rp, push, state.ctx); break;
          case 'w:pict': case 'w:object': push({k: 'object', w: 96, h: 48, label: 'Embedded object', rp}); break;
          case 'mc:AlternateContent': {
            const choice = child(kid, 'mc:Choice') ?? child(kid, 'mc:Fallback');
            if (choice) handle(choice.kids);
            break;
          }
          default:
        }
      }
    };
    handle(node.kids);
  }

  drawing(node, rp, push, ctx) {
    const holder = child(node, 'wp:inline') ?? child(node, 'wp:anchor');
    if (!holder) return;
    const extent = child(holder, 'wp:extent');
    const width = Math.max(4, Math.min(5000, (number(extent?.attrs.cx) ?? 0) / 12700));
    const height = Math.max(4, Math.min(5000, (number(extent?.attrs.cy) ?? 0) / 12700));
    const properties = child(holder, 'wp:docPr');
    const alt = properties?.attrs.descr || properties?.attrs.title || properties?.attrs.name || '';
    const graphic = child(child(holder, 'a:graphic'), 'a:graphicData');
    const blip = find(graphic, 'a:blip');
    const embed = blip?.attrs['r:embed'];
    const target = embed ? ctx.rels.get(embed)?.target : undefined;
    if (target && this.pkg.images.has(target)) {
      push({k: 'image', ref: target, w: width, h: height, alt, rp});
      return;
    }
    const kind = drawingKinds.find(([name]) => find(graphic, name))?.[1] ?? (blip ? 'Picture' : 'Drawing');
    push({k: 'object', w: width, h: height, label: (alt ? alt + ' · ' : '') + kind, rp});
  }

  // ---- tables ----

  table(node, ctx) {
    const tblPr = child(node, 'w:tblPr');
    const style = this.styles.table(val(child(tblPr, 'w:tblStyle')));
    const look = child(tblPr, 'w:tblLook');
    const mask = number(look?.attrs['w:val']);
    const flag = (name, bit) => (look?.attrs['w:' + name] !== undefined ? look.attrs['w:' + name] === '1' || look.attrs['w:' + name] === 'true'
      : mask !== undefined ? Boolean(mask & bit) : name === 'firstRow');
    const options = {firstRow: flag('firstRow', 0x20), lastRow: flag('lastRow', 0x40), firstColumn: flag('firstColumn', 0x80)};
    const direct = readBorders(child(tblPr, 'w:tblBorders'), ['top', 'bottom', 'left', 'right', 'insideH', 'insideV']);
    const margins = {top: 0, left: 5.4, bottom: 0, right: 5.4, ...style.cellMar, ...readMargins(child(tblPr, 'w:tblCellMar'))};
    const width = child(tblPr, 'w:tblW');
    const grid = children(child(node, 'w:tblGrid'), 'w:gridCol').map(col => twips(col.attrs['w:w']) ?? 0);
    const rowNodes = children(node, 'w:tr');
    const rows = [];
    rowNodes.forEach((rowNode, rowIndex) => {
      const trPr = child(rowNode, 'w:trPr');
      const kind = options.firstRow && rowIndex === 0 ? 'firstRow' : options.lastRow && rowIndex === rowNodes.length - 1 ? 'lastRow' : undefined;
      const height = child(trPr, 'w:trHeight');
      const cells = [];
      let column = 0;
      for (const cellNode of children(rowNode, 'w:tc')) {
        const tcPr = child(cellNode, 'w:tcPr');
        const span = Math.max(1, number(val(child(tcPr, 'w:gridSpan'))) ?? 1);
        const merge = child(tcPr, 'w:vMerge');
        const conditional = [style.conditional[kind], options.firstColumn && column === 0 ? style.conditional.firstCol : undefined].filter(Boolean);
        const tableRun = conditional.reduce((run, part) => mergeRun(run, part.rPr), style.rPr);
        const cellCtx = {...ctx, tableRun: mergeRun(ctx.tableRun, tableRun), tableKey: ctx.tableKey + '|' + rowIndex + ':' + (kind ?? '') + (options.firstColumn && column === 0 ? 'c' : '')};
        const inner = this.readBody(cellNode, cellCtx);
        const blocks = [...inner.sections.flatMap(section => section.blocks), ...inner.tail];
        cells.push({
          column, span, blocks: blocks.length ? blocks : [emptyParagraph()],
          merge: merge ? (merge.attrs['w:val'] === 'restart' ? 'restart' : 'continue') : null,
          width: twips(child(tcPr, 'w:tcW')?.attrs['w:w']),
          shade: hex(child(tcPr, 'w:shd')?.attrs['w:fill']) ?? conditional.map(part => part.shade).filter(Boolean).pop() ?? style.shade,
          borders: {...conditional.reduce((all, part) => ({...all, ...part.borders}), {}), ...readBorders(child(tcPr, 'w:tcBorders'), ['top', 'bottom', 'left', 'right'])},
          valign: val(child(tcPr, 'w:vAlign')),
          margins: readMargins(child(tcPr, 'w:tcMar')),
        });
        column += span;
      }
      rows.push({
        cells, height: twips(height?.attrs['w:val']), exact: height?.attrs['w:hRule'] === 'exact',
        header: on(child(trPr, 'w:tblHeader')), cantSplit: on(child(trPr, 'w:cantSplit')),
      });
    });
    return {
      type: 'table', grid, rows, margins, borders: {...style.borders, ...direct},
      width: child(tblPr, 'w:tblW') && width.attrs['w:type'] === 'dxa' ? twips(width.attrs['w:w']) : undefined,
      indent: twips(child(tblPr, 'w:tblInd')?.attrs['w:w']) ?? 0, jc: val(child(tblPr, 'w:jc')),
    };
  }
}

const emptyParagraph = () => ({type: 'p', pp: {}, outline: undefined, label: null, runs: [], markRun: {}});

function find(node, name) {
  if (!node) return undefined;
  for (const kid of node.kids) {
    if (kid.name === name) return kid;
    const found = find(kid, name);
    if (found) return found;
  }
  return undefined;
}

function fieldType(instruction = '') {
  const word = instruction.trim().split(/\s+/)[0]?.toUpperCase();
  return word === 'PAGE' ? 'page' : word === 'NUMPAGES' ? 'pages' : undefined;
}

function transform(text, rp) {
  return rp.caps || rp.smallCaps ? text.toUpperCase() : text;
}

function readSection(node) {
  const size = child(node, 'w:pgSz');
  const margin = child(node, 'w:pgMar');
  const refs = (name) => {
    const out = {};
    for (const ref of children(node, name)) out[ref.attrs['w:type'] ?? 'default'] = ref.attrs['r:id'];
    return out;
  };
  const a = size?.attrs ?? {};
  const m = margin?.attrs ?? {};
  const landscape = a['w:orient'] === 'landscape';
  let width = twips(a['w:w']) ?? 612;
  let height = twips(a['w:h']) ?? 792;
  if (landscape && width < height) [width, height] = [height, width];
  const clampPage = value => Math.min(Math.max(value, 72), 4000);
  width = clampPage(width);
  height = clampPage(height);
  const edge = (name, fallback) => Math.max(0, Math.min(twips(m[name]) ?? fallback, name === 'w:left' || name === 'w:right' ? width / 3 : height / 3));
  return {
    width, height, top: edge('w:top', 72), right: edge('w:right', 72), bottom: edge('w:bottom', 72), left: edge('w:left', 72),
    header: twips(m['w:header']) ?? 36, footer: twips(m['w:footer']) ?? 36,
    titlePage: on(child(node, 'w:titlePg')), type: val(child(node, 'w:type')) ?? 'nextPage',
    headers: refs('w:headerReference'), footers: refs('w:footerReference'),
  };
}

// ---- the document ----

/**
 * Reads the document into `{sections, headers, footers, images, truncated}`. Each section has the page
 * setup and its blocks; `headers` and `footers` are the blocks of those parts by relationship id.
 */
export function readDocument(pkg) {
  const types = pkg.parts.get('[content_types].xml')?.toString('utf8') ?? '';
  if (!/wordprocessingml\.(document|template)[.\w]*\+xml/i.test(types)) throw new Error('This file is not a .docx document.');
  // The main part is the one the package's own relationships name; renamed or Strict files differ from word/document.xml.
  let mainName = 'word/document.xml';
  const rootRels = pkg.parts.get('_rels/.rels');
  if (rootRels) {
    for (const rel of children(parseXml(rootRels), 'Relationship')) {
      if (rel.attrs.Type?.endsWith('/officeDocument') && rel.attrs.Target) mainName = resolve('x', rel.attrs.Target);
    }
  }
  const mainBuffer = pkg.parts.get(mainName);
  if (!mainBuffer) throw new Error('This file is not a .docx document.');
  const rels = relationships(pkg, mainName);
  const part = name => (name && pkg.parts.has(name) ? parseXml(pkg.parts.get(name)) : undefined);
  const theme = readTheme(part(byType(rels, '/theme')) ?? {kids: []});
  const styles = new Styles(part(byType(rels, '/styles')), theme);
  const numbering = new Numbering(part(byType(rels, '/numbering')), theme);
  const reader = new Reader(pkg, styles, numbering, theme);
  const document = parseXml(mainBuffer);
  const body = child(document, 'w:body');
  if (!body) throw new Error('The document has no body.');
  const ctx = {rels, tableRun: {}, tableKey: '', hf: false};
  const {sections, tail} = reader.readBody(body, ctx);
  const finalSection = readSection(child(body, 'w:sectPr') ?? {kids: [], attrs: {}});
  sections.push({props: finalSection, blocks: tail});
  // Word writes the properties of the section that ends at a paragraph in that paragraph; the
  // type that says how a section starts is the one of that section itself, which is what readSection returns.
  const headers = new Map();
  const footers = new Map();
  const readPart = (id, into, hf) => {
    if (!id || into.has(id)) return;
    const name = rels.get(id)?.target;
    const node = part(name);
    if (!node) return;
    const partRels = relationships(pkg, name);
    const blocks = reader.readBody(node, {rels: partRels, tableRun: {}, tableKey: hf, hf: true});
    into.set(id, [...blocks.sections.flatMap(section => section.blocks), ...blocks.tail]);
  };
  for (const section of sections) {
    for (const id of Object.values(section.props.headers)) readPart(id, headers, 'h');
    for (const id of Object.values(section.props.footers)) readPart(id, footers, 'f');
  }
  return {sections, headers, footers, images: pkg.images, truncated: reader.truncated};
}

/** Opens the bytes of a .docx file as a model. */
export async function openDocx(source) {
  return readDocument(await readPackage(source));
}
