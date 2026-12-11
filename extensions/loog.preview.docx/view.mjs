// The Word preview: the pages of a document in one scrolling column, a sidebar that lists the pages or the
// headings, the floating dock the PDF preview has, and Find. Everything is drawn into the frame.
import {createCanvas, GlobalFonts, loadImage} from '@napi-rs/canvas';
import {colors, fill, text, type, withAlpha} from './chrome.mjs';
import {Column, MARGIN, PAD, pageAt} from './column.mjs';
import {Dock} from './dock.mjs';
import {FindField} from './find.mjs';
import {drawIcon} from './icons.mjs';
import {paintThumb, scrollbar, SIZE as barSize} from './scrollbar.mjs';
import {layoutDocument} from './layout.mjs';
import {positive} from './link.mjs';

const railPadding = 10;
const thumbHeight = 118;
const thumbnailLimit = 48;
const bitmapLimit = 6_000_000; // a page larger than this many pixels is drawn straight into the frame
const bitmapBudget = 24_000_000; // pixels of rendered pages kept for scrolling back and forth
const imageLimit = 24; // decoded pictures kept
const matchLimit = 10_000;
const rowHeight = 26;
const notch = 36; // what the host reports for one wheel notch
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

/** A notch scrolls three times what the host reports; smooth scrolling is taken as sent. */
const wheelDistance = y => y !== 0 && Math.abs(y) % notch === 0 ? y * 3 : y;

function clip(context, x, y, width, height) {
  context.beginPath();
  context.rect(x, y, width, height);
  context.clip();
}

// ---- text: fonts, widths and heights ----

const serif = /times|cambria|georgia|garamond|palatino|book antiqua|bookman|century|constantia|minion|simsun|fangsong|kaiti|song|ming|宋|楷|仿宋|serif/i;
const sansStack = '"Segoe UI", "Calibri", "Arial", "Helvetica Neue", "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", "Noto Sans", sans-serif';
const serifStack = '"Cambria", "Georgia", "Times New Roman", "Songti SC", "SimSun", "Noto Serif CJK SC", "Noto Serif", serif';

/** Measures text for the layout and names the fonts the drawing uses, so the two agree. */
export class TextEnv {
  constructor() {
    this.context = createCanvas(1, 1).getContext('2d');
    this.stacks = new Map();
    this.widths = new Map();
    this.heights = new Map();
  }

  /** The font family list for a run: the document's fonts that are installed, then a fallback. */
  stack(rp) {
    const names = [rp.font?.ascii ?? rp.font?.hAnsi, rp.font?.eastAsia].filter(Boolean);
    const key = names.join('|');
    let stack = this.stacks.get(key);
    if (stack === undefined) {
      const installed = names.filter(name => GlobalFonts.has(name)).map(name => `"${name.replace(/"/g, '')}"`);
      stack = [...new Set(installed), names.some(name => serif.test(name)) ? serifStack : sansStack].join(', ');
      this.stacks.set(key, stack);
    }
    return stack;
  }

  font(rp, size) {
    return `${rp.italic ? 'italic ' : ''}${rp.bold ? '700' : '400'} ${size}px ${this.stack(rp)}`;
  }

  measure(rp, size, value) {
    const font = this.font(rp, size);
    const key = font + '\u0000' + value;
    let width = this.widths.get(key);
    if (width === undefined) {
      this.context.font = font;
      width = this.context.measureText(value).width;
      if (this.widths.size > 200_000) this.widths.clear();
      this.widths.set(key, width);
    }
    return width;
  }

  metrics(rp, size) {
    const font = this.font(rp, size);
    let metrics = this.heights.get(font);
    if (!metrics) {
      this.context.font = font;
      const m = this.context.measureText('Hg');
      metrics = {ascent: m.fontBoundingBoxAscent || size * .9, descent: m.fontBoundingBoxDescent || size * .25};
      this.heights.set(font, metrics);
    }
    return metrics;
  }
}

// ---- the view ----

export class DocxView {
  constructor(model, size, palette = colors) {
    this.model = model;
    this.size = size;
    this.colors = palette;
    this.env = new TextEnv();
    this.layout = layoutDocument(model, this.env);
    this.pages = this.layout.pages;
    this.headings = this.layout.headings;
    this.hasOutline = this.headings.length > 0;
    this.column = new Column(this.pages.map(page => ({width: page.width, height: page.height})));
    this.zoom = 100; // percent of the scale at which the first page fits the area
    this.wheelZoom = 0;
    this.sidebar = true;
    this.mode = this.hasOutline ? 'outline' : 'pages';
    this.folded = new Set();
    this.scrollY = 0; // px of the column above the top of the view
    this.x = 0; // sideways offset of the pages, only when they are wider than the area
    this.railOffset = 0;
    this.outlineOffset = 0;
    this.railPage = -1;
    this.pinned = null;
    this.selection = null; // {anchor, head}: positions in the text of the paragraphs, as {para, off}
    this.lastClick = null;
    this.dragPointer = null;
    this.copyText = null; // text waiting to be sent to the clipboard
    this.boxCache = new Map();
    this.words = new Intl.Segmenter(undefined, {granularity: 'word'});
    this.graphemes = new Intl.Segmenter(undefined, {granularity: 'grapheme'});
    this.goalX = null; // where the caret stays, in points, while it moves up and down
    this.pointerAt = null;
    this.drag = null;
    this.thumbnails = new Map();
    this.bitmaps = new Map();
    this.bitmapPixels = 0;
    this.images = new Map();
    this.dock = new Dock();
    this.notice = null; // a short message beside the file type, until the next tick
    this.linkWanted = false; // the user asked to copy a link to this place
    this.matches = [];
    this.more = false;
    this.current = -1;
    this.pageMatches = null;
    this.lowered = null;
    this.field = new FindField({changed: () => this.updateFind(), step: direction => this.nextMatch(direction)});
    this.base = null;
    this.baseKey = '';
  }

  /** What the host supports; the Find box copies and pastes only when it does. */
  set host(value) {
    this.field.host = value;
  }

  get host() {
    return this.field.host;
  }

  // ---- geometry ----

  /** A narrow window gets the sidebar over the pages instead of beside them. */
  get overlay() {
    return this.size.width < 560;
  }

  get railWidth() {
    if (!this.sidebar) return 0;
    return this.mode === 'outline' ? Math.min(244, Math.floor(this.size.width * .5)) : Math.min(130, Math.floor(this.size.width * .26));
  }

  get areaLeft() {
    return this.overlay ? 0 : this.railWidth;
  }

  get areaWidth() {
    return Math.max(1, this.size.width - this.areaLeft);
  }

  get geometry() {
    return this.column.layout(this.areaWidth, this.size.height, this.zoom);
  }

  get maxScroll() {
    return Math.max(0, this.geometry.total - this.size.height);
  }

  get limitX() {
    return Math.max(0, (this.geometry.width - this.areaWidth) / 2 + MARGIN / 2);
  }

  /** The page in view, 1-based: the one at the middle, but the first at the top and the last at the bottom. */
  get page() {
    const layout = this.geometry;
    if (this.scrollY <= 0) return 1;
    if (this.scrollY >= this.maxScroll) return layout.tops.length;
    return pageAt(layout, this.scrollY + this.size.height / 2) + 1;
  }

  visible() {
    const layout = this.geometry;
    return {first: pageAt(layout, this.scrollY), last: pageAt(layout, this.scrollY + this.size.height)};
  }

