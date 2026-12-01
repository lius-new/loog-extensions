import assert from 'node:assert/strict';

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
