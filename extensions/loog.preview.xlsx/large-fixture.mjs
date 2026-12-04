// Test support: writes a workbook with one worksheet of any size without holding it in memory.
// `writeWorkbook` takes the worksheet's XML from a function; `writeLargeWorkbook` writes rows in
// which row r has its number in A, the text `n<r>` in B (an inline string) and 7 in C.
import fs from 'node:fs';
import zlib from 'node:zlib';

const header = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const parts = {
  '[Content_Types].xml': header +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
    '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
  '_rels/.rels': header +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
  'xl/workbook.xml': header +
    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Large" sheetId="1" r:id="rId1"/></sheets></workbook>',
  'xl/_rels/workbook.xml.rels': header +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
};

/** A workbook with one worksheet named Large, whose XML `sheet(push)` writes: `await push(text)` for each piece. */
export async function writeWorkbook(file, sheet) {
  const fd = fs.openSync(file, 'w');
  let position = 0;
  const entries = [];
  const put = bytes => {
    fs.writeSync(fd, bytes);
    position += bytes.length;
  };
  const add = async (name, produce) => {
    const nameBytes = Buffer.from(name);
    const entry = {name: nameBytes, offset: position, crc: 0, compressed: 0, size: 0};
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0008, 6); // sizes follow the data
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(nameBytes.length, 26);
    put(local);
    put(nameBytes);
    const deflate = zlib.createDeflateRaw({level: 1, chunkSize: 1 << 20});
    const finished = new Promise((resolve, reject) => {
      deflate.on('data', chunk => {
        entry.compressed += chunk.length;
        put(chunk);
      });
      deflate.on('end', resolve);
      deflate.on('error', reject);
    });
    await produce(async text => {
      const bytes = Buffer.from(text);
      entry.size += bytes.length;
      entry.crc = zlib.crc32(bytes, entry.crc);
      if (!deflate.write(bytes)) await new Promise(resolve => deflate.once('drain', resolve));
    });
    deflate.end();
    await finished;
    const descriptor = Buffer.alloc(16);
    descriptor.writeUInt32LE(0x08074b50, 0);
    descriptor.writeUInt32LE(entry.crc, 4);
    descriptor.writeUInt32LE(entry.compressed, 8);
    descriptor.writeUInt32LE(entry.size, 12);
    put(descriptor);
    entries.push(entry);
  };
  for (const [name, text] of Object.entries(parts)) await add(name, push => push(text));
  await add('xl/worksheets/sheet1.xml', sheet);
  const directory = position;
  for (const entry of entries) {
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0008, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(entry.crc, 16);
    central.writeUInt32LE(entry.compressed, 20);
    central.writeUInt32LE(entry.size, 24);
    central.writeUInt16LE(entry.name.length, 28);
    central.writeUInt32LE(entry.offset, 42);
    put(central);
    put(entry.name);
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(position - directory, 12);
  end.writeUInt32LE(directory, 16);
  put(end);
  fs.closeSync(fd);
}

export function writeLargeWorkbook(file, rows) {
  return writeWorkbook(file, async push => {
    await push(header + '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>');
    let chunk = '';
    for (let row = 1; row <= rows; row++) {
      chunk += `<row r="${row}"><c r="A${row}"><v>${row}</v></c><c r="B${row}" t="inlineStr"><is><t>n${row}</t></is></c><c r="C${row}"><v>7</v></c></row>`;
      if (row % 1000 === 0) {
        await push(chunk);
        chunk = '';
      }
    }
    await push(chunk + '</sheetData></worksheet>');
  });
}