  /**
   * What is at the top of the view, as a page and a fraction of its height. The top and not the middle
   * is kept when the layout changes, so that zooming in on a page that was whole in view (the fit to
   * the width, say) shows the start of the page and not a stretch of its middle.
   */
  anchor() {
    const layout = this.geometry;
    const index = pageAt(layout, this.scrollY);
    return {index, fraction: (this.scrollY - layout.tops[index]) / layout.heights[index], atStart: this.scrollY <= 0};
  }

  /** Scrolls so that the anchored point is at the top again, after the layout changed. */
  restore(anchor) {
    const layout = this.geometry;
    const index = Math.min(anchor.index, layout.tops.length - 1);
    // The very top stays the very top, whatever the scale of the space above the first page.
    this.scrollY = anchor.atStart ? 0 : clamp(layout.tops[index] + anchor.fraction * layout.heights[index], 0, this.maxScroll);
    this.x = clamp(this.x, -this.limitX, this.limitX);
  }

  /** Runs a change of the layout and keeps what the view shows in place. */
  keeping(change) {
    const anchor = this.anchor();
    change();
    this.restore(anchor);
  }

  /** Zoom at which the current page is as wide as the area. It is 100 or more for a page that fits the height. */
  get fitWidthZoom() {
    const width = this.column.layout(this.areaWidth, this.size.height, 100).widths[this.page - 1];
    return clamp(Math.round((this.areaWidth - MARGIN) / width * 100), 25, 400);
  }

  /** `page` at 100%, `width` while the current page is as wide as the area, else null. */
  get fit() {
    if (this.zoom === 100) return 'page';
    return this.zoom === this.fitWidthZoom ? 'width' : null;
  }

  dockState() {
    return {
      page: this.page, pages: this.pages.length, zoom: this.zoom, sidebar: this.sidebar, fit: this.fit,
      fitDisabled: this.fitWidthZoom === 100, mode: this.mode, hasOutline: this.hasOutline,
    };
  }

  // ---- links ----

  /**
   * A link names a heading, `heading=Introduction` (with `n=2` for the second one of that name), or
   * a page, `page=3`. A heading wins when the document has it. What the document does not have is
   * said, and the view stays where it was.
   */
  goto(target) {
    if (target.has('heading')) {
      const wanted = target.get('heading');
      const occurrence = target.has('n') ? positive(target.get('n')) : 1;
      if (occurrence === null) {
        this.notice = 'The link does not name a heading of this document.';
        return true;
      }
      const all = this.headings.map((heading, index) => ({heading, index}));
      // The text as it is shown, which starts with its number; a link may leave the number out.
      const exact = all.filter(({heading}) => heading.text === wanted);
      const found = (exact.length ? exact : all.filter(({heading}) => heading.text.endsWith(' ' + wanted)))[occurrence - 1];
      if (found) return this.scrollToHeading(found.index);
      if (!target.has('page')) {
        this.notice = 'This document has no heading "' + wanted.slice(0, 60) + '".';
        return true;
      }
    }
    const page = positive(target.get('page'));
    if (page === null) {
      this.notice = 'The link does not name a place in this document.';
      return true;
    }
    if (page > this.pages.length) {
      this.notice = 'This document has ' + this.pages.length + ' pages, and the link names page ' + page + '.';
      return true;
    }
    this.scrollToPage(page);
    return true;
  }

  /** The heading the reading position is in, when the outline is shown; else the page. */
  location() {
    const index = this.mode === 'outline' ? this.currentHeading : -1;
    const heading = index >= 0 ? this.headings[index] : null;
    if (heading && heading.text.length <= 200) {
      const same = this.headings.filter(other => other.text === heading.text);
      const pairs = [['heading', heading.text]];
      if (same.length > 1) pairs.push(['n', same.indexOf(heading) + 1]);
      return pairs;
    }
    return [['page', this.page]];
  }

  /** Whether the user asked for a link since the last reply. */
  takeCopyLink() {
    const wanted = this.linkWanted;
    this.linkWanted = false;
    return wanted;
  }

  // ---- actions ----

  toggleSidebar() {
    this.keeping(() => { this.sidebar = !this.sidebar; this.x = 0; });
    this.drag = null;
    return true;
  }

  /** The list icon: switches the sidebar between the pages and the outline, and opens it on the outline when closed. */
  switchView() {
    if (!this.hasOutline) return false;
    this.keeping(() => {
      this.mode = !this.sidebar || this.mode === 'pages' ? 'outline' : 'pages';
      this.sidebar = true;
      this.x = 0;
    });
    this.drag = null;
    return true;
  }

  setZoom(zoom) {
    const next = clamp(zoom, 25, 400);
    if (next === this.zoom) return false;
    this.keeping(() => { this.zoom = next; this.x = 0; });
    this.drag = null;
    return true;
  }

  toggleFit() {
    return this.setZoom(this.fit === 'page' ? this.fitWidthZoom : 100);
  }

  /** The top of a page at the top of the view. */
  scrollToPage(page) {
    const number = clamp(page, 1, this.pages.length);
    return this.scrollTo(this.geometry.tops[number - 1] - PAD);
  }

  scrollTo(target) {
    const next = clamp(target, 0, this.maxScroll);
    this.drag = null;
    if (next === this.scrollY) return false;
    this.scrollY = next;
    return true;
  }

  /** The distance of a heading from the top of the column, in pixels. */
  headingTop(heading) {
    const layout = this.geometry;
    return layout.tops[heading.page] + heading.y * layout.scale;
  }

  scrollToHeading(index) {
    const moved = this.scrollTo(this.headingTop(this.headings[index]) - 56);
    // The heading that was asked for stays the current one until the view moves on; a subheading
    // just below it would otherwise take the place at once.
    this.pinned = {index, scrollY: this.scrollY};
    return moved || true;
  }

  /** The heading the reading position is in: the last one at or above a little below the top of the view. */
  get currentHeading() {
    if (this.pinned && this.pinned.scrollY === this.scrollY) return this.pinned.index;
    let found = -1;
    for (let index = 0; index < this.headings.length; index++) {
      if (this.headingTop(this.headings[index]) <= this.scrollY + 70) found = index;
      else break;
    }
    return found;
  }

  pan(x, y) {
    const nextX = clamp(this.x + x, -this.limitX, this.limitX);
    const nextY = clamp(this.scrollY - y, 0, this.maxScroll);
    const changed = nextX !== this.x || nextY !== this.scrollY;
    this.x = nextX;
    this.scrollY = nextY;
    return changed;
  }

  /** A pressed dock button. */
  act(id) {
    switch (id) {
      case 'sidebar': return this.toggleSidebar();
      case 'view': return this.switchView();
      case 'previous': return this.scrollToPage(this.page - 1);
      case 'next': return this.scrollToPage(this.page + 1);
      case 'zoom-in': return this.setZoom(this.zoom + 15);
      case 'zoom-out': return this.setZoom(this.zoom - 15);
      case 'zoom': return this.setZoom(100);
      case 'fit': return this.toggleFit();
      case 'find': this.field.show(); return true;
      case 'copy-link': this.linkWanted = true; return true;
      default: return false;
    }
  }

  /** While a selection is dragged past the top or bottom, the view keeps scrolling on ticks. */
  get scrolling() {
    return this.drag?.type === 'select' && this.dragPointer && (this.dragPointer.y < 0 || this.dragPointer.y > this.size.height);
  }

  wake() {
    const dock = this.dock.wake();
    const wanted = this.scrolling ? Math.min(dock ?? 40, 40) : dock;
    return this.notice ? Math.min(wanted ?? 3000, 3000) : wanted;
  }

