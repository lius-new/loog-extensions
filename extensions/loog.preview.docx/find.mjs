// The Find box of the Word preview: the CSV preview's box, with the same keys and the same look. It
// is a small text field drawn into the frame: a caret, a selection by dragging or with Shift, copy, cut
// and paste, and text from an input method. What is searched, and how a match is shown, is the view's.
import {createCanvas} from '@napi-rs/canvas';
import {colors, fill, text, type} from './chrome.mjs';
import {drawIcon} from './icons.mjs';

const queryLimit = 128; // characters of a query
const doubleClick = 400; // ms
const between = (value, low, high) => Math.max(low, Math.min(high, value));

export class FindField {
  /** `changed()` runs after the query changed or the box opened or closed; `step(direction)` moves to a match. */
  constructor({changed, step}) {
    this.changed = changed;
    this.step = step;
    this.open = false;
    this.focused = false;
    this.query = '';
    this.caret = 0;
    this.anchor = 0;
    this.preedit = null; // text being composed by an input method
    this.copyText = null; // text waiting to be sent to the clipboard
    this.pasteWanted = null; // characters of the clipboard's text to ask the host for
    this.lastPress = null;
    this.host = {};
    this.measure = createCanvas(1, 1).getContext('2d');
  }

  show() {
    this.open = true;
    this.focused = true;
    this.selectAll();
    this.changed();
  }

  close() {
    this.open = false;
    this.focused = false;
    this.preedit = null;
    this.changed();
    return true;
  }

  /** How many characters of the clipboard's text to ask the host for, once. Undefined, never null, when none: a null in the reply header is invalid. */
  takePaste() {
    const wanted = this.pasteWanted;
    this.pasteWanted = null;
    return wanted ?? undefined;
  }

  /** The text to put on the clipboard, once. */
  takeCopy() {
    const copied = this.copyText;
    this.copyText = null;
    return copied ?? undefined;
  }

  /** The selected part of the query as [start, end) in characters; empty when the caret is alone. */
  range() {
    return [Math.min(this.caret, this.anchor), Math.max(this.caret, this.anchor)];
  }

  selectAll() {
    this.anchor = 0;
    this.caret = Array.from(this.query).length;
  }

  /** Moves the caret, and the other end of the selection with it unless `extend` is set. */
  move(to, extend) {
    this.caret = between(to, 0, Array.from(this.query).length);
    if (!extend) this.anchor = this.caret;
  }

  /** Types `value` over the selection, as far as the 128 characters of a query allow. */
  replace(value) {
    this.preedit = null;
    const chars = Array.from(this.query);
    const [start, end] = this.range();
    const room = Math.max(0, queryLimit - (chars.length - (end - start)));
    const added = Array.from(value.replace(/[\r\n\t]+/g, ' ')).slice(0, room);
    chars.splice(start, end - start, ...added);
    this.caret = this.anchor = start + added.length;
    this.query = chars.join('');
    this.changed();
  }

  /** The selected part of the query goes on the clipboard, when the host takes copied text. */
  copy(cut) {
    const [start, end] = this.range();
    if (start === end) return;
    if (this.host.copy) this.copyText = Array.from(this.query).slice(start, end).join('');
    if (cut) this.replace('');
  }

  /** Text from the clipboard goes into the box when it has the keyboard. */
  paste(value) {
    if (!this.open || !this.focused) return false;
    this.replace(value);
    return true;
  }

  /** A key. Returns whether the Find box took it. */
  key({key, ctrl, shift, alt, meta}) {
    if (typeof key !== 'string') return false;
    if (this.focused && this.preedit) return true;
    const command = ctrl || meta;
    if (command && !alt && key.toLowerCase() === 'f') {
      this.show();
      return true;
    }
    if (!this.open || alt) return false;
    if (command) {
      if (!this.focused) return false;
      switch (key.toLowerCase()) {
        case 'a': this.selectAll(); return true;
        case 'c': this.copy(false); return true;
        case 'x': this.copy(true); return true;
        case 'v':
          // The host answers with a paste event holding the clipboard's text.
          if (this.host.paste) this.pasteWanted = queryLimit;
          return true;
        default: return false;
      }
    }
    if (key === 'Escape') return this.close();
    if (key === 'Enter' || (this.focused && ['ArrowUp', 'ArrowDown'].includes(key))) {
      this.step(shift || key === 'ArrowUp' ? -1 : 1);
      return true;
    }
    if (!this.focused) return false;
    const length = Array.from(this.query).length;
    const [start, end] = this.range();
    switch (key) {
      case 'Home': this.move(0, shift); return true;
      case 'End': this.move(length, shift); return true;
      // With a selection, an arrow ends it at the side it points to.
      case 'ArrowLeft': this.move(start < end && !shift ? start : this.caret - 1, shift); return true;
      case 'ArrowRight': this.move(start < end && !shift ? end : this.caret + 1, shift); return true;
      case 'Backspace':
      case 'Delete':
        if (start === end) {
          if (key === 'Backspace' ? start === 0 : end === length) return true;
          this.anchor = key === 'Backspace' ? start - 1 : end;
          this.caret = key === 'Backspace' ? start : end + 1;
        }
        this.replace('');
        return true;
      default:
    }
    if (Array.from(key).length === 1 && !/[\x00-\x1f\x7f]/.test(key)) {
      this.replace(key);
      return true;
    }
    return false;
  }

