import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {createPackage} from '../lib/archive.mjs';
import {validateIndex} from '../lib/index.mjs';
import {buildRegistry, checkChange, contributionsOf, inspectVersion, readEntries, validateEntry} from '../lib/registry.mjs';
import {theme, workspace, write} from './fixtures.mjs';

const NOW = new Date('2026-12-01T00:00:00.000Z');
const BASE = 'https://github.com/acme/registry/releases/download/registry';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const OWNER = 'github:alice';

/** A packaged `loog.theme.demo` and the entry that lists it as acme's. */
async function listed(t, {version = '1.0.0', publisher = 'Loog'} = {}) {
  const root = workspace(t);
  const dir = theme(root);
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  write(dir, 'manifest.json', {...manifest, version, publisher});
  const file = path.join(root, 'out', `loog.theme.demo-${version}.loogext`);
  const packed = await createPackage(dir, file, 'loog.theme.demo');
  const entry = {
    schema: 1, id: 'loog.theme.demo', publisher, owners: [OWNER],
    versions: [{version, artifacts: [{platform: 'any', url: `https://example.org/demo-${version}.loogext`, sha256: packed.sha256, size: packed.size}]}],
  };
  const download = async (url, expected, destination) => {
    fs.mkdirSync(path.dirname(destination), {recursive: true});
    fs.copyFileSync(file, destination);
    assert.equal(sha(fs.readFileSync(destination)), expected);
    return destination;
  };
  return {root, entry, file, download, work: path.join(root, 'work')};
}

const entry = overrides => ({
  schema: 1, id: 'acme.tool.demo', publisher: 'Acme', owners: ['github:alice'],
  versions: [{version: '1.0.0', artifacts: [{platform: 'any', url: 'https://example.org/a.loogext', sha256: 'a'.repeat(64), size: 10}]}],
  ...overrides,
});

test('a well formed entry has no problems, and a closed-source one needs no repository', () => {
  assert.deepEqual(validateEntry(entry(), 'acme.tool.demo'), []);
  assert.deepEqual(validateEntry(entry({repository: 'https://github.com/alice/demo', homepage: 'https://example.org'}), 'acme.tool.demo'), []);
});

test('entries are checked for their id, owners, links, versions and packages', () => {
  const problems = overrides => validateEntry(entry(overrides), 'acme.tool.demo').join('\n');
  assert.match(problems({id: 'acme.tool.other'}), /the file is for acme\.tool\.demo/);
  assert.match(problems({owners: []}), /at least one owner/);
  assert.match(problems({owners: ['alice']}), /github:<login>/);
  assert.match(problems({owners: ['github:alice', 'github:ALICE']}), /listed twice/);
  assert.match(problems({publisher: ''}), /publisher/);
  assert.match(problems({homepage: 'http://example.org'}), /homepage must be an https URL/);
  assert.match(problems({license: 'MIT'}), /unknown field license/);
  const version = changes => ({versions: [{...entry().versions[0], ...changes}]});
  assert.match(problems(version({version: '1'})), /invalid version/);
  assert.match(problems(version({yanked: ''})), /yanked/);
  assert.match(problems(version({artifacts: []})), /no packages/);
  const artifact = changes => version({artifacts: [{...entry().versions[0].artifacts[0], ...changes}]});
  assert.match(problems(artifact({url: 'http://example.org/a'})), /must be https/);
  assert.match(problems(artifact({sha256: 'abc'})), /invalid sha256/);
  assert.match(problems(artifact({size: 0})), /invalid size/);
  assert.match(problems(artifact({platform: 'plan9'})), /invalid platform/);
  const old = entry().versions[0];
  assert.match(problems({versions: [{...old, version: '1.0.0'}, {...old, version: '1.1.0'}]}), /newest first/);
  assert.match(problems({versions: [old, old]}), /listed twice/);
});

