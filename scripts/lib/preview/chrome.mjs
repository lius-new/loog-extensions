const font = '"Segoe UI", "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", sans-serif';

export const colors = {
  surface: '#14161b', chrome: '#111216', header: '#1c1f26', stage: '#181b22',
  row: '#16181e', line: '#262a35', grid: '#21252e',
  text: '#e4e4e7', muted: '#a1a1aa', dim: '#85858f', accent: '#818cf8',
  accentSurface: '#22253a', selected: '#273449', scrollbar: '#454954',
};

export function fill(context, color, x, y, width, height) {
  if (width <= 0 || height <= 0) return;
  context.fillStyle = color;
  context.fillRect(x, y, width, height);
}

/** Starts a path that is a rectangle with rounded corners. */
export function roundRect(context, x, y, width, height, radius) {
  const r = Math.max(0, Math.min(radius, width / 2, height / 2));
  context.beginPath();
  context.moveTo(x + r, y);
  context.arcTo(x + width, y, x + width, y + height, r);
  context.arcTo(x + width, y + height, x, y + height, r);
  context.arcTo(x, y + height, x, y, r);
  context.arcTo(x, y, x + width, y, r);
  context.closePath();
}

export function type(context, size = 12, weight = 400) {
  context.font = `${weight} ${size}px ${font}`;
  context.textBaseline = 'middle';
}

/**
 * Text that runs on past `width` and is cut off there, with no ellipsis: for a name whose full text is
 * shown some other way, such as in a tooltip. Left aligned. Returns the width the whole text takes.
 */
export function clipText(context, color, value, x, y, width) {
  const label = String(value);
  const natural = context.measureText(label).width;
  if (width <= 0) return natural;
  context.save();
  context.beginPath();
  context.rect(x, y - 20, width, 40);
  context.clip();
  context.textAlign = 'left';
  context.fillStyle = color;
  context.fillText(label, x, y);
  context.restore();
  return natural;
}

export function text(context, color, value, x, y, width) {
  if (width <= 0) return;
  const label = String(value).replace(/\r\n|\r|\n/g, ' ↵ ').replace(/\t/g, ' ⇥ ');
  let display = label;
  if (context.measureText(label).width > width) {
    let lo = 0;
    let hi = label.length;
    while (lo < hi) {
      const middle = Math.ceil((lo + hi) / 2);
      if (context.measureText(label.slice(0, middle) + '…').width <= width) lo = middle;
      else hi = middle - 1;
    }
    display = label.slice(0, lo) + '…';
  }
  context.fillStyle = color;
  context.fillText(display, x, y, width);
}