  /** Text events from the host's input control: composition by an input method, and its result. */
  edit({event, text: value, cursor}) {
    if (!this.open || !this.focused) return false;
    if (event === 'preedit' && typeof value === 'string' && value) {
      const beforeCursor = Array.isArray(cursor) && Number.isInteger(cursor[1])
        ? Buffer.from(value).subarray(0, cursor[1]).toString('utf8')
        : value;
      this.preedit = {text: value, beforeCursor};
      return true;
    }
    if (event === 'commit' && typeof value === 'string' && value) {
      this.replace(value);
      return true;
    }
    if ((event === 'cancel' || (event === 'preedit' && value === '')) && this.preedit) {
      this.preedit = null;
      return true;
    }
    return false;
  }

  // ---- placement ----

  bounds(size) {
    const right = size.width - 14;
    const left = Math.max(8, right - 272);
    return {left, right, top: 7, width: right - left, height: 27};
  }

  inside(bounds, x, y) {
    return this.open && x >= bounds.left && x < bounds.right && y >= bounds.top && y < bounds.top + bounds.height;
  }

  /** Where between the characters of the query a click at x puts the caret. */
  caretAt({left}, x) {
    const chars = Array.from(this.query);
    type(this.measure, 11);
    const origin = left + 10;
    let best = 0;
    let distance = Math.abs(x - origin);
    for (let index = 1; index <= chars.length; index++) {
      const at = Math.abs(x - origin - this.measure.measureText(chars.slice(0, index).join('')).width);
      if (at < distance) [best, distance] = [index, at];
    }
    return best;
  }

  /** A primary press on the box. Returns whether the picture changed; `drag` is set when dragging goes on to select. */
  pointer(x, bounds, shift) {
    const {right} = bounds;
    if (x >= right - 19) return this.close();
    if (x >= right - 38) {
      this.step(1);
      return true;
    }
    if (x >= right - 57) {
      this.step(-1);
      return true;
    }
    if (this.preedit) return false;
    // A second press close after the first selects the whole query; otherwise the caret goes
    // where the press is, and dragging selects.
    const now = Date.now();
    const double = this.lastPress && now - this.lastPress < doubleClick;
    this.lastPress = double ? null : now;
    this.focused = true;
    if (double) {
      this.selectAll();
      return true;
    }
    this.move(this.caretAt(bounds, x), shift);
    this.dragging = true;
    return true;
  }

  dragTo(x, bounds) {
    const before = this.caret;
    this.caret = this.caretAt(bounds, x);
    return this.caret !== before;
  }

  /** Only the focused box registers for window text input. */
  textInput(size) {
    if (!this.open || !this.focused || size.width <= 28) return null;
    const {left, top, caret} = this.layout(size);
    const y = top + 6;
    if (y >= size.height) return null;
    return {
      id: 'find', label: 'Find',
      caret: {x: Math.min(size.width, left + 10 + caret), y, height: Math.min(15, size.height - y)},
      onEdit: event => this.edit(event),
    };
  }

  layout(size, count = '') {
    const bounds = this.bounds(size);
    type(this.measure, 11);
    const measure = value => this.measure.measureText(value).width;
    const countWidth = count ? measure(count) + 8 : 0;
    const inputWidth = Math.max(0, bounds.width - 69 - countWidth);
    const chars = Array.from(this.query);
    const [start, end] = this.range();
    const prefix = index => chars.slice(0, index).join('');
    const position = value => Math.min(inputWidth, measure(value));
    const from = prefix(start);
    const {preedit} = this;
    return {
      ...bounds, count, countWidth, inputWidth,
      displayed: preedit ? from + preedit.text + chars.slice(end).join('') : this.query,
      selection: !preedit && start < end ? [position(from), position(prefix(end))] : null,
      underline: preedit ? [position(from), position(from + preedit.text)] : null,
      caret: position(preedit ? from + preedit.beforeCursor : prefix(this.caret)),
    };
  }

  paint(context, size, count, palette = colors) {
    const {left, right, top, width, height, countWidth, inputWidth, displayed, selection, underline, caret} = this.layout(size, count);
    if (width <= 0) return;
    const y = top + height / 2;
    // Whatever was drawn before leaves its text alignment behind; the dock centres its labels.
    context.save();
    context.textAlign = 'left';
    fill(context, palette.header, left, top, width, height);
    context.strokeStyle = this.focused ? palette.focusBorder : palette.line;
    context.lineWidth = 1;
    context.strokeRect(left + .5, top + .5, width - 1, height - 1);
    type(context, 11);
    if (this.focused && selection) {
      const [from, to] = selection;
      fill(context, palette.selected, left + 10 + from, top + 5, to - from + 1, 17);
    }
    text(context, displayed ? palette.text : palette.dim, displayed || 'Find', left + 10, y, inputWidth);
    if (this.focused && selection && palette.selectedText !== palette.text) {
      const [from, to] = selection;
      context.save();
      context.beginPath();
      context.rect(left + 10 + from, top + 5, to - from + 1, 17);
      context.clip();
      fill(context, palette.selected, left + 10 + from, top + 5, to - from + 1, 17);
      text(context, palette.selectedText, displayed, left + 10, y, inputWidth);
      context.restore();
    }
    if (underline) {
      const [from, to] = underline;
      fill(context, palette.accent, left + 10 + from, top + 21, to - from, 1);
    }
    if (this.focused && !selection && inputWidth > 0) fill(context, palette.accent, left + 10 + caret, top + 6, 1, 15);
    context.textAlign = 'right';
    text(context, palette.muted, count, right - 59, y, countWidth);
    context.textAlign = 'left';
    for (const [offset, icon] of [[48, 'up'], [29, 'down'], [10, 'close']]) {
      if (right - offset >= left + 5) drawIcon(context, icon, right - offset, y, palette.muted);
    }
    context.restore();
  }
}