test('readEntries reports the problems of each file', t => {
  const root = workspace(t);
  write(root, 'acme.tool.demo.json', entry());
  write(root, 'acme.tool.bad.json', entry({owners: []}));
  write(root, 'acme.tool.broken.json', '{');
  const found = readEntries(root);
  assert.deepEqual(found.map(item => item.id), ['acme.tool.bad', 'acme.tool.broken', 'acme.tool.demo']);
  assert.ok(found[0].problems.length && found[1].problems[0].startsWith('not valid JSON') && !found[2].problems.length);
});

test('an id belongs to whoever first registered it', () => {
  const maintainers = ['github:root'];
  const check = (next, base, actor) => checkChange(next, base, {actor, maintainers});
  assert.deepEqual(check(entry(), null, 'alice'), []);
  assert.match(check(entry(), null, 'mallory').join(), /must list its registrant, github:mallory/);
  assert.match(check(entry(), entry(), 'mallory').join(), /github:mallory is not an owner/);
  assert.deepEqual(check(entry(), entry(), 'ALICE'), [], 'logins compare without case');
  assert.deepEqual(check(entry({owners: ['github:alice', 'github:bob']}), entry(), 'alice'), [], 'an owner can add an owner');
  assert.match(check(entry({publisher: 'Other'}), entry(), 'alice').join(), /publisher is fixed/);
  assert.deepEqual(check(entry({publisher: 'Other'}), entry(), 'root'), []);
});

test('a listed version never changes and cannot be removed, but it can be yanked', () => {
  const [one] = entry().versions;
  const two = {...one, version: '1.1.0'};
  const base = entry({versions: [two, one]});
  const check = next => checkChange(next, base, {actor: 'alice'}).join();
  assert.equal(check(entry({versions: [{...two, yanked: 'broken'}, one]})), '');
  assert.equal(check(entry({versions: [{...entry().versions[0], version: '1.2.0'}, two, one]})), '');
  assert.match(check(entry({versions: [two]})), /1\.0\.0: a listed version cannot be removed/);
  assert.match(check(entry({versions: [two, {...one, artifacts: [{...one.artifacts[0], sha256: 'b'.repeat(64)}]}]})), /1\.0\.0: a listed version never changes/);
});

test('the Loog prefix and publisher name are for the Loog maintainers', () => {
  const maintainers = ['github:root'];
  const loog = entry({id: 'loog.tool.demo', publisher: 'Loog', owners: ['github:root']});
  assert.deepEqual(checkChange(loog, null, {actor: 'root', maintainers}), []);
  assert.match(checkChange(entry({id: 'loog.tool.demo'}), null, {actor: 'alice', maintainers}).join(), /reserved/);
  assert.match(checkChange(entry({publisher: 'loog'}), null, {actor: 'alice', maintainers}).join(), /reserved/);
  assert.match(checkChange(loog, null, {actor: 'root', maintainers: []}).join(), /reserved/);
  assert.throws(() => checkChange(entry(), null, {maintainers}), /Say who/);
});

test('a package is checked against its entry', async t => {
  const {entry: good, download, work} = await listed(t);
  const [version] = good.versions;
  const inspected = await inspectVersion(good, version, {work, download});
  assert.equal(inspected.manifest.id, 'loog.theme.demo');
  const wrong = changes => inspectVersion({...good, ...changes}, {...version, ...changes.version}, {work, download});
  await assert.rejects(wrong({publisher: 'Someone'}), /names the publisher Loog, not Someone/);
  await assert.rejects(wrong({version: {...version, version: '2.0.0'}}), /is version 1\.0\.0/);
  await assert.rejects(inspectVersion(good, {...version, artifacts: [{...version.artifacts[0], size: version.artifacts[0].size + 1}]}, {work, download}), /is not \d+ bytes/);
  await assert.rejects(inspectVersion({...good, id: 'loog.theme.other'}, version, {work, download}), /is of loog\.theme\.demo/);
});

