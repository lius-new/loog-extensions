import {once} from 'node:events';
import {stdin, stdout} from 'node:process';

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
  const message = Buffer.from(JSON.stringify({...size, status, text_input: textInput, cursor, wake,
    copy: copy?.length, paste: ui.paste ? paste : undefined}));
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
    if (open?.kind !== 'open' || open.protocol !== 2 ||
        !Number.isInteger(open.length) || open.length < 0 || open.length > 64 * 1024 * 1024)
      throw new Error('Invalid preview request or file exceeds 64 MiB.');
    const size = viewport(open.viewport);
    const view = await createView(await read(open.length), size);
    try {
      const ui = {signature: undefined, handlers: new Map(), cursor: 'default',
        ticks: open.ticks === true, copy: open.copy === true, paste: open.paste === true};
      // What the host supports, for a view that changes how it works without it.
      view.host = {ticks: ui.ticks, copy: ui.copy, paste: ui.paste};
      await render(view, true, ui);
      for (let event; (event = await receive());) {
        if (event.kind === 'resize') {
          view.resize(viewport(event.viewport));
          await render(view, true, ui);
        } else if (event.kind === 'ui') {
          const handler = event.event === 'click' ? ui.handlers.get(event.id) : undefined;
          await render(view, Boolean(handler?.()), ui);
        } else if (event.kind === 'text') {
          const input = ui.textInput;
          await render(view, Boolean(input && input.id === event.id && input.onEdit(event)), ui);
        } else if (event.kind === 'key' && event.key === 'Space') {
          // The host names the space bar like the other named keys; a view takes it as text.
          await render(view, view.handle({...event, key: ' '}), ui);
        } else if (event.kind === 'tick') {
          await render(view, Boolean(view.tick?.()), ui);
        } else await render(view, view.handle(event), ui);
      }
    } finally {
      await view.dispose?.();
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
