import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync, spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {checkout, populate, write} from './cli.mjs';
import {generateKeyPair, signIndex} from '../lib/sign.mjs';
import {fingerprint, readRegistry, readRelease} from '../lib/release.mjs';
import {clearStage} from '../lib/stage.mjs';

const commit = 'a'.repeat(40);
const empty = {schema: 1, sequence: 3, keyId: 'test-1', generated: '2026-11-01T00:00:00Z',
  expires: '2026-12-01T00:00:00Z', extensions: []};

function fixture(t) {
  const repo = checkout(t); populate(repo, ['theme']);
  // Inputs are what git sees, so the fixture is a repository.
  execFileSync('git', ['init', '-q'], {cwd: repo.root});
  return {...repo, dist: path.join(repo.root, 'dist'), work: path.join(repo.root, '.work')};
}

test('a fingerprint follows the files git sees, leaves out Markdown, and notices a deleted input', t => {
  const repo = fixture(t);
  const git = (...args) => execFileSync('git', args, {cwd: repo.root, encoding: 'utf8'}).trim();
  git('config', 'user.name', 'Release test'); git('config', 'user.email', 'release@example.invalid');
  git('add', '.'); git('commit', '-m', 'fixture'); const base = git('rev-parse', 'HEAD');
  const original = fingerprint(repo.root, 'loog.theme.demo');
  write(repo.extensions, 'loog.theme.demo/README.md', '# Updated documentation');
  assert.equal(fingerprint(repo.root, 'loog.theme.demo'), original);
  write(repo.root, '.gitignore', 'node_modules/\n');
  write(repo.extensions, 'loog.theme.demo/node_modules/dependency/index.js', 'ignored');
  assert.equal(fingerprint(repo.root, 'loog.theme.demo'), original);
  fs.rmSync(path.join(repo.extensions, 'loog.theme.demo/icon.svg'));
  assert.equal(fingerprint(repo.root, 'loog.theme.demo', base), original);
  assert.notEqual(fingerprint(repo.root, 'loog.theme.demo'), original);
});

test('private language client sources affect all official client fingerprints only', t => {
  const repo = fixture(t);
  const theme = fingerprint(repo.root, 'loog.theme.demo');
  const ids = ['loog.lsp.gopls', 'loog.lsp.typescript-language-server',
    'loog.lsp.pyright', 'loog.lsp.yaml-language-server', 'loog.lsp.bash-language-server',
    'loog.lsp.clangd', 'loog.lsp.lua-language-server', 'loog.lsp.taplo',
    'loog.lsp.css-language-server', 'loog.lsp.html-language-server',
    'loog.lsp.biome', 'loog.lsp.marksman', 'loog.lsp.ruff', 'loog.lsp.zls',
    'loog.lsp.vscode-langservers-extracted', 'loog.lsp.eslint',
    'loog.lsp.phpantom', 'loog.lsp.svelte-language-server',
    'loog.lsp.dockerfile-language-server', 'loog.lsp.neocmakelsp',
    'loog.lsp.roslyn', 'loog.lsp.postgres-language-server', 'loog.lsp.graphql-language-server',
    'loog.lsp.jdtls', 'loog.lsp.buf'];
  for (const id of ids) write(repo.extensions, `${id}/rust/Cargo.toml`, '[package]\nname = "client"');
  const before = ids.map(id => fingerprint(repo.root, id));
  write(repo.root, 'language-clients/rust/src/client.rs', 'const REVISION: u8 = 1;');
  for (let at = 0; at < ids.length; at++) assert.notEqual(fingerprint(repo.root, ids[at]), before[at]);
  assert.equal(fingerprint(repo.root, 'loog.theme.demo'), theme);
  const source = fingerprint(repo.root, ids[0]);
  write(repo.root, 'language-clients/README.md', '# Documentation');
  assert.equal(fingerprint(repo.root, ids[0]), source);
    write(repo.root, 'language-clients/rust/src/tests.rs', '#[test] fn test() {}');
    write(repo.root, 'language-clients/fixtures/native-ui/rust/src/lib.rs', 'fn fixture() {}');
    assert.equal(fingerprint(repo.root, ids[0]), source);
});

