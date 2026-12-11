// The expanded view of a cell whose text does not fit: the whole text wrapped in a card
// next to the cell. This file wraps the text and draws the card; the table places it.
import {colors as defaultColors, roundRect, text, type} from './chrome.mjs';

export const LINE = 17; // at 100% zoom
export const PADDING = 9;
export const SCROLL_GUTTER = 6;
const longest = 400; // characters measured at once while looking for the end of a line

/** The largest `end` so that `value.slice(start, end)` fits `width`, at least one character on. */
function lineEnd(context, value, start, width) {
  const limit = Math.min(value.length, start + longest);
  if (context.measureText(value.slice(start, limit)).width <= width) return limit;
  let low = start + 1;
  let high = limit;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (context.measureText(value.slice(start, middle)).width <= width) low = middle;
    else high = middle - 1;
  }
  const code = value.charCodeAt(low - 1);
  return code >= 0xd800 && code < 0xdc00 && low - 1 > start ? low - 1 : low; // not inside an emoji
}

/** Wraps `value` to `width` px: at line breaks, at spaces, and anywhere inside a word that is too wide. */
export function wrapLines(context, value, width, size = 11) {
  type(context, size);
  const lines = [];
  for (const paragraph of value.replace(/\t/g, '    ').split(/\r\n|\r|\n/)) {
    if (!paragraph) {
      lines.push('');
      continue;
    }
    for (let start = 0; start < paragraph.length;) {
      let end = lineEnd(context, paragraph, start, width);
      if (end < paragraph.length) {
        const space = paragraph.lastIndexOf(' ', end - 1);
        if (space > start) end = space + 1;
      }
      lines.push(paragraph.slice(start, end).trimEnd());
      start = end;
    }
  }
  return lines;
}

/**
 * `box` is `{x, y, width, height, lines, shown, scrollMax}` and `scroll` the first line
 * shown. A rounded thumb on the right edge says there is more to scroll to.
 */
export function paintPeek(context, box, scroll, colors = defaultColors) {
  const {x, y, width, height, lines, shown, scrollMax, size, lineHeight, padding} = box;
  context.save();
  context.shadowColor = 'rgba(0,0,0,.55)';
  context.shadowBlur = 18;
  context.shadowOffsetY = 4;
  context.fillStyle = colors.header;
  roundRect(context, x, y, width, height, 6);
  context.fill();
  context.restore();
  context.strokeStyle = colors.themed ? colors.line : colors.focusBorder;
  context.lineWidth = 1;
  roundRect(context, x + .5, y + .5, width - 1, height - 1, 5.5);
  context.stroke();
  type(context, size);
  context.textAlign = 'left';
  const room = width - padding * 2 - (scrollMax ? SCROLL_GUTTER : 0);
  for (let index = 0; index < shown; index++) {
    text(context, colors.text, lines[scroll + index] ?? '', x + padding, y + padding + index * lineHeight + lineHeight / 2, room);
  }
  if (scrollMax) {
    const track = height - 12;
    const thumb = Math.max(18, track * shown / lines.length);
    context.save();
    context.globalAlpha = 0.5;
    context.fillStyle = colors.thumb;
    roundRect(context, x + width - 8, y + 6 + (track - thumb) * scroll / scrollMax, 4, thumb, 2);
    context.fill();
    context.restore();
  }
}
