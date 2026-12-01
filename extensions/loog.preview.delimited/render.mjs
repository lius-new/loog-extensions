import {once} from 'node:events';
import {stdin, stdout} from 'node:process';
import {decode, DelimitedTable} from './table.mjs';
import {TableView} from './view.mjs';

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
  if (length < 2 || length > 4096) throw new Error('Invalid preview event length.');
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

async function render(view) {
  const {width, height} = view.size;
  const bytes = view.paint();
  // The whole canvas is opaque, so BGRA needs only a red/blue swap.
  for (let i = 0; i < bytes.length; i += 4) {
    const red = bytes[i];
    bytes[i] = bytes[i + 2];
    bytes[i + 2] = red;
  }
  const header = Buffer.alloc(8);
  header.writeUInt32LE(width, 0);
  header.writeUInt32LE(height, 4);
  await reply(header);
  await reply(bytes);
}

try {
  const format = process.argv[2];
  if (format !== 'csv' && format !== 'tsv') throw new Error('Unknown table format.');
  const open = await receive();
  if (open?.kind !== 'open' || !Number.isInteger(open.length) || open.length < 0 || open.length > 64 * 1024 * 1024)
    throw new Error('Invalid preview request or file exceeds 64 MiB.');
  const size = viewport(open.viewport);
  const table = new DelimitedTable(decode(await read(open.length)), format);
  const view = new TableView(table, format, size);
  await render(view);
  const unchanged = Buffer.alloc(8);
  for (let event; (event = await receive());) {
    if (event.kind === 'resize') {
      view.resize(viewport(event.viewport));
      await render(view);
    } else if (view.handle(event)) await render(view);
    else await reply(unchanged);
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
