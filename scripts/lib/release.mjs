// What publication reads from outside: the signed registry and the releases of this
// repository, and the check that the signing key is the one Loog trusts.
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {assert, fileHash, hash} from './util.mjs';
import {validateIndex} from './index.mjs';
import {verifyIndex, publicKeyOf} from './sign.mjs';
import clients from '../../language-clients/rust/clients.json' with {type: 'json'};

const meaningful = name => !/\.md$/i.test(name);
const git = (root, args) => execFileSync('git', args, {cwd: root, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024});

/** Only the extension's own packaging inputs require a version bump. Shared
 * builder/toolchain changes affect future builds; documentation alone is skipped. */
export function fingerprint(root, id, ref) {
  const prefix = `extensions/${id}/`;
  const prefixes = [prefix];
  if (Object.hasOwn(clients, id)) prefixes.push('language-clients/');
  const entries = ref
    ? git(root, ['ls-tree', '-r', '--name-only', '-z', ref, '--', ...prefixes]).split('\0').filter(Boolean)
    // What git tracks or would track: ignored folders (dependencies, build output) are not inputs.
    : git(root, ['ls-files', '-z', '-c', '-o', '--exclude-standard', '--', ...prefixes]).split('\0').filter(file => file && fs.existsSync(path.join(root, file)));
  const input = file => meaningful(file) && (!file.startsWith('language-clients/') || (!['tests.rs', 'config_tests.rs'].includes(file.split('/').at(-1)) && !file.startsWith('language-clients/fixtures/')));
  return hash(JSON.stringify(entries.filter(input).sort().map(file => [file.startsWith(prefix) ? file.slice(prefix.length) : `../${file}`,
    ref ? hash(execFileSync('git', ['show', `${ref}:${file}`], {cwd: root, maxBuffer: 32 * 1024 * 1024})) : fileHash(path.join(root, file))])));
}

async function get(url, fetcher = fetch, headers = {}) {
  const fresh = url + (url.includes('?') ? '&' : '?') + '_check=' + Date.now() + '-' + Math.random().toString(16).slice(2);
  const response = await fetcher(fresh, {headers: {'Cache-Control': 'no-cache', ...headers}, signal: AbortSignal.timeout(120000)});
  assert(response.ok, `${url}: HTTP ${response.status}`);
  return response;
}

/** Verified immutable generations let an interrupted current-pair update recover.
 * Transport failures never become an empty registry or erase its history. */
export async function readRegistry(config, fetcher = fetch) {
  const base = `https://github.com/${config.repository}/releases/download/registry/`;
  const readPair = async (name, signatureName) => {
    const [body, signature] = await Promise.all([get(base + name, fetcher), get(base + signatureName, fetcher)]);
    const bytes = Buffer.from(await body.arrayBuffer());
    assert(bytes.length <= 16 * 1024 * 1024, 'Registry is too large');
    const signatureText = await signature.text();
    const checked = verifyIndex(bytes, signatureText, config.index.keys ?? {});
    assert(checked.ok, `Registry signature: ${checked.reason}`);
    const index = JSON.parse(bytes);
    assert(index.keyId === checked.keyId, 'Registry keyId does not match its signature');
    assert(!validateIndex(index).length, `Invalid registry: ${validateIndex(index).join('; ')}`);
    return {index, bytes, signature: signatureText};
  };
  const [stable, metadata] = await Promise.allSettled([
    readPair('index.json', 'index.json.sig'), readRelease(config.repository, 'registry', fetcher),
  ]);
  if (metadata.status === 'rejected') throw metadata.reason;
  assert(metadata.value, 'The registry release does not exist');
  const names = new Set((metadata.value.assets ?? []).map(asset => asset.name));
  const generations = [...new Set([...names].map(name => /^index-(\d+)\.json(?:\.sig)?$/.exec(name)).filter(Boolean)
    .map(match => Number(match[1])).filter(sequence => Number.isSafeInteger(sequence) && sequence > 0))].sort((a, b) => b - a);
  let selected = stable.status === 'fulfilled' ? stable.value : null;
  for (const sequence of generations) {
    if (selected && sequence < selected.index.sequence) break;
    if (!names.has(`index-${sequence}.json.sig`)) continue;
    let generation;
    try { generation = await readPair(`index-${sequence}.json`, `index-${sequence}.json.sig`); }
    catch { continue; }
    assert(generation.index.sequence === sequence, 'Registry generation filename has the wrong sequence');
    if (selected?.index.sequence === sequence) assert(selected.bytes.equals(generation.bytes), 'Conflicting signed registry generations');
    if (!selected || sequence > selected.index.sequence) selected = generation;
  }
  if (!selected) throw stable.status === 'rejected' ? stable.reason : new Error('No verified registry generation');
  const recovered = stable.status !== 'fulfilled' || !stable.value.bytes.equals(selected.bytes) || stable.value.signature !== selected.signature;
  return {...selected, recovered, maxSequence: Math.max(selected.index.sequence, ...generations)};
}

export async function readRelease(repository, tag, fetcher = fetch, {id} = {}) {
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  const headers = {Accept: 'application/vnd.github+json', 'Cache-Control': 'no-cache', ...(token ? {Authorization: 'Bearer ' + token} : {})};
  const base = 'https://api.github.com/repos/' + repository + '/releases';
  const read = url => fetcher(url + (url.includes('?') ? '&' : '?') + '_check=' + Date.now() + '-' + Math.random().toString(16).slice(2),
    {headers, signal: AbortSignal.timeout(120000)});
  if (id !== undefined) {
    assert(Number.isSafeInteger(id) && id > 0, 'Invalid release ID');
    const response = await read(base + '/' + id);
    if (response.status === 404) return null;
    assert(response.ok, 'Reading release ' + id + ': HTTP ' + response.status);
    const release = await response.json();
    assert(release.id === id && release.tag_name === tag, 'Release ID or tag does not match the expected release');
    return release;
  }
  const response = await read(base + '/tags/' + encodeURIComponent(tag));
  if (response.status !== 404) {
    assert(response.ok, 'Reading ' + tag + ': HTTP ' + response.status);
    return response.json();
  }
  // The tag endpoint is for published releases. Authenticated listings also
  // include drafts, whose tag may not exist until publication. Never cache the
  // pre-create 404 or a pre-upload asset listing during readback verification.
  for (let page = 1; ; page++) {
    const listing = await read(base + '?per_page=100&page=' + page);
    assert(listing.ok, 'Reading release inventory for ' + tag + ': HTTP ' + listing.status);
    const releases = await listing.json();
    assert(Array.isArray(releases), 'Invalid GitHub release inventory');
    const found = releases.find(release => release.tag_name === tag);
    if (found) return found;
    if (releases.length < 100) return null;
  }
}

/** The private key must be the one whose public half Loog trusts. */
export function checkSigningKey(config, privateKey) {
  assert(privateKey, 'LOOG_INDEX_KEY is required; automatic publication never produces an unsigned index');
  assert(config.index.keys?.[config.index['key-id']] === publicKeyOf(privateKey), 'Signing key does not match the trusted public key');
}