  tick() {
    const scrolled = this.autoScroll();
    const cleared = this.notice !== null;
    this.notice = null;
    return this.dock.expire(Date.now()) || scrolled || cleared;
  }

  takeCopy() {
    const copied = this.copyText;
    this.copyText = null;
    return copied ?? this.field.takeCopy() ?? undefined;
  }

  takePaste() {
    return this.field.takePaste();
  }

  textInput() {
    return this.field.textInput(this.size);
  }

  resize(size) {
    this.keeping(() => { this.size = size; });
    this.railOffset = clamp(this.railOffset, 0, this.railRange);
    this.outlineOffset = clamp(this.outlineOffset, 0, this.outlineRange);
    this.drag = null;
  }

  // Zoom, pages and the other controls live in the dock; the status bar names the file type only.
  status() {
    const items = [{id: 'file-type', kind: 'text', text: 'Word document', width: 96}];
    if (this.notice) items.push({id: 'notice', kind: 'text', text: this.notice});
    return {gap: this.notice ? 6 : 0, items};
  }

  zoomByWheel(y) {
    this.wheelZoom += y;
    const steps = Math.trunc(this.wheelZoom / notch);
    if (!steps) return false;
    this.wheelZoom -= steps * notch;
    return this.setZoom(this.zoom + steps * 15);
  }

  // ---- the sidebar ----

  get railRange() {
    return Math.max(0, railPadding * 2 + this.pages.length * thumbHeight - this.size.height);
  }

  /** The headings that are shown: those not under a folded one. */
  get outlineRows() {
    const rows = [];
    let hidden = Infinity;
    this.headings.forEach((heading, index) => {
      if (heading.level > hidden) return;
      hidden = Infinity;
      const next = this.headings[index + 1];
      const children = Boolean(next && next.level > heading.level);
      rows.push({index, heading, children});
      if (children && this.folded.has(index)) hidden = heading.level;
    });
    return rows;
  }

  get outlineRange() {
    return Math.max(0, railPadding * 2 + this.outlineRows.length * rowHeight - this.size.height);
  }

  /** The sidebar's scrollbar, as the shared helper describes it: the pages or the outline, whichever is shown. */
  get railBar() {
    const outline = this.mode === 'outline';
    const content = (outline ? this.outlineRange : this.railRange) + this.size.height;
    return scrollbar(0, this.size.height, this.size.height, content, outline ? this.outlineOffset : this.railOffset);
  }

  /** Whether a point is on the strip along the sidebar's right edge that takes the scrollbar's presses. */
  onRailBar(x) {
    const edge = this.railWidth - 1;
    return this.railBar.range > 0 && x >= edge - barSize && x < edge;
  }

  /** A press on the strip: the thumb is grabbed where it was pressed, and a press on the track puts its middle there. */
  pressRailBar(y) {
    const bar = this.railBar;
    const relative = y - bar.start - bar.offset;
    this.drag = {type: 'bar', grab: relative >= 0 && relative <= bar.thumb ? relative : bar.thumb / 2};
    return this.dragRailBar(y) || true;
  }

  dragRailBar(y) {
    const bar = this.railBar;
    if (!bar.travel) return false;
    return this.setOffset((y - bar.start - this.drag.grab) / bar.travel * bar.range);
  }

  setOffset(offset) {
    if (this.mode === 'outline') {
      const next = clamp(offset, 0, this.outlineRange);
      const changed = next !== this.outlineOffset;
      this.outlineOffset = next;
      return changed;
    }
    const next = clamp(offset, 0, this.railRange);
    const changed = next !== this.railOffset;
    this.railOffset = next;
    return changed;
  }

  /** Keeps the thumbnail of the page in view visible, when the page changed by scrolling. */
  followRail() {
    const page = this.page;
    if (page === this.railPage) return;
    this.railPage = page;
    const top = railPadding + (page - 1) * thumbHeight;
    if (top < this.railOffset) this.railOffset = clamp(top - railPadding, 0, this.railRange);
    else if (top + thumbHeight > this.railOffset + this.size.height) {
      this.railOffset = clamp(top + thumbHeight - this.size.height + railPadding, 0, this.railRange);
    }
  }

  /** The outline row under a y position of the sidebar, or null. */
  rowAt(y) {
    const position = Math.floor((y + this.outlineOffset - railPadding) / rowHeight);
    return position >= 0 ? this.outlineRows[position] ?? null : null;
  }

  pressSidebar(event) {
    this.drag = null;
    if (this.mode === 'outline') {
      const row = this.rowAt(event.y);
      if (!row) return false;
      if (row.children && event.x < 30 + (row.heading.level - 1) * 18 && event.x >= 4) {
        if (this.folded.has(row.index)) this.folded.delete(row.index);
        else this.folded.add(row.index);
        this.outlineOffset = clamp(this.outlineOffset, 0, this.outlineRange);
        return true;
      }
      if (this.overlay) this.sidebar = false;
      this.scrollToHeading(row.index);
      return true;
    }
    const relative = event.y + this.railOffset - railPadding;
    const index = Math.floor(relative / thumbHeight);
    if (relative < 0 || index >= this.pages.length) return false;
    if (this.overlay) this.sidebar = false;
    this.scrollToPage(index + 1);
    return true;
  }

  // ---- Find ----

  updateFind(reveal = true) {
    const field = this.field;
    const query = field.query.toLowerCase();
    this.matches = [];
    this.more = false;
    this.pageMatches = null;
    if (field.open && query) {
      const paragraphs = this.layout.paragraphs;
      this.lowered ??= paragraphs.map(paragraph => {
        const lower = paragraph.text.toLowerCase();
        return lower.length === paragraph.text.length ? lower : paragraph.text;
      });
      search: for (let para = 0; para < paragraphs.length; para++) {
        const lower = this.lowered[para];
        for (let at = lower.indexOf(query); at >= 0; at = lower.indexOf(query, at + query.length)) {
          if (this.matches.length === matchLimit) {
            this.more = true;
            break search;
          }
          this.matches.push({para, start: at, end: at + query.length});
        }
      }
    }
    this.current = this.matches.length ? 0 : -1;
    if (reveal && this.current >= 0) this.revealMatch();
  }

  /** The pieces of a match in page coordinates: one for each piece of text it covers. */
  fragments(match) {
    const out = [];
    for (const item of this.layout.paragraphs[match.para].items) {
      if (item.off < 0) continue;
      const from = Math.max(match.start, item.off);
      const to = Math.min(match.end, item.off + item.text.length);
      if (from >= to) continue;
      const before = item.text.slice(0, from - item.off);
      const piece = item.text.slice(from - item.off, to - item.off);
      const metrics = this.env.metrics(item.rp, item.size);
      out.push({
        page: item.page, x: item.x + this.env.measure(item.rp, item.size, before), w: this.env.measure(item.rp, item.size, piece),
        top: item.y - metrics.ascent, h: metrics.ascent + metrics.descent, baseline: item.y, text: piece, rp: item.rp, size: item.size,
      });
    }
    return out;
  }

  /** The matches by the page they are on, with the pieces of each. */
  matchesOnPages() {
    if (this.pageMatches) return this.pageMatches;
    const byPage = new Map();
    this.matches.forEach((match, index) => {
      for (const piece of this.fragments(match)) {
        if (!byPage.has(piece.page)) byPage.set(piece.page, []);
        byPage.get(piece.page).push({...piece, current: index === this.current, index});
      }
    });
    this.pageMatches = byPage;
    return byPage;
  }

