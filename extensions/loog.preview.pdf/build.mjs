// Builds the pinned PDF renderer and the matching native canvas bindings.
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import * as tar from 'tar';
import {PLATFORMS, artifactName, hostPlatform, nodeKey} from '../../scripts/lib/platform.mjs';

const here = import.meta.dirname;
const manifest = JSON.parse(fs.readFileSync(path.join(here, 'manifest.json'), 'utf8'));
const pins = JSON.parse(fs.readFileSync(path.join(here, 'pins.json'), 'utf8'));
const arguments_ = process.argv.slice(2);
const targets = arguments_.length === 0 ? PLATFORMS : arguments_.map(name => name === '--host' ? hostPlatform() : name);
const dist = path.join(here, 'dist');
const work = path.join(here, '.work');
const cache = path.join(work, 'downloads');
const files = ['manifest.json', 'README.md', 'CHANGELOG.md', 'icon.svg', 'render.mjs', 'column.mjs', 'dock.mjs', 'pins.json'];
fs.mkdirSync(cache, {recursive: true});

async function unpack(name, destination, filter) {
  const {url, integrity} = pins[name];
  const expected = integrity.slice('sha512-'.length);
  const id = Buffer.from(expected, 'base64').toString('hex');
  const archive = path.join(cache, id + '.tgz');
  const valid = bytes => createHash('sha512').update(bytes).digest('base64') === expected;
  if (!fs.existsSync(archive) || !valid(fs.readFileSync(archive))) {
    if (new URL(url).origin !== 'https://registry.npmjs.org') throw new Error('Unexpected registry for ' + name);
    const response = await fetch(url, {signal: AbortSignal.timeout(120_000)});
    if (!response.ok) throw new Error(name + ': HTTP ' + response.status);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (!valid(bytes)) throw new Error('Integrity mismatch for ' + name);
    fs.writeFileSync(archive, bytes);
  }
  fs.mkdirSync(destination, {recursive: true});
  await tar.x({file: archive, cwd: destination, strip: 1, filter});
}

for (const target of targets) {
  const [os, cpu] = nodeKey(target).split('-');
  const install = fs.mkdtempSync(path.join(work, 'payload-'));
  const suffix = os === 'linux' ? '-gnu' : os === 'win32' ? '-msvc' : '';
  const binding = '@napi-rs/canvas-' + os + '-' + cpu + suffix;
  try {
    const root = path.join(install, manifest.id);
    const modules = path.join(root, 'node_modules');
    for (const name of ['@napi-rs/canvas', binding]) await unpack(name, path.join(modules, name));
    const pdfFiles = new Set(['package.json', 'LICENSE', 'legacy/build/pdf.mjs', 'legacy/build/pdf.worker.mjs']);
    const assets = /^(cmaps|standard_fonts|iccs|wasm)(\/|$)/;
    await unpack('pdfjs-dist', path.join(modules, 'pdfjs-dist'), entry => {
      const name = entry.replace(/^package\//, '');
      return pdfFiles.has(name) || assets.test(name);
    });
    for (const file of files) fs.copyFileSync(path.join(here, file), path.join(root, file));
    for (const file of ['worker.mjs', 'link.mjs', 'chrome.mjs', 'scrollbar.mjs']) {
      fs.copyFileSync(path.join(here, '../../scripts/lib/preview', file), path.join(root, file));
    }
    const names = fs.readdirSync(root, {recursive: true, withFileTypes: true})
      .filter(entry => entry.isFile())
      .map(entry => path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
      .sort();
    const output = path.join(dist, artifactName(manifest.id, manifest.version, target));
    fs.mkdirSync(dist, {recursive: true});
    await tar.c({file: output, cwd: install, gzip: {level: 9}, portable: true, mtime: new Date(0), noDirRecurse: true},
      [manifest.id, ...names.map(name => manifest.id + '/' + name)]);
    console.log('Wrote ' + path.relative(here, output));
  } finally {
    fs.rmSync(install, {recursive: true, force: true});
  }
}
