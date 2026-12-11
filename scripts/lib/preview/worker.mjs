import {once} from 'node:events';
import {closeSync, fstatSync, openSync, readSync} from 'node:fs';
import {stdin, stdout} from 'node:process';
import {colors, normalizeTheme} from './chrome.mjs';
import {formatLocation, parseTarget} from './link.mjs';

const reader = stdin[Symbol.asyncIterator]();
let buffered = Buffer.alloc(0);

async function read(length, allowEnd = false) {
  const result = Buffer.allocUnsafe(length);
  let offset = 0;
  while (offset < length) {
    if (!buffered.length) {
      const next = await reader.next();
      if (next.done) {
        if (allowEnd && offset === 0) return null;
        throw new Error('The preview input ended halfway through a message.');
      }
      buffered = next.value;
    }
    const copied = buffered.copy(result, offset, 0, Math.min(buffered.length, length - offset));
    offset += copied;
    buffered = buffered.subarray(copied);
  }
  return result;
}

async function receive() {
  const header = await read(4, true);
  if (!header) return null;
  const length = header.readUInt32LE();
  // Includes text from the clipboard or a registered input control.
  if (length < 2 || length > 65536) throw new Error('Invalid preview event length.');
  return JSON.parse((await read(length)).toString('utf8'));
}

/**
 * The file the host named. The host never reads it or sends its bytes: a view reads what it
 * needs with `read`, so a file of any size can be previewed. The file is checked against the
 * length and time the host saw, at open and before every read, so a file that changes while
 * it is shown is an error and never a mix of two versions.
 */