  revealMatch() {
    const piece = this.fragments(this.matches[this.current])[0];
    if (!piece) return;
    const layout = this.geometry;
    const top = layout.tops[piece.page] + piece.top * layout.scale;
    const bottom = top + piece.h * layout.scale;
    if (top < this.scrollY + 56 || bottom > this.scrollY + this.size.height - 40) this.scrollTo(top - this.size.height / 3);
  }

  nextMatch(direction) {
    if (!this.matches.length) return false;
    this.current = (this.current + direction + this.matches.length) % this.matches.length;
    this.pageMatches = null;
    this.revealMatch();
    return true;
  }

  get findCount() {
    if (!this.field.query) return '';
    return `${this.matches.length ? this.current + 1 : 0} / ${this.matches.length}${this.more ? '+' : ''}`;
  }

  // ---- input ----

  pointer(event) {
    if (!Number.isFinite(event.x) || !Number.isFinite(event.y)) return false;
    this.pointerAt = {x: event.x, y: event.y};
    const bounds = this.field.bounds(this.size);
    const primaryPress = event.phase === 'down' && event.button === 'primary';
    if (this.field.dragging) {
      if (event.phase === 'up') this.field.dragging = false;
      return event.phase === 'move' ? this.field.dragTo(event.x, bounds) : false;
    }
    if (primaryPress && this.field.inside(bounds, event.x, event.y)) {
      this.drag = null;
      return this.field.pointer(event.x, bounds, Boolean(event.shift));
    }
    // A press anywhere else leaves the box, keeping the matches.
    let changed = false;
    if (primaryPress && this.field.focused) {
      this.field.focused = false;
      this.field.preedit = null;
      changed = true;
    }
    const {changed: dockChanged, action} = this.dock.pointer(event, this.size, this.dockState());
    changed ||= dockChanged;
    if (action !== null) {
      this.drag = null;
      return this.act(action) || changed;
    }
    return this.pointerOnPage(event) || changed;
  }

  pointerOnPage(event) {
    if (event.phase === 'up') {
      const held = this.drag?.type === 'bar';
      this.drag = null;
      this.dragPointer = null;
      return held; // the bar goes back to its idle look
    }
    const inSidebar = this.sidebar && event.x < this.railWidth;
    if (event.phase === 'move') {
      if (this.drag?.type === 'pan') {
        const previous = this.drag;
        this.drag = {type: 'pan', x: event.x, y: event.y};
        return this.pan(event.x - previous.x, event.y - previous.y);
      }
      if (this.drag?.type === 'bar') return this.dragRailBar(event.y);
      if (this.drag?.type === 'select') {
        this.dragPointer = {x: event.x, y: event.y};
        return this.extendSelection(event.x, event.y);
      }
      // The outline row under the pointer is lit.
      const hovered = this.hoverIndex();
      if (hovered !== this.lastHover) {
        this.lastHover = hovered;
        return true;
      }
      return false;
    }
    if (event.phase !== 'down' || event.button !== 'primary') return false;
    this.drag = null;
    if (inSidebar && this.onRailBar(event.x)) return this.pressRailBar(event.y);
    if (inSidebar) return this.pressSidebar(event);
    return this.pressPage(event);
  }

  /**
   * A press on a page. On text it starts a selection (twice: a word, three times: a paragraph, and
   * dragging goes on by words or paragraphs); anywhere else it clears the selection and the pages
   * follow the pointer.
   */
  pressPage(event) {
    this.goalX = null;
    const hit = this.locate(this.pagePoint(event.x, event.y), true);
    const now = Date.now();
    const last = this.lastClick;
    const count = hit && last && now - last.time < 400 && Math.hypot(event.x - last.x, event.y - last.y) < 5 ? Math.min(3, last.count + 1) : 1;
    this.lastClick = hit ? {time: now, x: event.x, y: event.y, count} : null;
    if (!hit) {
      const had = this.selection !== null;
      this.selection = null;
      this.drag = {type: 'pan', x: event.x, y: event.y};
      return had;
    }
    this.dragPointer = {x: event.x, y: event.y};
    if (count === 1) {
      this.drag = {type: 'select', unit: null};
      this.selection = event.shift && this.selection ? {anchor: this.selection.anchor, head: hit} : {anchor: hit, head: hit};
    } else {
      const kind = count === 2 ? 'word' : 'paragraph';
      const range = kind === 'word' ? this.wordRange(hit) : this.paragraphRange(hit);
      this.drag = {type: 'select', unit: {kind, ...range}};
      this.selection = {anchor: range.start, head: range.end};
    }
    return true;
  }

  // ---- selecting text ----

  /** The text of a page that can be selected, with where each piece is, in points on the page. */
  textBoxes(index) {
    let boxes = this.boxCache.get(index);
    if (!boxes) {
      boxes = [];
      for (const item of this.pages[index].items) {
        if (item.k !== 't' || item.para < 0 || item.off < 0 || !item.text) continue;
        const metrics = this.env.metrics(item.rp, item.size);
        boxes.push({item, left: item.x, right: item.x + item.w, top: item.y - metrics.ascent, bottom: item.y + metrics.descent});
      }
      this.boxCache.set(index, boxes);
      if (this.boxCache.size > 64) this.boxCache.delete(this.boxCache.keys().next().value);
    }
    return boxes;
  }

  /** A point of the view as a page and a position on it in points. */
  pagePoint(x, y) {
    const layout = this.geometry;
    const page = pageAt(layout, y + this.scrollY);
    const left = this.areaLeft + (this.areaWidth - layout.widths[page]) / 2 + this.x;
    return {page, x: (x - left) / layout.scale, y: (y + this.scrollY - layout.tops[page]) / layout.scale};
  }

