import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {createPackage} from '../lib/archive.mjs';
import {generateKeyPair, verifyIndex} from '../lib/sign.mjs';
import {cli, checkout} from './cli.mjs';
import {theme, write} from './fixtures.mjs';

const git = (root, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.org', ...args], {cwd: root, encoding: 'utf8'});

/**
 * A registry checkout on `main` with one maintainer, and a package whose download is
 * already in the cache (the tests never touch the network).
 */
async function registry(t) {
  const {root} = checkout(t);
  const keys = generateKeyPair();
  fs.appendFileSync(path.join(root, 'loog-ext.toml'), `\n[index.keys]\ntest-1 = "${keys.publicRaw}"\n\n[registry]\nmaintainers = ["github:root"]\n`);
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'base');
  const source = theme(path.join(root, 'src'));
  const packed = await createPackage(source, path.join(root, 'out', 'demo.loogext'), 'loog.theme.demo');
  const cache = path.join(root, '.work', 'registry', 'downloads');
  fs.mkdirSync(cache, {recursive: true});
  fs.copyFileSync(packed.file, path.join(cache, `${packed.sha256}.loogext`));
  const entry = (extra = {}) => ({
    schema: 1, id: 'loog.theme.demo', publisher: 'Loog', owners: ['github:alice'],
    versions: [{version: '1.0.0', artifacts: [{platform: 'any', url: 'https://example.org/demo.loogext', sha256: packed.sha256, size: packed.size}]}],
    ...extra,
  });
  const propose = (name, file, content) => {
    git(root, 'checkout', '-q', '-b', name, 'main');
    write(root, `entries/${file}.json`, content);
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', name);
  };
  return {root, keys, entry, propose};
}

test('a pull request that adds an entry is reviewed with what it will show', async t => {
  const {root, entry, propose} = await registry(t);
  // loog.* ids are reserved for the maintainers; an ordinary registrant lists their own.
  propose('add', 'loog.theme.demo', entry({owners: ['github:root']}));
  const comment = path.join(root, 'comment.md');
  const result = cli(root, ['registry', 'check', '--base', 'main', '--actor', 'root', '--comment', comment]);
  assert.equal(result.status, 0, result.all);
  const text = fs.readFileSync(comment, 'utf8');
  assert.match(text, /<!-- registry-check -->/);
  assert.match(text, /✅ `loog\.theme\.demo`/);
  assert.match(text, /Contributions \(1\)/);
  assert.match(text, /themes: `loog\.theme\.demo\.dark`/);
});

test('the check refuses what the rules refuse', async t => {
  const {root, entry, propose} = await registry(t);
  propose('reserved', 'loog.theme.demo', entry());
  let result = cli(root, ['registry', 'check', '--base', 'main', '--actor', 'alice']);
  assert.notEqual(result.status, 0);
  assert.match(result.all, /reserved for the Loog maintainers/);

  git(root, 'checkout', '-q', 'main');
  propose('stray', 'notes', {});
  fs.writeFileSync(path.join(root, 'entries', 'README.md'), 'x');
  git(root, 'add', '-A'); git(root, 'commit', '-q', '-m', 'stray');
  result = cli(root, ['registry', 'check', '--base', 'main', '--actor', 'alice']);
  assert.match(result.all, /entries\/ holds only/);
  assert.notEqual(result.status, 0);
});

test('only an owner can change a merged entry', async t => {
  const {root, entry, propose} = await registry(t);
  write(root, 'entries/acme.tool.demo.json', {...entry({id: 'acme.tool.demo', publisher: 'Acme'})});
  git(root, 'add', '-A'); git(root, 'commit', '-q', '-m', 'merged');
  propose('edit', 'acme.tool.demo', entry({id: 'acme.tool.demo', publisher: 'Acme', homepage: 'https://example.org'}));
  const bad = cli(root, ['registry', 'check', '--base', 'main', '--actor', 'mallory']);
  assert.notEqual(bad.status, 0);
  assert.match(bad.all, /github:mallory is not an owner of acme\.tool\.demo/);
  const good = cli(root, ['registry', 'check', '--base', 'main', '--actor', 'alice']);
  assert.equal(good.status, 0, good.all);
});

test('build makes a signed index and details files from the entries', async t => {
  const {root, keys, entry, propose} = await registry(t);
  propose('add', 'loog.theme.demo', entry({owners: ['github:root']}));
  const unsigned = cli(root, ['registry', 'build', '--fresh']);
  assert.equal(unsigned.status, 0, unsigned.all);
  assert.match(unsigned.out, /not signed/);
  assert.ok(!fs.existsSync(path.join(root, 'dist', 'index', 'index.json.sig')));

  const signed = cli(root, ['registry', 'build', '--fresh'], {LOOG_INDEX_KEY: keys.privatePem});
  assert.equal(signed.status, 0, signed.all);
  const out = path.join(root, 'dist', 'index');
  const bytes = fs.readFileSync(path.join(out, 'index.json'));
  assert.equal(verifyIndex(bytes, fs.readFileSync(path.join(out, 'index.json.sig'), 'utf8'), {'test-1': keys.publicRaw}).ok, true);
  const index = JSON.parse(bytes);
  assert.equal(index.schema, 2);
  const [extension] = index.extensions;
  assert.equal(extension.id, 'loog.theme.demo');
  const name = extension.details.url.split('/').pop();
  assert.ok(fs.existsSync(path.join(out, name)), 'the details file is next to the index');
  assert.match(extension.details.url, /^https:\/\/github\.com\/acme\/extensions\/releases\/download\/registry\//);

  // A second build over that index downloads nothing and moves the sequence on.
  fs.rmSync(path.join(root, '.work'), {recursive: true, force: true});
  fs.copyFileSync(path.join(out, 'index.json'), path.join(root, 'previous.json'));
  const again = cli(root, ['registry', 'build', '--previous', 'previous.json']);
  assert.equal(again.status, 0, again.all);
  assert.equal(JSON.parse(fs.readFileSync(path.join(out, 'index.json'))).sequence, 2);
});

test('build refuses entries with problems', async t => {
  const {root, entry, propose} = await registry(t);
  propose('bad', 'loog.theme.demo', entry({owners: []}));
  const result = cli(root, ['registry', 'build', '--fresh']);
  assert.notEqual(result.status, 0);
  assert.match(result.all, /at least one owner/);
});