test('registry failures and invalid signatures never become an empty index', async () => {
  const keys = generateKeyPair();
  const config = {repository: 'acme/extensions', index: {keys: {'test-1': keys.publicRaw}}};
  const bytes = Buffer.from(JSON.stringify(empty));
  const signature = signIndex(bytes, keys.privatePem, 'test-1');
  const response = value => new Response(value, {status: 200});
  const fetcher = async url => response(new URL(url).pathname.endsWith('.sig') ? signature : bytes);
  assert.equal((await readRegistry(config, fetcher)).index.sequence, 3);
  await assert.rejects(readRegistry(config, async () => new Response('', {status: 503})), /HTTP 503/);
  await assert.rejects(readRegistry(config, async url => response(new URL(url).pathname.endsWith('.sig') ? signature : JSON.stringify({...empty, sequence: 4}))), /signature/);
  await assert.rejects(readRegistry({...config, index: {keys: {}}}, fetcher), /unknown key/);
});

test('the registry publication is the only writer of the index, and re-signs it before it expires', () => {
  const text = fs.readFileSync(new URL('../../.github/workflows/registry-publish.yml', import.meta.url), 'utf8');
  assert.match(text, /push:\s+branches: \[main\]\s+paths: \['entries\/\*\*'\]/);
  assert.match(text, /schedule:/);
  assert.match(text, /group: extension-publication\s+cancel-in-progress: false/);
  assert.ok(text.indexOf('registry preflight') < text.indexOf('registry publish'));
  assert.match(text, /LOOG_INDEX_KEY: \$\{\{ secrets\.LOOG_INDEX_KEY \}\}/);
  assert.doesNotMatch(text, /--unsigned|--dry-run|secrets: inherit/);
  for (const name of ['extensions.yml', 'publish.yml'])
    assert.ok(!fs.existsSync(new URL('../../.github/workflows/' + name, import.meta.url)), name + ' is retired');
});

test('the validator bootstrap runs against the configured root and emits a pinned source or binary', t => {
  const repo = checkout(t);
  write(repo.root, 'tools/loog-source.toml', 'schema = 1\nrepository = "acme/loog"\nrevision = "' + commit + '"\n');
  const output = path.join(repo.root, 'outputs');
  const run = extra => spawnSync(process.execPath, [fileURLToPath(new URL('../validator-source.mjs', import.meta.url))], {
    cwd: repo.root, encoding: 'utf8', env: {...process.env, LOOG_EXT_ROOT: repo.root, LOOG_EXT_VALIDATE: '', GITHUB_OUTPUT: output, ...extra}
  });
  let result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(output, 'utf8'), 'source=true\nrepository=acme/loog\nrevision=' + commit + '\n');
  fs.writeFileSync(output, '');
  const binary = write(repo.root, 'provided-validator', 'test binary');
  result = run({LOOG_EXT_VALIDATE: binary});
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(output, 'utf8'), 'source=false\n');
  assert.equal(fs.readFileSync(path.join(repo.root, 'tools/bin', process.platform === 'win32' ? 'loog-ext-validate.exe' : 'loog-ext-validate'), 'utf8'), 'test binary');
});

test('a mismatched current index/signature pair recovers the newest verified immutable generation', async () => {
  const keys = generateKeyPair();
  const config = {repository: 'acme/extensions', index: {keys: {'test-1': keys.publicRaw}}};
  const bytes = sequence => JSON.stringify({...empty, sequence});
  const signature = sequence => signIndex(Buffer.from(bytes(sequence)), keys.privatePem, 'test-1');
  const assets = ['index-4.json', 'index-4.json.sig', 'index-5.json.sig'].map(name => ({name}));
  const responses = {'index.json': bytes(4), 'index.json.sig': signature(3), 'index-4.json': bytes(4), 'index-4.json.sig': signature(4)};
  const fetcher = async url => url.startsWith('https://api.github.com/')
    ? new Response(JSON.stringify({assets})) : new Response(responses[new URL(url).pathname.split('/').at(-1)] ?? '', {status: responses[new URL(url).pathname.split('/').at(-1)] ? 200 : 404});
  const recovered = await readRegistry(config, fetcher);
  assert.equal(recovered.index.sequence, 4);
  assert.equal(recovered.maxSequence, 5, 'an incomplete attempted generation is never overwritten');
  assert.equal(recovered.recovered, true);
  responses['index.json.sig'] = signature(4);
  assert.equal((await readRegistry(config, fetcher)).recovered, false);
  responses['index.json'] = JSON.stringify({...empty, sequence: 4, generated: '2026-11-01T00:00:01Z'});
  responses['index.json.sig'] = signIndex(Buffer.from(responses['index.json']), keys.privatePem, 'test-1');
  await assert.rejects(readRegistry(config, fetcher), /Conflicting signed/);
});

