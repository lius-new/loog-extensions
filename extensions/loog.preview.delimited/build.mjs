import fs from 'node:fs';
import path from 'node:path';
import * as tar from 'tar';
import {createPackage} from '../../scripts/lib/archive.mjs';
import {downloadVerified, sha256} from '../../scripts/lib/download.mjs';
import {artifactName, hostPlatform, nodeKey, PLATFORMS} from '../../scripts/lib/platform.mjs';
import {removeUnder} from '../../scripts/lib/util.mjs';

const here = import.meta.dirname;
const manifest = JSON.parse(fs.readFileSync(path.join(here, 'manifest.json'), 'utf8'));
const work = path.join(here, '.work');
const version = '1.2.1';
const canvas = '690a7d406086b2328c2c52d4b22209dffbfc9148e567e1be90977269cbb7231f';
const bindings = {
  'darwin-x64': 'dea45b92aa48f1d720025683df249f860f53ea5207e88a7fa6b786bc5e470110',
  'darwin-arm64': 'd3897f33a44ce1544352f1319f6fd65a6d2d19b6165f6f328435a2626a9b1eb9',
  'linux-x64-gnu': '6c2a2799401f1eedf541403ddc0c3bb3b57120bda52c041b782750125fd29458',
  'linux-arm64-gnu': '5626a9a3c563908118b1e4dd11395f2a0c75f4e855a95f0e8ae4d5ca17b14bc6',
  'win32-x64-msvc': '3e01a0ab4d330b8d934397f3704f5e50f8570b2aa6bef93c0826cf0af1cb12ab',
  'win32-arm64-msvc': 'da1a37d54674b81202d1d8c009cd172e79b2aa8871b9f341ad3954d945b5431c',
};
const files = ['manifest.json', 'README.md', 'CHANGELOG.md', 'icon.svg', 'render.mjs', 'table.mjs', 'view.mjs'];

async function installCanvasPackage(name, hash, modules) {
  const archive = path.join(work, 'downloads', `${hash}.tgz`);
  if (!fs.existsSync(archive) || await sha256(archive) !== hash) {
    const url = `https://registry.npmjs.org/@napi-rs/${name}/-/${name}-${version}.tgz`;
    await downloadVerified({url, destination: archive, sha256: hash});
  }
  const destination = path.join(modules, '@napi-rs', name);
  fs.mkdirSync(destination, {recursive: true});
  await tar.x({file: archive, cwd: destination, strip: 1, strict: true});
}

const args = process.argv.slice(2);
const targets = args.length ? args.map(arg => arg === '--host' ? hostPlatform() : arg) : PLATFORMS;
fs.mkdirSync(work, {recursive: true});
for (const target of targets) {
  const key = nodeKey(target);
  const binding = key.startsWith('win32') ? `${key}-msvc` : key.startsWith('linux') ? `${key}-gnu` : key;
  const install = fs.mkdtempSync(path.join(work, 'payload-'));
  try {
    const root = path.join(install, manifest.id);
    const modules = path.join(root, 'node_modules');
    await installCanvasPackage('canvas', canvas, modules);
    await installCanvasPackage(`canvas-${binding}`, bindings[binding], modules);
    for (const file of files) fs.copyFileSync(path.join(here, file), path.join(root, file));
    const output = path.join(here, 'dist', artifactName(manifest.id, manifest.version, target));
    await createPackage(root, output);
    console.log('Wrote ' + path.relative(here, output));
  } finally {
    removeUnder(work, install);
  }
}