  /** Where between the characters of a piece of text a point at x puts the caret, as a count of characters. */
  charAt(item, x) {
    const text = item.text;
    const along = x - item.x;
    if (along <= 0) return 0;
    if (along >= item.w) return text.length;
    const width = count => this.env.measure(item.rp, item.size, text.slice(0, count));
    let low = 1;
    let high = text.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (width(middle) < along) low = middle + 1;
      else high = middle;
    }
    let at = along - width(low - 1) < width(low) - along ? low - 1 : low;
    // Never between the two halves of a character outside the basic plane.
    if (at > 0 && at < text.length && text.charCodeAt(at) >= 0xdc00 && text.charCodeAt(at) <= 0xdfff) at++;
    return at;
  }

  /**
   * The position in the text nearest to a point. When `strict`, only a point on or just beside text counts;
   * otherwise a point in a margin or between lines gives the nearest line, which is what dragging needs.
   */
  locate(point, strict) {
    const boxes = this.textBoxes(point.page);
    if (!boxes.length) return strict ? null : this.beyond(point.page);
    let best = null;
    let bestScore = Infinity;
    let bestX = 0;
    let bestY = 0;
    for (const box of boxes) {
      const dy = point.y < box.top ? box.top - point.y : point.y > box.bottom ? point.y - box.bottom : 0;
      const dx = point.x < box.left ? box.left - point.x : point.x > box.right ? point.x - box.right : 0;
      const score = dy * 1000 + dx;
      if (score < bestScore) [best, bestScore, bestX, bestY] = [box, score, dx, dy];
    }
    if (strict && (bestY > 0 || bestX > 3)) return null;
    return {para: best.item.para, off: best.item.off + this.charAt(best.item, point.x)};
  }

  /** For a page without text: the end of the text before it, or else the start of the text after it. */
  beyond(index) {
    const at = box => ({para: box.item.para, off: box.item.off});
    for (let page = index - 1; page >= 0; page--) {
      const boxes = this.textBoxes(page);
      if (boxes.length) {
        const last = boxes.reduce((a, b) => (this.before(at(a), at(b)) ? b : a));
        return {para: last.item.para, off: last.item.off + last.item.text.length};
      }
    }
    for (let page = index + 1; page < this.pages.length; page++) {
      const boxes = this.textBoxes(page);
      if (boxes.length) return at(boxes.reduce((a, b) => (this.before(at(b), at(a)) ? b : a)));
    }
    return null;
  }

  before(a, b) {
    return a.para < b.para || (a.para === b.para && a.off < b.off);
  }

  /** The word at a position, or the space or mark there, as two positions. */
  wordRange({para, off}) {
    const text = this.layout.paragraphs[para].text;
    for (const part of this.words.segment(text)) {
      if (off >= part.index && off < part.index + part.segment.length) {
        return {start: {para, off: part.index}, end: {para, off: part.index + part.segment.length}};
      }
    }
    return {start: {para, off}, end: {para, off}};
  }

  paragraphRange({para}) {
    return {start: {para, off: 0}, end: {para, off: this.layout.paragraphs[para].text.length}};
  }

  /** The pointer moved while a selection is dragged. */
  extendSelection(x, y) {
    const at = this.locate(this.pagePoint(x, y), false);
    if (!at) return false;
    const unit = this.drag.unit;
    let anchor = this.selection.anchor;
    let head = at;
    if (unit) {
      const range = unit.kind === 'word' ? this.wordRange(at) : this.paragraphRange(at);
      if (this.before(at, unit.start)) [anchor, head] = [unit.end, range.start];
      else [anchor, head] = [unit.start, range.end];
    }
    const same = (a, b) => a.para === b.para && a.off === b.off;
    if (same(anchor, this.selection.anchor) && same(head, this.selection.head)) return false;
    this.selection = {anchor, head};
    return true;
  }

  /** Scrolls while the pointer is held past the top or bottom of the view, and keeps selecting. */
  autoScroll() {
    if (!this.scrolling) return false;
    const {x, y} = this.dragPointer;
    const over = y < 0 ? y : y - this.size.height;
    const step = Math.min(48, 10 + Math.abs(over) / 3) * Math.sign(over);
    const moved = this.pan(0, -step);
    // The point under the pointer moves with the pages, so the selection runs on while they scroll.
    return this.extendSelection(x, y) || moved;
  }

  /** The selection as [start, end) positions in reading order, or null when nothing is selected. */
  get range() {
    if (!this.selection) return null;
    const {anchor, head} = this.selection;
    if (anchor.para === head.para && anchor.off === head.off) return null;
    return this.before(anchor, head) ? {start: anchor, end: head} : {start: head, end: anchor};
  }

  selectAll() {
    const paragraphs = this.layout.paragraphs;
    if (!paragraphs.length) return false;
    this.selection = {anchor: {para: 0, off: 0}, head: {para: paragraphs.length - 1, off: paragraphs[paragraphs.length - 1].text.length}};
    return true;
  }

  /** The selected text: a line break between paragraphs, a tab between the cells of a table row. */
  selectedText() {
    const range = this.range;
    if (!range) return '';
    const paragraphs = this.layout.paragraphs;
    let out = '';
    for (let index = range.start.para; index <= range.end.para; index++) {
      const paragraph = paragraphs[index];
      if (index > range.start.para) {
        const a = paragraphs[index - 1].cell;
        const b = paragraph.cell;
        out += a && b && a.table === b.table && a.row === b.row && a.cell !== b.cell ? '\t' : '\n';
      }
      out += paragraph.text.slice(index === range.start.para ? range.start.off : 0, index === range.end.para ? range.end.off : paragraph.text.length);
    }
    return out;
  }

  // ---- selecting with the keys ----

  /** The line of text that holds a position, as {item, page, top, bottom, x}, or null in a paragraph without text. */
  caretBox(pos) {
    // The piece the position is in, or the last one before it: a line's trailing space is not drawn.
    let found = null;
    for (const item of this.layout.paragraphs[pos.para].items) {
      if (item.off < 0 || !item.text) continue;
      if (item.off > pos.off) {
        found ??= item;
        break;
      }
      found = item;
      if (pos.off < item.off + item.text.length) break;
    }
    if (!found) return null;
    const metrics = this.env.metrics(found.rp, found.size);
    const x = found.x + this.env.measure(found.rp, found.size, found.text.slice(0, pos.off - found.off));
    return {item: found, page: found.page, top: found.y - metrics.ascent, bottom: found.y + metrics.descent, x};
  }

  /** One character (a whole grapheme) before or after a position, across paragraph boundaries. */
  stepChar(pos, direction) {
    const paragraphs = this.layout.paragraphs;
    const text = paragraphs[pos.para].text;
    if (direction > 0) {
      if (pos.off < text.length) {
        for (const part of this.graphemes.segment(text)) if (part.index + part.segment.length > pos.off) return {para: pos.para, off: part.index + part.segment.length};
      }
      return pos.para + 1 < paragraphs.length ? {para: pos.para + 1, off: 0} : pos;
    }
    if (pos.off > 0) {
      let start = 0;
      for (const part of this.graphemes.segment(text)) {
        if (part.index >= pos.off) break;
        start = part.index;
      }
      return {para: pos.para, off: start};
    }
    return pos.para > 0 ? {para: pos.para - 1, off: paragraphs[pos.para - 1].text.length} : pos;
  }

  /** The end of the next word, or the start of the previous one, across paragraph boundaries. */
  stepWord(pos, direction) {
    const paragraphs = this.layout.paragraphs;
    const parts = [...this.words.segment(paragraphs[pos.para].text)].filter(part => part.isWordLike);
    if (direction > 0) {
      const next = parts.find(part => part.index + part.segment.length > pos.off);
      if (next) return {para: pos.para, off: next.index + next.segment.length};
      return pos.para + 1 < paragraphs.length ? {para: pos.para + 1, off: 0} : {para: pos.para, off: paragraphs[pos.para].text.length};
    }
    const previous = parts.filter(part => part.index < pos.off).pop();
    if (previous) return {para: pos.para, off: previous.index};
    return pos.para > 0 ? {para: pos.para - 1, off: paragraphs[pos.para - 1].text.length} : {para: 0, off: 0};
  }

  /** The start or the end of the line a position is on. */
  lineEdge(pos, end) {
    const box = this.caretBox(pos);
    if (!box) return pos;
    const line = this.layout.paragraphs[pos.para].items.filter(item => item.off >= 0 && item.page === box.page && Math.abs(item.y - box.item.y) < 1);
    return {para: pos.para, off: end ? Math.max(...line.map(item => item.off + item.text.length)) : Math.min(...line.map(item => item.off))};
  }

  /** The position on the line above or below, at the column the caret was in when it began to move vertically. */
  neighbourLine(pos, direction) {
    const box = this.caretBox(pos);
    if (!box) return this.neighbourParagraph(pos, direction);
    this.goalX ??= box.x;
    const goal = this.goalX;
    const pick = (page, allowed, distance) => {
      let best = null;
      let bestScore = Infinity;
      for (const candidate of this.textBoxes(page)) {
        if (!allowed(candidate)) continue;
        const sideways = goal < candidate.left ? candidate.left - goal : goal > candidate.right ? goal - candidate.right : 0;
        const score = distance(candidate) * 1000 + sideways;
        if (score < bestScore) [best, bestScore] = [candidate, score];
      }
      return best;
    };
    let page = box.page;
    let target = direction < 0
      ? pick(page, c => c.bottom <= box.top + 1.5, c => box.top - c.bottom)
      : pick(page, c => c.top >= box.bottom - 1.5, c => c.top - box.bottom);
    // Past the first or last line of a page it goes on in the next page.
    while (!target) {
      page += direction;
      if (page < 0 || page >= this.pages.length) return null;
      const height = this.pages[page].height;
      target = direction < 0 ? pick(page, () => true, c => height - c.bottom) : pick(page, () => true, c => c.top);
    }
    return {para: target.item.para, off: target.item.off + this.charAt(target.item, goal)};
  }

  /** From a paragraph without text: the end of the paragraph before it, or the start of the one after it. */
  neighbourParagraph(pos, direction) {
    const paragraphs = this.layout.paragraphs;
    for (let para = pos.para + direction; para >= 0 && para < paragraphs.length; para += direction) {
      if (paragraphs[para].items.length) return {para, off: direction < 0 ? paragraphs[para].text.length : 0};
    }
    return null;
  }

  /** Scrolls so that the end of the selection that moves is in view. */
  revealHead() {
    const box = this.caretBox(this.selection.head);
    if (!box) return;
    const layout = this.geometry;
    const top = layout.tops[box.page] + box.top * layout.scale;
    const bottom = layout.tops[box.page] + box.bottom * layout.scale;
    // Near the top of the first page it goes to the very top, where the page's margin shows.
    if (top < this.scrollY + 56) this.scrollTo(top - 56 < 48 ? 0 : top - 56);
    else if (bottom > this.scrollY + this.size.height - 40) this.scrollTo(bottom - this.size.height + 48);
  }

  /**
   * Shift with a movement key moves the end of the selection that is not fixed: by character with the
   * left and right arrows, by word with Ctrl or Alt, to the line's ends with Home and End (Cmd with
   * the horizontal arrows), by line with the up and down arrows, and to the ends of the document
   * with Ctrl+Home and Ctrl+End (Cmd with the vertical arrows). With nothing selected it starts at
   * the top of the view. Returns whether the key was one of these.
   */
  extendByKey({key, ctrl, meta, alt}) {
    const horizontal = key === 'ArrowLeft' || key === 'ArrowRight';
    const vertical = key === 'ArrowUp' || key === 'ArrowDown';
    if (!horizontal && !vertical && key !== 'Home' && key !== 'End') return false;
    if (!this.selection) {
      const start = this.locate(this.pagePoint(this.areaLeft + this.areaWidth / 2, 8), false);
      if (!start) return false;
      this.selection = {anchor: start, head: start};
    }
    const head = this.selection.head;
    const paragraphs = this.layout.paragraphs;
    const first = {para: 0, off: 0};
    const last = {para: paragraphs.length - 1, off: paragraphs[paragraphs.length - 1].text.length};
    const forward = key === 'ArrowRight' || key === 'ArrowDown' || key === 'End';
    let target;
    if (horizontal) {
      if (meta) target = this.lineEdge(head, forward);
      else if (ctrl || alt) target = this.stepWord(head, forward ? 1 : -1);
      else target = this.stepChar(head, forward ? 1 : -1);
    } else if (vertical) {
      if (meta) target = forward ? last : first;
      else target = this.neighbourLine(head, forward ? 1 : -1) ?? this.lineEdge(head, forward);
    } else {
      target = ctrl || meta ? (forward ? last : first) : this.lineEdge(head, forward);
    }
    if (!vertical) this.goalX = null;
    this.selection = {anchor: this.selection.anchor, head: target};
    this.revealHead();
    return true;
  }

  /** Puts the selected text on the clipboard, when the host takes copied text. */
  copySelection() {
    const text = this.selectedText();
    if (!text) return false;
    // A copy is at most 16 MiB of UTF-8; four million characters stay below that.
    if (this.host.copy) this.copyText = text.length > 4_000_000 ? text.slice(0, 4_000_000) : text;
    return true;
  }

  hoverIndex() {
    if (!this.pointerAt || !this.sidebar || this.mode !== 'outline' || this.pointerAt.x >= this.railWidth) return -1;
    return this.rowAt(this.pointerAt.y)?.index ?? -1;
  }

  handle(event) {
    if (event.kind === 'pointer') return this.pointer(event);
    if (event.kind === 'wheel' && Number.isFinite(event.x) && Number.isFinite(event.y)) {
      if ((event.ctrl || event.meta) && !event.alt) return this.zoomByWheel(event.y);
      this.wheelZoom = 0;
      if (this.sidebar && this.pointerAt && this.pointerAt.x < this.railWidth) {
        return this.setOffset((this.mode === 'outline' ? this.outlineOffset : this.railOffset) - event.y);
      }
      return this.pan(event.x, wheelDistance(event.y));
    }
    if (event.kind === 'paste' && typeof event.text === 'string') return this.field.paste(event.text);
    if (event.kind !== 'key') return false;
    if (this.field.key(event)) return true;
    if (event.shift && this.extendByKey(event)) return true;
    if (event.alt) return false;
    if (event.ctrl || event.meta) {
      // Ctrl/Cmd with + = - 0 zoom; every other shortcut belongs to Loog.
      if (['+', '='].includes(event.key)) return this.setZoom(this.zoom + 15);
      if (event.key === '-') return this.setZoom(this.zoom - 15);
      if (event.key === '0') return this.setZoom(100);
      if (event.key?.toLowerCase() === 'a') return this.selectAll();
      if (event.key?.toLowerCase() === 'c') return this.copySelection();
      return false;
    }
    if (event.key === 'Escape' && this.selection) {
      this.selection = null;
      return true;
    }
    if (['PageUp', 'ArrowLeft'].includes(event.key)) return this.scrollToPage(this.page - 1);
    if (['PageDown', 'ArrowRight'].includes(event.key)) return this.scrollToPage(this.page + 1);
    if (event.key === 'ArrowUp') return this.pan(0, 60);
    if (event.key === 'ArrowDown') return this.pan(0, -60);
    if (event.key === 'Home') return this.pan(0, this.scrollY);
    if (event.key === 'End') return this.pan(0, this.scrollY - this.maxScroll);
    if (['+', '='].includes(event.key)) return this.setZoom(this.zoom + 15);
    if (event.key === '-') return this.setZoom(this.zoom - 15);
    if (event.key === '0') return this.setZoom(100);
    if (['f', 'F'].includes(event.key)) return this.toggleFit();
    if (['s', 'S'].includes(event.key)) return this.toggleSidebar();
    if (['o', 'O'].includes(event.key)) return this.switchView();
    if (['l', 'L'].includes(event.key) && this.host?.links) {
      this.linkWanted = true;
      return true;
    }
    return false;
  }

  // ---- drawing a page ----

  themeChanged() {
    this.base = null; // The page and thumbnail bitmaps contain only document colors.
  }

  async picture(ref) {
    const cached = this.images.get(ref);
    if (cached !== undefined) {
      this.images.delete(ref);
      this.images.set(ref, cached);
      return cached;
    }
    const bytes = this.model.images.get(ref);
    let image = null;
    try {
      image = bytes ? await loadImage(bytes) : null;
    } catch {
      image = null; // a picture that cannot be decoded is drawn as a stand-in
    }
    this.images.set(ref, image);
    if (this.images.size > imageLimit) this.images.delete(this.images.keys().next().value);
    return image;
  }

  /** Draws page `index` with its top left at (x, y) at `scale` pixels per point. */
  async drawPage(context, index, x, y, scale, {thumbnail = false} = {}) {
    const page = this.pages[index];
    const width = page.width * scale;
    const height = page.height * scale;
    fill(context, '#ffffff', x, y, width, height);
    const pictures = new Map();
    if (!thumbnail) {
      for (const item of page.items) if (item.k === 'i' && !pictures.has(item.ref)) pictures.set(item.ref, await this.picture(item.ref));
    }
    context.save();
    clip(context, x, y, width, height);
    context.textBaseline = 'alphabetic';
    context.textAlign = 'left';
    let font = '';
    for (const item of page.items) {
      switch (item.k) {
        case 'r': fill(context, item.color, x + item.x * scale, y + item.y * scale, item.w * scale, item.h * scale); break;
        case 'l': {
          context.strokeStyle = item.color;
          context.lineWidth = Math.max(.5, item.w * scale);
          context.beginPath();
          // A hairline is centred on a pixel so that it stays sharp.
          const snap = value => Math.round(value) + .5;
          context.moveTo(snap(x + item.x1 * scale), snap(y + item.y1 * scale));
          context.lineTo(snap(x + item.x2 * scale), snap(y + item.y2 * scale));
          context.stroke();
          break;
        }
        case 'i': {
          const image = pictures.get(item.ref);
          if (image) context.drawImage(image, x + item.x * scale, y + item.y * scale, item.w * scale, item.h * scale);
          else this.standIn(context, x + item.x * scale, y + item.y * scale, item.w * scale, item.h * scale, thumbnail ? '' : 'Picture', scale);
          break;
        }
        case 'o': this.standIn(context, x + item.x * scale, y + item.y * scale, item.w * scale, item.h * scale, thumbnail ? '' : `${item.label} · not drawn`, scale); break;
        case 't': {
          const px = x + item.x * scale;
          const py = y + item.y * scale;
          const rp = item.rp;
          if (rp.highlight) fill(context, rp.highlight, px, py - item.size * scale * .95, item.w * scale, item.size * scale * 1.2);
          else if (rp.shade) fill(context, rp.shade, px, py - item.size * scale * .95, item.w * scale, item.size * scale * 1.2);
          const next = this.env.font(rp, item.size * scale);
          if (next !== font) {
            context.font = next;
            font = next;
          }
          context.fillStyle = rp.color ?? '#111111';
          context.fillText(item.text, px, py);
          if (rp.underline) fill(context, rp.color ?? '#111111', px, py + Math.max(1, item.size * scale * .12), item.w * scale, Math.max(1, item.size * scale / 16));
          if (rp.strike) fill(context, rp.color ?? '#111111', px, py - item.size * scale * .3, item.w * scale, Math.max(1, item.size * scale / 16));
          break;
        }
        default:
      }
    }
    context.restore();
  }

  /** What is drawn over a page: Find's matches and the selection. */
  paintOverlays(context, index, x, y, scale) {
    if (!this.matches.length && !this.range) return;
    const layout = this.geometry;
    context.save();
    clip(context, x, y, layout.widths[index], layout.heights[index]);
    this.paintMatches(context, index, x, y, scale);
    this.paintSelection(context, index, x, y, scale);
    context.restore();
  }

  /** The selection on a page, as a translucent tint over its text. */
  paintSelection(context, index, x, y, scale) {
    const range = this.range;
    if (!range) return;
    const paragraphs = this.layout.paragraphs;
    // COMPAT(preview-theme): Keep the original selection tint until a host supplies
    // the editor theme's accent. No removal is scheduled.
    const palette = this.colors;
    context.fillStyle = palette.themed ? withAlpha(palette.accent, .34) : 'rgba(99, 110, 231, .34)';
    for (const {item, top, bottom} of this.textBoxes(index)) {
      if (item.para < range.start.para || item.para > range.end.para) continue;
      const from = Math.max(item.para === range.start.para ? range.start.off : 0, item.off);
      const to = Math.min(item.para === range.end.para ? range.end.off : paragraphs[item.para].text.length, item.off + item.text.length);
      if (from >= to) continue;
      const left = x + (item.x + this.env.measure(item.rp, item.size, item.text.slice(0, from - item.off))) * scale;
      const width = this.env.measure(item.rp, item.size, item.text.slice(from - item.off, to - item.off)) * scale;
      context.fillRect(left, y + top * scale, Math.max(1, width), (bottom - top) * scale);
    }
  }

  /** A box for what is not drawn: a picture that cannot be shown, a chart, a shape. */
  standIn(context, x, y, width, height, label, scale) {
    fill(context, '#f0f1f5', x, y, width, height);
    context.strokeStyle = '#cfd3dc';
    context.lineWidth = 1;
    context.setLineDash([4, 3]);
    context.strokeRect(Math.round(x) + .5, Math.round(y) + .5, Math.max(0, width - 1), Math.max(0, height - 1));
    context.setLineDash([]);
    if (label && width > 40 && height > 16) {
      const size = clamp(10 * scale, 8, 13);
      context.font = `400 ${size}px ${this.env.stack({})}`;
      context.fillStyle = '#5b6070';
      context.textAlign = 'center';
      context.fillText(label.length * size * .55 > width - 8 ? label.slice(0, Math.max(3, Math.floor((width - 8) / (size * .55)) - 1)) + '…' : label, x + width / 2, y + height / 2 + size * .35);
      context.textAlign = 'left';
    }
  }

  /** Find's matches on a page: the match tinted, the current one stronger, the matched text in a light colour. */
  paintMatches(context, index, x, y, scale) {
    if (!this.matches.length) return;
    const pieces = this.matchesOnPages().get(index);
    if (!pieces) return;
    const palette = this.colors;
    for (const piece of pieces) {
      const left = x + piece.x * scale;
      const top = y + piece.top * scale;
      const width = Math.max(1, piece.w * scale);
      const height = piece.h * scale;
      const current = piece.index === this.current;
      fill(context, current ? palette.currentMatch : palette.match, left, top, width, height);
      if (current) {
        context.strokeStyle = palette.warning;
        context.lineWidth = 1;
        context.strokeRect(Math.round(left) + .5, Math.round(top) + .5, Math.max(0, Math.round(width) - 1), Math.max(0, Math.round(height) - 1));
      }
      context.font = this.env.font(piece.rp, piece.size * scale);
      context.fillStyle = current ? palette.currentMatchText : palette.matchText;
      context.fillText(piece.text, left, y + piece.baseline * scale);
    }
  }

  async thumbnail(index) {
    const cached = this.thumbnails.get(index);
    if (cached) {
      this.thumbnails.delete(index);
      this.thumbnails.set(index, cached);
      return cached;
    }
    const page = this.pages[index];
    const scale = Math.min(120 / page.width, 160 / page.height);
    const canvas = createCanvas(Math.max(1, Math.ceil(page.width * scale)), Math.max(1, Math.ceil(page.height * scale)));
    await this.drawPage(canvas.getContext('2d'), index, 0, 0, scale, {thumbnail: true});
    this.thumbnails.set(index, canvas);
    if (this.thumbnails.size > thumbnailLimit) this.thumbnails.delete(this.thumbnails.keys().next().value);
    return canvas;
  }

  /** A rendered page for scrolling, or null when it is too large to keep. */
  async bitmap(index, scale) {
    const page = this.pages[index];
    const width = Math.ceil(page.width * scale);
    const height = Math.ceil(page.height * scale);
    if (width * height > bitmapLimit) return null;
    const key = `${index}|${scale.toFixed(4)}`;
    const cached = this.bitmaps.get(key);
    if (cached) {
      this.bitmaps.delete(key);
      this.bitmaps.set(key, cached);
      return cached;
    }
    const canvas = createCanvas(width, height);
    await this.drawPage(canvas.getContext('2d'), index, 0, 0, scale);
    this.bitmaps.set(key, canvas);
    this.bitmapPixels += width * height;
    for (const [oldest, old] of this.bitmaps) {
      if (this.bitmapPixels <= bitmapBudget || oldest === key) break;
      this.bitmaps.delete(oldest);
      this.bitmapPixels -= old.width * old.height;
    }
    return canvas;
  }

  async paintPages(canvas, context) {
    const layout = this.geometry;
    const {first, last} = this.visible();
    const left = this.areaLeft;
    const width = this.areaWidth;
    context.save();
    clip(context, left, 0, width, this.size.height);
    try {
      for (let index = first; index <= last; index++) {
        const x = Math.round(left + (width - layout.widths[index]) / 2 + this.x);
        const y = Math.round(layout.tops[index] - this.scrollY);
        const kept = await this.bitmap(index, layout.scale);
        if (kept) context.drawImage(kept, x, y);
        else await this.drawPage(context, index, x, y, layout.scale);
        this.paintOverlays(context, index, x, y, layout.scale);
      }
    } finally {
      context.restore();
    }
  }

  async paintRail(context, width, height) {
    if (!width) return;
    const palette = this.colors;
    // COMPAT(preview-theme): Hosts without theme messages keep the original rail surface.
    // The host panel color replaces it when provided. No removal is scheduled.
    const surface = palette.themed ? palette.chrome : palette.surface;
    if (this.overlay) {
      context.save();
      context.shadowColor = 'rgba(0,0,0,.55)';
      context.shadowBlur = 28;
      context.shadowOffsetX = 8;
      fill(context, surface, 0, 0, width, height);
      context.restore();
    }
    fill(context, surface, 0, 0, width, height);
    fill(context, palette.line, width - 1, 0, 1, height);
    if (width < 18) return;
    context.save();
    clip(context, 0, 0, width - 1, height);
    if (this.mode === 'outline') this.paintOutline(context, width, height);
    else await this.paintThumbnails(context, width, height);
    // An overlay bar like the tables': no track and no space of its own, lighter while it is held.
    paintThumb(context, this.railBar, true, width - 1, this.drag?.type === 'bar', palette);
    context.restore();
  }

  async paintThumbnails(context, width, height) {
    const palette = this.colors;
    this.followRail();
    const current = this.page;
    const first = Math.max(0, Math.floor((this.railOffset - railPadding) / thumbHeight));
    const count = Math.min(this.pages.length, Math.ceil((this.railOffset + height - railPadding) / thumbHeight));
    context.textAlign = 'center';
    for (let index = first; index < count; index++) {
      const top = railPadding + index * thumbHeight - this.railOffset;
      const number = index + 1;
      const selected = number === current;
      const thumbnail = await this.thumbnail(index).catch(() => null);
      if (thumbnail) {
        const scale = Math.min(Math.min(65, width - 12) / thumbnail.width, 83 / thumbnail.height);
        const w = Math.max(1, Math.round(thumbnail.width * scale));
        const h = Math.max(1, Math.round(thumbnail.height * scale));
        const left = Math.round((width - w) / 2);
        const y = Math.round(top + (83 - h) / 2);
        fill(context, selected ? palette.accent : palette.line, left - 2, y - 2, w + 4, h + 4);
        context.drawImage(thumbnail, left, y, w, h);
      }
      type(context, 11, selected ? 600 : 400);
      text(context, selected ? palette.accent : palette.muted, String(number).padStart(2, '0'), width / 2, top + 96, width - 12);
    }
  }

  paintOutline(context, width, height) {
    const palette = this.colors;
    // COMPAT(preview-theme): Retain the original outline look on hosts that send no theme.
    // A host theme supplies the interactive colors instead. No removal is scheduled.
    const selected = palette.themed ? palette.selected : '#1f232d';
    const hover = palette.themed ? palette.hover : '#1a1d24';
    const selectedText = palette.themed ? palette.selectedText : '#d4d4d8';
    const selectedDim = palette.themed ? palette.selectedText : palette.dim;
    const pageNumber = palette.themed ? palette.dim : '#52525b';
    const rows = this.outlineRows;
    const current = this.currentHeading;
    // A heading inside a folded one stands for it.
    let active = current;
    if (active >= 0 && !rows.some(row => row.index === active)) {
      while (active > 0 && !rows.some(row => row.index === active)) active--;
    }
    const hovered = this.hoverIndex();
    const first = Math.max(0, Math.floor((this.outlineOffset - railPadding) / rowHeight));
    const last = Math.min(rows.length, Math.ceil((this.outlineOffset + height - railPadding) / rowHeight));
    context.textAlign = 'left';
    for (let position = first; position < last; position++) {
      const {index, heading, children} = rows[position];
      const top = railPadding + position * rowHeight - this.outlineOffset;
      const lit = index === active ? selected : index === hovered ? hover : null;
      if (lit) {
        context.fillStyle = lit;
        context.beginPath();
        context.roundRect(8, top, width - 17, rowHeight - 1, 5);
        context.fill();
      }
      const indent = (heading.level - 1) * 18;
      // The fold arrow is always there for a heading that has subheadings, not only under the pointer.
      if (children) {
        const color = index === active ? selectedDim : palette.dim;
        drawIcon(context, this.folded.has(index) ? 'right' : 'down', 22 + indent - 6, top + rowHeight / 2, color, 1.2, .9);
      }
      type(context, 12, 400);
      const label = (heading.text.length > 160 ? heading.text.slice(0, 160) : heading.text);
      const color = index === active ? selectedText : heading.level === 1 ? palette.muted : palette.dim;
      type(context, 10.5, 400);
      context.textAlign = 'right';
      const number = String(heading.page + 1);
      const numberWidth = context.measureText(number).width;
      text(context, index === active ? selectedDim : pageNumber, number, width - 20, top + rowHeight / 2, numberWidth + 2);
      type(context, 12, 400);
      context.textAlign = 'left';
      text(context, color, label, 30 + indent, top + rowHeight / 2, width - 30 - indent - numberWidth - 34);
    }
  }

  /** What the pages picture depends on; the sidebar, dock and Find box are not part of it. */
  get baseState() {
    const {width, height} = this.size;
    const field = this.field;
    const range = this.range;
    const selected = range ? [range.start.para, range.start.off, range.end.para, range.end.off] : '';
    return [width, height, this.scrollY, this.x, this.zoom, this.areaLeft, field.open ? field.query : '', this.current, this.matches.length, selected].join('|');
  }

  async paintBase() {
    const {width, height} = this.size;
    const canvas = createCanvas(width, height);
    const context = canvas.getContext('2d');
    fill(context, this.colors.stage, 0, 0, width, height);
    await this.paintPages(canvas, context);
    this.base = canvas;
    this.baseKey = this.baseState;
  }

  async paint() {
    if (!this.base || this.baseKey !== this.baseState) await this.paintBase();
    const {width, height} = this.size;
    const canvas = createCanvas(width, height);
    const context = canvas.getContext('2d');
    context.drawImage(this.base, 0, 0);
    await this.paintRail(context, this.railWidth, height);
    // The dock, or the mark at the edge that tells where it is while it is hidden.
    this.dock.paint(context, this.size, this.dockState(), this.colors);
    if (this.field.open) this.field.paint(context, this.size, this.findCount, this.colors);
    return context.getImageData(0, 0, width, height).data;
  }
}