test('release cleanup removes unfinished platform stages and preserves other extensions', t => {
  const repo = checkout(t), dist = path.join(repo.root, 'dist');
  write(dist, 'stage/any/loog.lang.demo/partial.wasm', 'partial build');
  write(dist, 'stage/linux-x86_64/loog.lang.demo/manifest.json', '{}');
  const other = write(dist, 'stage/any/loog.lang.other/resource', 'keep');
  clearStage('loog.lang.demo', dist);
  assert.equal(fs.existsSync(path.join(dist, 'stage/any/loog.lang.demo')), false);
  assert.equal(fs.existsSync(path.join(dist, 'stage/linux-x86_64/loog.lang.demo')), false);
  assert.equal(fs.readFileSync(other, 'utf8'), 'keep');
});

test('no workflow input or script can delete published extension releases', () => {
  const workflows = new URL('../../.github/workflows/', import.meta.url);
  for (const name of fs.readdirSync(workflows)) assert.doesNotMatch(fs.readFileSync(new URL(name, workflows), 'utf8'), /reset|release delete|--cleanup-tag/i, name);
});

test('release lookup finds drafts through authenticated listings when the published-tag endpoint returns 404', async () => {
  const calls = [];
  const draft = {id: 7, tag_name: 'loog.lang.demo-0.1.0', draft: true, assets: [{name: 'package.loogext'}]};
  const fetcher = async (url, options) => {
    calls.push(url); assert.equal(options.headers['Cache-Control'], 'no-cache');
    const parsed = new URL(url); assert.ok(parsed.searchParams.get('_check'));
    if (parsed.pathname.includes('/tags/')) return new Response('', {status: 404});
    const page = parsed.searchParams.get('page');
    return new Response(JSON.stringify(page === '1' ? Array.from({length: 100}, (_, i) => ({tag_name: 'unrelated-' + i})) : [draft]));
  };
  assert.deepEqual(await readRelease('acme/extensions', draft.tag_name, fetcher), draft);
  assert.equal(calls.length, 3);
  assert.deepEqual(await readRelease('acme/extensions', 'missing', async url => new Response(new URL(url).pathname.includes('/tags/') ? '' : '[]',
    {status: new URL(url).pathname.includes('/tags/') ? 404 : 200})), null);
});

test('draft lookup propagates inventory failures and uses fresh requests for asset readback', async () => {
  let reads = 0; const urls = [];
  const fetcher = async url => {
    urls.push(url);
    if (new URL(url).pathname.includes('/tags/')) return new Response('', {status: 404});
    return new Response(JSON.stringify([{tag_name: 'demo', draft: true, assets: Array(++reads).fill({name: 'asset'})}]));
  };
  assert.equal((await readRelease('acme/extensions', 'demo', fetcher)).assets.length, 1);
  assert.equal((await readRelease('acme/extensions', 'demo', fetcher)).assets.length, 2);
  assert.notEqual(urls[0], urls[2]);
  await assert.rejects(readRelease('acme/extensions', 'demo', async url => new Response('', {status: new URL(url).pathname.includes('/tags/') ? 404 : 503})), /HTTP 503/);
});

test('registry pair reads bypass old CDN aliases without weakening signature verification', async () => {
  const keys = generateKeyPair();
  const config = {repository: 'acme/extensions', index: {keys: {'test-1': keys.publicRaw}}};
  const bytes = Buffer.from(JSON.stringify(empty));
  const signature = signIndex(bytes, keys.privatePem, 'test-1');
  const assets = [];
  const fetcher = async (url, options) => {
    const parsed = new URL(url);
    if (parsed.hostname === 'api.github.com') return new Response(JSON.stringify({assets}));
    assert.equal(options.headers['Cache-Control'], 'no-cache');
    if (!parsed.searchParams.get('_check')) return new Response('old cached alias');
    return new Response(parsed.pathname.endsWith('.sig') ? signature : bytes);
  };
  assert.equal((await readRegistry(config, fetcher)).recovered, false);
});

test('release metadata lookup by ID never depends on draft tag or list visibility', async () => {
  const draft = {id: 123, tag_name: 'loog.lang.json-0.1.0', draft: true, assets: []};
  const requests = [];
  const fetcher = async url => {
    requests.push(url);
    assert.equal(new URL(url).pathname, '/repos/acme/extensions/releases/123');
    return new Response(JSON.stringify(draft));
  };
  assert.deepEqual(await readRelease('acme/extensions', draft.tag_name, fetcher, {id: 123}), draft);
  assert.equal(requests.length, 1);
  assert.equal(await readRelease('acme/extensions', draft.tag_name, async () => new Response('', {status: 404}), {id: 123}), null);
  await assert.rejects(readRelease('acme/extensions', 'another-tag', fetcher, {id: 123}), /does not match/);
  await assert.rejects(readRelease('acme/extensions', draft.tag_name, async () => new Response('', {status: 403}), {id: 123}), /HTTP 403/);
});