export function openSource({path, length, modified} = {}) {
  if (typeof path !== 'string' || !Number.isSafeInteger(length) || length < 0 ||
      (modified !== undefined && !/^\d+$/.test(modified)))
    throw new Error('Invalid preview source.');
  const fd = openSync(path, 'r');
  try {
    const changed = 'The file changed while it was shown. Open it again to preview it.';
    const check = () => {
      const stat = fstatSync(fd, {bigint: true});
      // Milliseconds: both sides read the same file time, but not every file system keeps more.
      if (stat.size !== BigInt(length) ||
          (modified !== undefined && stat.mtimeNs / 1000000n !== BigInt(modified) / 1000000n))
        throw new Error(changed);
    };
    check();
    let closed = false;
    return {
      length,
      /** For a reader that opens files itself, as SQLite does; it must not assume the file stays as it was. */
      path,
      /** Bytes from `offset`, fewer only at the end of the file. */
      read(offset, size) {
        if (closed) throw new Error('The preview source is closed.');
        if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(size) || offset < 0 || size < 0)
          throw new RangeError('Invalid preview source range.');
        check();
        const bytes = Buffer.allocUnsafe(Math.max(0, Math.min(size, length - offset)));
        let done = 0;
        while (done < bytes.length) {
          const count = readSync(fd, bytes, done, bytes.length - done, offset + done);
          if (!count) throw new Error(changed);
          done += count;
        }
        return bytes;
      },
      close() {
        if (!closed) closeSync(fd);
        closed = true;
      },
    };
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

async function reply(chunk) {
  if (!stdout.write(chunk)) await once(stdout, 'drain');
}

function viewport({width, height} = {}) {
  if (![width, height].every(size => Number.isInteger(size) && size > 0 && size <= 2048))
    throw new Error('Invalid preview viewport.');
  return {width, height};
}

async function pixels(view) {
  const bytes = await view.paint();
  // The whole canvas is opaque, so BGRA needs only a red/blue swap.
  for (let i = 0; i < bytes.length; i += 4) {
    const red = bytes[i];
    bytes[i] = bytes[i + 2];
    bytes[i + 2] = red;
  }
  return bytes;
}

async function render(view, redraw, ui) {
  let status;
  let textInput;
  if (redraw) {
    const contribution = view.status?.() ?? {gap: 0, items: []};
    ui.handlers.clear();
    const items = contribution.items.map(({onClick, ...item}) => {
      if (onClick) ui.handlers.set(item.id, onClick);
      return item;
    });
    const next = {gap: contribution.gap, items};
    const signature = JSON.stringify(next);
    if (ui.signature !== signature) {
      status = next;
      ui.signature = signature;
    }
    const input = view.textInput?.();
    if (input) {
      const {onEdit, ...target} = input;
      const next = {state: 'active', ...target};
      const signature = JSON.stringify(next);
      if (ui.textInputSignature !== signature) textInput = next;
      ui.textInputSignature = signature;
      ui.textInput = {id: target.id, onEdit};
    } else if (ui.textInput) {
      textInput = {state: 'inactive'};
      ui.textInput = undefined;
      ui.textInputSignature = undefined;
    }
  }
  const size = redraw ? view.size : {width: 0, height: 0};
  const frame = redraw ? await pixels(view) : null;
  // COMPAT(preview-ticks): A host that does not announce `ticks` rejects the unknown
  // `wake` field, so it is only sent to hosts that do. Views must work without timers.
  // Remove the check once every supported Loog announces ticks; no removal is scheduled.
  const wake = ui.ticks ? view.wake?.() : undefined;
  // COMPAT(preview-copy): The same for `copy`, which only a host announcing it takes. The text
  // is taken from the view either way, so it is not kept for a later reply.
  const taken = view.takeCopy?.();
  const copy = ui.copy && taken ? Buffer.from(taken) : null;
  // COMPAT(preview-paste): The same for `paste`, the request for the clipboard's text. A host
  // that does not announce it never gets one. No removal is scheduled.
  const paste = view.takePaste?.();
  const style = view.cursorStyle?.() ?? 'default';
  const cursor = style === ui.cursor ? undefined : style;
  ui.cursor = style;
  // The place the view is at, told to the host only when it changes. An empty text clears it.
  let location;
  let copyLink;
  if (ui.links) {
    if (redraw) {
      const place = formatLocation(view.location?.()) ?? '';
      if (place !== ui.location) {
        ui.location = place;
        location = place;
      }
    }
    copyLink = view.takeCopyLink?.() ? true : undefined;
  }
  const message = Buffer.from(JSON.stringify({...size, status, text_input: textInput, cursor, wake,
    copy: copy?.length, paste: ui.paste ? paste : undefined, location, copy_link: copyLink}));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(message.length);
  await reply(header);
  await reply(message);
  if (frame) await reply(frame);
  if (copy) await reply(copy);
}

export async function runPreview(createView) {
  try {
    const open = await receive();
    if (open?.kind !== 'open' || open.protocol !== 2) throw new Error('Invalid preview request.');
    const size = viewport(open.viewport);
    // COMPAT(preview-theme): Older v2 hosts omit the palette. Keep the original colors until
    // the host provides a supported theme packet. No removal is scheduled.
    const palette = normalizeTheme(open.theme) ?? colors;
    const source = openSource(open.source);
    let view;
    try {
      view = await createView(source, size, palette);
    } catch (error) {
      source.close();
      throw error;
    }
    try {
      const ui = {signature: undefined, handlers: new Map(), cursor: 'default',
        ticks: open.ticks === true, copy: open.copy === true, paste: open.paste === true,
        links: open.deeplinks === true, location: ''};
      // What the host supports, for a view that changes how it works without it.
      view.host = {ticks: ui.ticks, copy: ui.copy, paste: ui.paste, links: ui.links};
      view.colors = palette;
      // The place a link named when it opened the file. A view that cannot go to places has no `goto`.
      if (ui.links && typeof open.target === 'string') await view.goto?.(parseTarget(open.target));
      await render(view, true, ui);
      for (let event; (event = await receive());) {
        if (event.kind === 'resize') {
          view.resize(viewport(event.viewport));
          await render(view, true, ui);
        } else if (event.kind === 'theme') {
          const next = normalizeTheme(event.theme);
          if (next) {
            view.colors = next;
            await view.themeChanged?.();
          }
          await render(view, Boolean(next), ui);
        } else if (event.kind === 'ui') {
          const handler = event.event === 'click' ? ui.handlers.get(event.id) : undefined;
          await render(view, Boolean(handler?.()), ui);
        } else if (event.kind === 'text') {
          const input = ui.textInput;
          await render(view, Boolean(input && input.id === event.id && input.onEdit(event)), ui);
        } else if (event.kind === 'key' && event.key === 'Space') {
          // The host names the space bar like the other named keys; a view takes it as text.
          await render(view, await view.handle({...event, key: ' '}), ui);
        } else if (event.kind === 'tick') {
          await render(view, Boolean(view.tick?.()), ui);
        } else if (event.kind === 'navigate') {
          // A link names a place in the file that is already shown. Whatever the view could not
          // find, it says itself: nothing reports back to the link.
          if (ui.links && typeof event.target === 'string') await view.goto?.(parseTarget(event.target));
          await render(view, true, ui);
        } else {
          // A view answers at once, or with a promise when it has to read first, as a workbook
          // does for a worksheet it has not opened yet. The next event waits for the reply.
          await render(view, await view.handle(event), ui);
        }
      }
    } finally {
      await view.dispose?.();
      source.close();
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
