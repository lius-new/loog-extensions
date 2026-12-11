const font = '"Segoe UI", "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", sans-serif';

export const colors = Object.freeze({
  themed: false,
  surface: '#14161b', chrome: '#111216', header: '#1c1f26', stage: '#181b22',
  row: '#16181e', line: '#262a35', grid: '#21252e',
  text: '#e4e4e7', muted: '#a1a1aa', dim: '#85858f', accent: '#818cf8',
  accentSurface: '#22253a', selected: '#273449', scrollbar: '#454954',
  accentSurfaceText: '#818cf8', selectedText: '#e4e4e7', onAccent: '#14161b',
  activeSelected: '#33466a', activeSelectedText: '#e4e4e7',
  hover: '#20242d', accentHover: '#a5b4fc', hoverRaised: '#2a2f3b', disabled: '#5b5f6b',
  thumb: '#71717a', focusBorder: '#353846', warning: '#e1a94f', error: '#e08a8a',
  match: '#493b26', currentMatch: '#775628', matchText: '#ffe5af', currentMatchText: '#ffe5af',
});

const themeRoles = [
  'background', 'panel', 'surface', 'foreground', 'mutedForeground', 'border', 'hover',
  'selection', 'selectionForeground', 'accent', 'accentHover', 'onAccent', 'scrollbar', 'warning', 'error',
];

function channels(color) {
  const rgb = Number.parseInt(color.slice(1), 16);
  return [rgb >> 16, (rgb >> 8) & 255, rgb & 255];
}

export function withAlpha(color, opacity) {
  return `rgba(${channels(color).join(',')},${opacity})`;
}

function mix(base, tint, amount) {
  const target = channels(tint);
  return '#' + channels(base).map((value, index) =>
    Math.round(value + (target[index] - value) * amount).toString(16).padStart(2, '0')).join('');
}

function luminance(color) {
  const [r, g, b] = channels(color).map(value => {
    const component = value / 255;
    return component <= 0.04045 ? component / 12.92 : ((component + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Preserve the theme's text where it is legible on a locally mixed background. */
function readableText(foreground, background) {
  const fg = luminance(foreground) + 0.05;
  const bg = luminance(background) + 0.05;
  if (Math.max(fg, bg) / Math.min(fg, bg) >= 4.5) return foreground;
  return bg * bg >= 0.05 * 1.05 ? '#000000' : '#ffffff';
}

/** Translate a complete v1 host palette into the colors used by canvas controls. */
export function normalizeTheme(theme) {
  const raw = theme?.colors;
  if (theme?.version !== 1 || !raw || !themeRoles.every(role =>
    typeof raw[role] === 'string' && /^#[0-9a-f]{6}$/i.test(raw[role]))) return undefined;
  const {background, panel, surface, foreground, mutedForeground, border, hover, selection,
    selectionForeground, accent, accentHover, onAccent, scrollbar, warning, error} = raw;
  const activeSelected = mix(selection, accent, 0.18);
  const match = mix(background, warning, 0.24);
  const currentMatch = mix(background, warning, 0.50);
  return Object.freeze({
    themed: true,
    surface: background, chrome: panel, header: surface, stage: background,
    row: mix(background, foreground, 0.04), line: border, grid: border,
    text: foreground, muted: mutedForeground, dim: mutedForeground, accent,
    accentSurface: selection, accentSurfaceText: selectionForeground,
    selected: selection, selectedText: selectionForeground, onAccent,
    activeSelected, activeSelectedText: readableText(selectionForeground, activeSelected),
    hover, accentHover, hoverRaised: mix(hover, foreground, 0.12), disabled: mutedForeground,
    scrollbar, thumb: scrollbar, focusBorder: accent, warning, error,
    match, currentMatch, matchText: readableText(foreground, match),
    currentMatchText: readableText(foreground, currentMatch),
  });
}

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

/** Draws a field's selected characters in the selection foreground while retaining their placement. */
export function inputText(context, palette, value, placeholder, x, y, width, selection) {
  text(context, value ? palette.text : palette.dim, value || placeholder, x, y, width);
  if (!selection || palette.selectedText === palette.text) return;
  const [from, to] = selection;
  context.save();
  context.beginPath();
  context.rect(x + from, y - 9, to - from + 1, 18);
  context.clip();
  text(context, palette.selectedText, value, x, y, width);
  context.restore();
}
