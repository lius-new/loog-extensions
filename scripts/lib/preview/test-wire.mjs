import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function previewTheme(overrides = {}) {
  return {version: 1, colors: {
    background: '#f5f2eb', panel: '#ece7de', surface: '#fffaf2', foreground: '#27231f',
    mutedForeground: '#5b5149', border: '#afa297', hover: '#e8d9ce', selection: '#2f5b68',
    selectionForeground: '#f5fbff', accent: '#1d6274', accentHover: '#24788c', onAccent: '#ffffff',
    scrollbar: '#6a6259', warning: '#93641b', error: '#99382c', ...overrides,
  }};
}

export function packet(value) {
  const bytes = Buffer.from(JSON.stringify(value));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(bytes.length);
  return Buffer.concat([header, bytes]);
}

export function frames(output) {
  const result = [];
  for (let offset = 0; offset < output.length;) {
    const length = output.readUInt32LE(offset);
    const start = offset + 4;
    assert.ok(start + length <= output.length, 'complete reply header');
    const header = JSON.parse(output.subarray(start, start + length));
    offset = start + length;
    const end = offset + header.width * header.height * 4;
    assert.ok(end <= output.length, 'complete framebuffer');
    // Text for the clipboard, when the header names its length, follows the pixels.
    const copyEnd = end + (header.copy ?? 0);
    assert.ok(copyEnd <= output.length, 'complete clipboard text');
    result.push({...header, data: output.subarray(offset, end), copyText: header.copy ? output.subarray(end, copyEnd).toString('utf8') : undefined});
    offset = copyEnd;
  }
  return result;
}

/** A preview source over bytes in memory, for tests that open a document without a worker. */
export function memorySource(bytes) {
  return {
    length: bytes.length,
    read: (offset, size) => bytes.subarray(offset, Math.min(offset + size, bytes.length)),
    close() {},
  };
}

/**
 * Runs a preview worker the way the host does: the file is named by path, never sent. The
 * bytes are written to a temporary file for the run, unless `file` names one that exists.
 * `open` adds fields to the opening message, `program` replaces the Node that runs it, and
 * `flags` go before the script.
 */
export function runWorker(extension, {args = [], bytes, file: existing, open = {}, source: changes = {}, events = [],
  timeout, maxBuffer, program = process.execPath, flags = []}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'loog-preview-test-'));
  try {
    const file = existing ?? path.join(folder, 'input');
    if (!existing) fs.writeFileSync(file, bytes);
    const stat = fs.statSync(file, {bigint: true});
    const source = {path: file, length: Number(stat.size), modified: String(stat.mtimeNs), ...changes};
    return spawnSync(program, [...flags, 'render.mjs', ...args], {
      cwd: extension, input: Buffer.concat([packet({kind: 'open', protocol: 2, ...open, source}), ...events.map(packet)]),
      timeout, maxBuffer,
    });
  } finally {
    fs.rmSync(folder, {recursive: true, force: true});
  }
}
