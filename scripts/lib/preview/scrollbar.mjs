// Overlay scrollbars like Loog's: no track and no space of their own, so the content
// runs underneath them. The thumb is rounded and has two states, idle and pressed.
import {colors, roundRect} from './chrome.mjs';

export const SIZE = 12; // the strip along the edge that takes the pointer
export const THICKNESS = 8;
export const MIN_THUMB = 28;
const idleAlpha = 0x50 / 255;
const pressedAlpha = 0xa0 / 255;

/**
 * One axis. The thumb moves along `start` .. `start + length`. `visible` is how much of the
 * content shows, `content` its size and `offset` how far it is scrolled.
 */
export function scrollbar(start, length, visible, content, offset) {
  const range = Math.max(0, content - visible);
  const thumb = Math.min(length, Math.max(MIN_THUMB, length * (visible / Math.max(content, 1))));
  const travel = Math.max(0, length - thumb);
  return {start, length, range, thumb, travel, offset: range ? travel * offset / range : 0};
}

/** `edge` is where the strip ends: the right edge for a vertical bar, the bottom edge for a horizontal one. */
export function paintThumb(context, bar, vertical, edge, pressed, palette = colors) {
  if (!bar.range || !bar.length) return;
  const inset = (SIZE - THICKNESS) / 2;
  const x = vertical ? edge - SIZE + inset : bar.start + bar.offset;
  const y = vertical ? bar.start + bar.offset : edge - SIZE + inset;
  context.save();
  context.globalAlpha = pressed ? pressedAlpha : idleAlpha;
  context.fillStyle = palette.thumb;
  roundRect(context, x, y, vertical ? THICKNESS : bar.thumb, vertical ? bar.thumb : THICKNESS, THICKNESS / 2);
  context.fill();
  context.restore();
}