test('the index is built from entries and only new versions are downloaded', async t => {
  const {entry: first, download, work} = await listed(t);
  let inspected = 0;
  const inspect = (item, version) => { inspected++; return inspectVersion(item, version, {work, download}); };
  const build = (previous, entries, now = NOW) => buildRegistry({entries, previous, base: BASE, keyId: 'k1', validityDays: 30, now, inspect});

  const one = await build(null, [{...first, repository: 'https://example.org/src'}]);
  assert.equal(inspected, 1);
  assert.deepEqual(validateIndex(one.index), []);
  const [extension] = one.index.extensions;
  assert.equal(one.index.schema, 2);
  assert.equal(one.index.sequence, 1);
  assert.equal(extension.publisher, 'Loog');
  assert.equal(extension.repository, 'https://example.org/src');
  assert.equal(extension.versions[0].published, NOW.toISOString());
  assert.equal(extension.readme, undefined, 'documents are in the details file');
  assert.equal(extension.icon.format, 'svg');
  const [[name, bytes]] = [...one.details];
  assert.match(name, /^details-loog\.theme\.demo-[0-9a-f]{16}\.json$/);
  assert.deepEqual(extension.details, {url: `${BASE}/${name}`, sha256: sha(bytes), size: bytes.length});
  const details = JSON.parse(bytes);
  assert.equal(details.readme, '# Test\n');
  assert.deepEqual(details.contributions, [{kind: 'themes', id: 'loog.theme.demo.dark', detail: 'themes/dark.json'}]);

  // The same entries again, a day later: nothing is downloaded, the version keeps its time.
  const later = new Date(NOW.getTime() + 86400000);
  const two = await build(one.index, [{...first, versions: [{...first.versions[0], yanked: 'broken'}]}], later);
  assert.equal(inspected, 1);
  assert.equal(two.index.sequence, 2);
  assert.equal(two.details.size, 0);
  assert.equal(two.index.extensions[0].versions[0].published, NOW.toISOString());
  assert.equal(two.index.extensions[0].versions[0].yanked, 'broken');
  assert.deepEqual(two.index.extensions[0].details, extension.details);
  assert.equal(two.index.extensions[0].repository, undefined, 'links follow the entry');
  const three = await build(two.index, [first], later);
  assert.equal(three.index.extensions[0].versions[0].yanked, undefined);

  // A listed version whose packages changed is refused.
  const changed = {...first, versions: [{...first.versions[0], artifacts: [{...first.versions[0].artifacts[0], size: 1}]}]};
  await assert.rejects(build(one.index, [changed]), /already published with different packages/);
});

test('a new version is read from its package and an old index of another schema is not reused', async t => {
  const {entry: first, download, work} = await listed(t);
  const inspect = (item, version) => inspectVersion(item, version, {work, download});
  const build = previous => buildRegistry({entries: [first], previous, base: BASE, keyId: 'k1', validityDays: 30, now: NOW, inspect});
  const old = {schema: 1, sequence: 7, extensions: [{id: 'loog.theme.demo', versions: [{version: '1.0.0', artifacts: []}]}]};
  const {index} = await build(old);
  assert.equal(index.sequence, 8, 'the sequence continues from the old index');
  assert.equal(index.extensions[0].versions[0].published, NOW.toISOString());
});

test('contributions are listed as the manifest names them', () => {
  const rows = contributionsOf({contributes: {
    commands: [{id: 'a.run', title: 'Run it'}],
    locales: [{id: 'a.zh', label: '中文', tag: 'zh-CN'}],
    language_service: {providers: [{id: 'a.hover', kind: 'hover', selector: {languages: ['go', 'rust']}}]},
    settings: [{key: 'a.size', kind: 'number'}],
  }});
  assert.deepEqual(rows, [
    {kind: 'commands', id: 'a.run', detail: 'Run it'},
    {kind: 'locales', id: 'a.zh', detail: '中文 (zh-CN)'},
    {kind: 'language_service', id: 'a.hover', detail: 'hover: go, rust'},
    {kind: 'settings', id: 'a.size', detail: 'number'},
  ]);
  assert.deepEqual(contributionsOf({}), []);
});
