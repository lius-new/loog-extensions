// A single-line text field drawn by a preview: the text, a caret and a selection, edited by keys,
// the system clipboard and input methods. A view keeps the box it sits in; the field keeps the
// text. Anything that is not editing (Enter, Escape) goes back to the view as a word.
import {colors as defaultColors, fill, inputText, type} from './chrome.mjs';

const between = (value, low, high) => Math.max(low, Math.min(high, value));

export class TextField {
  constructor(limit = 512) {
    this.limit = limit;
    this.value = '';
    this.caret = 0;
    this.anchor = 0;
    this.preedit = null; // {text, beforeCursor} while an input method composes
    this.focused = false;
  }

  get length() {
    return Array.from(this.value).length;
  }

  /** The selected part as [start, end) in characters; empty when the caret is alone. */
  get range() {
    return [Math.min(this.caret, this.anchor), Math.max(this.caret, this.anchor)];
  }

  selectAll() {
    this.anchor = 0;
    this.caret = this.length;
  }

  move(to, extend) {
    this.caret = between(to, 0, this.length);
    if (!extend) this.anchor = this.caret;
  }

  /** Types `value` over the selection, as far as the limit allows. Line breaks become spaces. */
  replace(value) {
    this.preedit = null;
    const chars = Array.from(this.value);
    const [start, end] = this.range;
    const room = Math.max(0, this.limit - (chars.length - (end - start)));
    const added = Array.from(value.replace(/[\r\n\t]+/g, ' ')).slice(0, room);
    chars.splice(start, end - start, ...added);
    this.caret = this.anchor = start + added.length;
    this.value = chars.join('');
  }

  set(value) {
    this.value = value;
    this.caret = this.anchor = this.length;
    this.preedit = null;
  }

  blur() {
    const was = this.focused || this.preedit;
    this.focused = false;
    this.preedit = null;
    return Boolean(was);
  }

  /**
   * A key while the field has the keyboard. Returns false when it is not the field's, true when it
   * changed the field, and 'submit' or 'cancel' for Enter and Escape, which the view decides.
   * `view` supplies what the host supports and takes the text to copy and the paste request.
   */
  key({key, ctrl, shift, alt, meta}, view) {
    if (typeof key !== 'string' || !this.focused) return false;
    if (this.preedit) return true;
    const command = ctrl || meta;
    if (command && !alt) {
      switch (key.toLowerCase()) {
        case 'a': this.selectAll(); return true;
        case 'c': case 'x': {
          const [start, end] = this.range;
          if (start === end) return true;
          if (view.host?.copy) view.copyText = Array.from(this.value).slice(start, end).join('');
          if (key.toLowerCase() === 'x') this.replace('');
          return true;
        }
        case 'v':
          // The host answers with a paste event holding the clipboard's text.
          if (view.host?.paste) view.pasteWanted = this.limit;
          return true;
        default: return false;
      }
    }
    if (alt) return false;
    if (key === 'Escape') return 'cancel';
    if (key === 'Enter') return 'submit';
    const [start, end] = this.range;
    switch (key) {
      case 'Home': this.move(0, shift); return true;
      case 'End': this.move(this.length, shift); return true;
      // With a selection, an arrow ends it at the side it points to.
      case 'ArrowLeft': this.move(start < end && !shift ? start : this.caret - 1, shift); return true;
      case 'ArrowRight': this.move(start < end && !shift ? end : this.caret + 1, shift); return true;
      case 'Backspace':
      case 'Delete':
        if (start === end) {
          if (key === 'Backspace' ? start === 0 : end === this.length) return true;
          this.anchor = key === 'Backspace' ? start - 1 : end;
          this.caret = key === 'Backspace' ? start : end + 1;
        }
        this.replace('');
        return true;
    }
    if (Array.from(key).length === 1 && !/[\x00-\x1f\x7f]/.test(key)) {
      this.replace(key);
      return true;
    }
    return false;
  }

  /** An input method event from the host. Returns whether the field changed. */
  edit({event, text: value, cursor}) {
    if (!this.focused) return false;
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

  /** Where between the characters a press at x puts the caret, for text that starts at `origin`. */
  caretAt(context, origin, x) {
    const chars = Array.from(this.value);
    type(context, 11);
    let best = 0;
    let distance = Math.abs(x - origin);
    for (let index = 1; index <= chars.length; index++) {
      const at = Math.abs(x - origin - context.measureText(chars.slice(0, index).join('')).width);
      if (at < distance) [best, distance] = [index, at];
    }
    return best;
  }

  /** What to draw: the shown text, the selection and the caret as distances from the text's start. */
  layout(context, width) {
    type(context, 11);
    const chars = Array.from(this.value);
    const [start, end] = this.range;
    const prefix = index => chars.slice(0, index).join('');
    const position = value => Math.min(width, context.measureText(value).width);
    const from = prefix(start);
    const preedit = this.preedit;
    return {
      displayed: preedit ? from + preedit.text + chars.slice(end).join('') : this.value,
      selection: !preedit && start < end ? [position(from), position(prefix(end))] : null,
      underline: preedit ? [position(from), position(from + preedit.text)] : null,
      caret: position(preedit ? from + preedit.beforeCursor : prefix(this.caret)),
    };
  }

  /** Draws the text into a box, with `placeholder` while it is empty. */
  paint(context, {left, top, width, height}, placeholder, colors = defaultColors) {
    const layout = this.layout(context, width);
    const y = top + height / 2;
    type(context, 11);
    if (this.focused && layout.selection) {
      const [from, to] = layout.selection;
      fill(context, colors.selected, left + from, y - 8, to - from + 1, 17);
    }
    inputText(context, colors, layout.displayed, placeholder, left, y, width, this.focused ? layout.selection : null);
    if (layout.underline) {
      const [from, to] = layout.underline;
      fill(context, colors.accent, left + from, y + 8, to - from, 1);
    }
    if (this.focused && !layout.selection && width > 0) fill(context, colors.accent, left + layout.caret, y - 7, 1, 15);
    return layout;
  }
}
