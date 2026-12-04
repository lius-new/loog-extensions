import {randomBytes} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pipeline} from 'node:stream/promises';
import zlib from 'node:zlib';

/** Bytes of a part kept in memory; a larger one moves to a temporary file as it is read. */
export const defaultMemoryLimit = 32 * 1024 * 1024;
const EMPTY = Buffer.alloc(0);
// Windows deletes a file opened with `_O_TEMPORARY` when its last handle closes, also when the
// process is killed. Node has no name for the flag, so this is libuv's `UV_FS_O_TEMPORARY`. Other
// systems drop the name at once and keep the open file.
const temporary = process.platform === 'win32' ? 0x0040 : 0;

function openTemporary() {
  const file = path.join(os.tmpdir(), `loog-xlsx-${process.pid}-${randomBytes(6).toString('hex')}`);
  const fd = fs.openSync(file, fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_EXCL | temporary, 0o600);
  if (!temporary) fs.unlinkSync(file);
  return fd;
}

function writeAt(fd, bytes, position) {
  for (let done = 0; done < bytes.length;) done += fs.writeSync(fd, bytes, done, bytes.length - done, position + done);
}

/**
 * The uncompressed bytes of a part, readable at any offset. A deflate stream cannot be entered in
 * the middle, so a part is written out once as it is read and then read back by range. Small ones
 * stay in memory; a large one lives in a temporary file that is gone when the process ends.
 */
export class Spool {
  constructor(length, memory, fd) {
    this.length = length;
    this.memory = memory;
    this.fd = fd;
  }

  /** Whether the bytes are in a file and not in memory. */
  get onDisk() {
    return this.fd !== null;
  }

  read(offset, size) {
    const end = Math.min(this.length, offset + size);
    if (offset >= end) return EMPTY;
    if (!this.onDisk) return this.memory.subarray(offset, end);
    const bytes = Buffer.allocUnsafe(end - offset);
    for (let done = 0; done < bytes.length;) {
      const count = fs.readSync(this.fd, bytes, done, bytes.length - done, offset + done);
      if (!count) throw new Error('The temporary copy of the worksheet ended early.');
      done += count;
    }
    return bytes;
  }

  close() {
    if (this.fd !== null) fs.closeSync(this.fd);
    this.fd = null;
    this.memory = EMPTY;
    this.length = 0;
  }
}

export class SpoolWriter {
  constructor(memoryLimit = defaultMemoryLimit) {
    this.memoryLimit = memoryLimit;
    this.chunks = [];
    this.length = 0;
    this.fd = null;
  }

  write(chunk) {
    if (this.fd === null && this.length + chunk.length > this.memoryLimit) {
      this.fd = openTemporary();
      let position = 0;
      for (const kept of this.chunks) {
        writeAt(this.fd, kept, position);
        position += kept.length;
      }
      this.chunks = [];
    }
    if (this.fd === null) this.chunks.push(chunk);
    else writeAt(this.fd, chunk, this.length);
    this.length += chunk.length;
  }

  finish() {
    const spool = new Spool(this.length, this.fd === null ? Buffer.concat(this.chunks, this.length) : EMPTY, this.fd);
    this.chunks = [];
    this.fd = null;
    return spool;
  }

  /** Drops what was written, after a failure. */
  abort() {
    if (this.fd !== null) fs.closeSync(this.fd);
    this.fd = null;
    this.chunks = [];
  }
}

/** Passes the uncompressed bytes of a zip entry to `sink`, a piece at a time. */
export async function inflateEntry(archive, entry, sink) {
  if (entry.compressionMethod !== 0 && entry.compressionMethod !== 8) {
    throw new Error('The workbook uses a compression method that cannot be previewed.');
  }
  const compressed = entry.compressionMethod === 8;
  // Large pieces keep the number of chunks, and the work done for each, small.
  const raw = await archive.openReadStreamPromise(entry, compressed ? {decompress: false} : undefined);
  const consume = async source => {
    for await (const chunk of source) sink(chunk);
  };
  await (compressed
    ? pipeline(raw, zlib.createInflateRaw({chunkSize: 1 << 20}), consume)
    : pipeline(raw, consume));
}
