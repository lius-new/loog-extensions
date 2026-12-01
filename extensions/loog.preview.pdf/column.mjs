// The pages of a document laid out as one vertical column. Nothing here draws: it
// answers where each page is and which page is at a given height.

export const GAP = 12; // between two pages
export const PAD = 12; // above the first page and below the last
export const MARGIN = 24; // around a page that fits the area

export class Column {
  /** `sizes`: per page `{width, height, measured}` at scale 1, in the page's own orientation. */
  constructor(sizes) {
    this.sizes = sizes;
    this.version = 0; // grows when a measured size replaces an estimate
    this.cached = null;
  }

  /**
   * 100% is the scale at which the first page fits the area whole, so a document keeps its
   * pages' relative sizes: every page is drawn at that one scale times the zoom. `rotation`
   * turns pages in steps of 90 degrees; a sideways page swaps its sides.
   */
  layout(areaWidth, areaHeight, zoom, rotation) {
    const key = `${areaWidth}|${areaHeight}|${zoom}|${rotation}|${this.version}`;
    if (this.cached?.key === key) return this.cached;
    const sideways = rotation % 180 !== 0;
    const sides = size => (sideways ? [size.height, size.width] : [size.width, size.height]);
    const [firstWidth, firstHeight] = sides(this.sizes[0]);
    const base = Math.min(Math.max(1, areaWidth - MARGIN) / firstWidth, Math.max(1, areaHeight - MARGIN) / firstHeight);
    const scale = base * zoom / 100;
    const tops = [];
    const heights = [];
    const widths = [];
    let y = PAD;
    for (const size of this.sizes) {
      const [width, height] = sides(size);
      tops.push(y);
      heights.push(height * scale);
      widths.push(width * scale);
      y += height * scale + GAP;
    }
    this.cached = {key, tops, heights, widths, scale, total: y - GAP + PAD, width: Math.max(...widths)};
    return this.cached;
  }
}

/** The index of the page whose top is the last one at or above `y` (the first page above all). */
export function pageAt(layout, y) {
  let low = 0;
  let high = layout.tops.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (layout.tops[middle] <= y) low = middle;
    else high = middle - 1;
  }
  return low;
}
