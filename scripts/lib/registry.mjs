// The registry: one entry file per extension, changed by pull request. An entry says
// who owns an extension and where each version's package can be downloaded, with its
// hash. Everything shown about an extension is read from the package itself, so it
// cannot disagree with it. See docs/registry-design.md.
import fs from 'node:fs';
import path from 'node:path';
import {ROOT, HASH, WORK, assert, hash, readJson, removeUnder} from './util.mjs';
import {checkExtension, validId} from './manifest.mjs';
import {compare, validVersion} from './semver.mjs';
import {validPlatform} from './platform.mjs';
import {MAX_ARCHIVE, extractPackage} from './archive.mjs';
import {fetchPinned} from './fetch.mjs';
import {REGISTRY_SCHEMA, describeDirectory, preview} from './index.mjs';

export const ENTRY_SCHEMA = 1;
export const entriesDirectory = (root = ROOT) => path.join(root, 'entries');
export const entryPath = (id, root = ROOT) => path.join(entriesDirectory(root), `${id}.json`);

const ENTRY_KEYS = ['schema', 'id', 'publisher', 'owners', 'repository', 'homepage', 'versions'];
const VERSION_KEYS = ['version', 'artifacts', 'yanked'];
const ARTIFACT_KEYS = ['platform', 'url', 'sha256', 'size'];
const OWNER = /^github:[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
/** Most rows of the contributions summary, and the longest text in one. */
const MAX_CONTRIBUTIONS = 512, MAX_CELL = 200;

const sameOwner = (a, b) => a.toLowerCase() === b.toLowerCase();
const oneLine = (text, limit) => typeof text === 'string' && text.trim() && [...text].length <= limit && !/[\r\n\0]/.test(text);
const webUrl = text => { try { return new URL(text).protocol === 'https:' && text.length <= 2000; } catch { return false; } };

/** Problems with an entry read from `<id>.json`; empty when it is well formed. */
export function validateEntry(entry, id) {
  const problems = [];
  const bad = message => problems.push(message);
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return ['the entry must be a JSON object'];
  for (const key of Object.keys(entry)) if (!ENTRY_KEYS.includes(key)) bad(`unknown field ${key}`);
  if (entry.schema !== ENTRY_SCHEMA) bad(`schema must be ${ENTRY_SCHEMA}`);
  if (!validId(entry.id)) bad(`invalid extension id ${JSON.stringify(entry.id)}`);
  else if (entry.id !== id) bad(`the file is for ${id} but the entry's id is ${entry.id}`);
  if (!oneLine(entry.publisher, 60)) bad('publisher must be one line of 1 to 60 characters');
  if (!Array.isArray(entry.owners) || !entry.owners.length) bad('owners must name at least one owner');
  else {
    for (const owner of entry.owners) if (!OWNER.test(owner ?? '')) bad(`invalid owner ${JSON.stringify(owner)}; write github:<login>`);
    if (new Set(entry.owners.map(owner => String(owner).toLowerCase())).size !== entry.owners.length) bad('an owner is listed twice');
  }
  for (const field of ['repository', 'homepage']) if (entry[field] !== undefined && !webUrl(entry[field])) bad(`${field} must be an https URL`);
  if (!Array.isArray(entry.versions) || !entry.versions.length) { bad('versions must list at least one version'); return problems; }
  const seen = new Set();
  let previous = null;
  for (const version of entry.versions) {
    const name = String(version?.version);
    const here = message => bad(`${name}: ${message}`);
    for (const key of Object.keys(version ?? {})) if (!VERSION_KEYS.includes(key)) here(`unknown field ${key}`);
    if (!validVersion(version?.version)) { here('invalid version'); continue; }
    if (seen.has(version.version)) here('listed twice');
    seen.add(version.version);
    if (previous && compare(previous, version.version) <= 0) here('versions must be newest first');
    previous = version.version;
    if (version.yanked !== undefined && !oneLine(version.yanked, 200)) here('yanked must give a one-line reason');
    if (!Array.isArray(version.artifacts) || !version.artifacts.length) { here('no packages'); continue; }
    const platforms = new Set();
    for (const artifact of version.artifacts) {
      for (const key of Object.keys(artifact ?? {})) if (!ARTIFACT_KEYS.includes(key)) here(`unknown field ${key} in a package`);
      if (!validPlatform(artifact?.platform)) here(`invalid platform ${artifact?.platform}`);
      if (platforms.has(artifact?.platform)) here(`platform ${artifact.platform} listed twice`);
      platforms.add(artifact?.platform);
      if (!webUrl(artifact?.url ?? '')) here(`the URL for ${artifact?.platform} must be https`);
      if (!HASH.test(artifact?.sha256 ?? '')) here(`invalid sha256 for ${artifact?.platform}`);
      if (!Number.isSafeInteger(artifact?.size) || artifact.size <= 0 || artifact.size > MAX_ARCHIVE) here(`invalid size for ${artifact?.platform}`);
    }
    if (platforms.has('any') && platforms.size > 1) here('a version is either for any platform or for named ones');
  }
  return problems;
}

/**
 * Whether `actor` (a forge login) may turn `base` (the entry as merged, or null for a
 * new one) into `entry`. An id belongs to whoever first registered it; the Loog
 * maintainers can change any entry, and only they hold the `loog.` ids and the
 * publisher name Loog.
 */
export function checkChange(entry, base, {actor, maintainers = []}) {
  const problems = [];
  const who = actor ? `github:${actor}` : null;
  assert(who, 'Say who is making the change (--actor <login>)');
  const maintainer = maintainers.some(name => sameOwner(name, who));
  const reserved = entry.id.startsWith('loog.') || String(entry.publisher).trim().toLowerCase() === 'loog';
  if (reserved && !(maintainer && entry.owners.every(owner => maintainers.some(name => sameOwner(name, owner))))) {
    problems.push('the id prefix loog. and the publisher name Loog are reserved for the Loog maintainers');
  }
  if (!base) {
    if (!maintainer && !entry.owners.some(owner => sameOwner(owner, who))) problems.push(`a new entry must list its registrant, ${who}, as an owner`);
    return problems;
  }
  if (!maintainer && !base.owners.some(owner => sameOwner(owner, who))) problems.push(`${who} is not an owner of ${entry.id}`);
  if (!maintainer && entry.publisher !== base.publisher) problems.push('the publisher is fixed when an id is first registered');
  for (const old of base.versions) {
    const now = entry.versions.find(version => version.version === old.version);
    if (!now) { problems.push(`${old.version}: a listed version cannot be removed; yank it instead`); continue; }
    if (JSON.stringify(now.artifacts) !== JSON.stringify(old.artifacts)) problems.push(`${old.version}: a listed version never changes; release a new version`);
  }
  return problems;
}

/** `{id, entry, problems}` for every entry file in `directory`. */
export function readEntries(directory = entriesDirectory()) {
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory).filter(name => name.endsWith('.json')).sort().map(name => {
    const id = name.slice(0, -'.json'.length);
    let entry = null, problems;
    try { entry = readJson(path.join(directory, name)); problems = validateEntry(entry, id); }
    catch (error) { problems = [`not valid JSON: ${error.message}`]; }
    return {id, entry, problems};
  });
}

/**
 * Download and check one version's packages. Each must match the hash and size in the
 * entry and be a package Loog can import, of this extension, version and publisher.
 * Returns the unpacked folder and manifest of the first package.
 */
export async function inspectVersion(entry, version, {work = WORK, download = fetchPinned, validate = null} = {}) {
  const scratch = path.join(work, 'registry', entry.id, version.version);
  removeUnder(work, scratch);
  let first = null;
  for (const [number, artifact] of version.artifacts.entries()) {
    const label = `${entry.id} ${version.version} (${artifact.platform})`;
    const file = await download(artifact.url, artifact.sha256, path.join(work, 'registry', 'downloads', `${artifact.sha256}.loogext`));
    assert(fs.statSync(file).size === artifact.size, `${label}: the download is not ${artifact.size} bytes`);
    const directory = await extractPackage(file, path.join(scratch, String(number)));
    const {manifest, problems} = checkExtension(directory, {built: true});
    assert(!problems.length, `${label}:\n  ${problems.join('\n  ')}`);
    assert(manifest.id === entry.id, `${label}: the package is of ${manifest.id}`);
    assert(manifest.version === version.version, `${label}: the package is version ${manifest.version}`);
    assert(manifest.publisher === entry.publisher, `${label}: the package names the publisher ${manifest.publisher}, not ${entry.publisher}`);
    if (validate && manifest.contributes?.highlight?.length) validate(directory);
    first ??= {directory, manifest};
  }
  return first;
}

const clip = text => { const value = String(text ?? ''); return [...value].length > MAX_CELL ? [...value].slice(0, MAX_CELL).join('') + '…' : value; };

/** What the extension contributes, one row per contribution, named as its manifest names them. */
export function contributionsOf(manifest) {
  const c = manifest.contributes ?? {};
  const rows = [];
  const add = (kind, id, detail = '') => rows.push({kind, id: clip(id), ...(detail ? {detail: clip(detail)} : {})});
  for (const command of c.commands ?? []) add('commands', command.id, command.title);
  for (const kind of ['themes', 'languages', 'highlight', 'snippets']) for (const resource of c[kind] ?? []) add(kind, resource.id, resource.path);
  for (const locale of c.locales ?? []) add('locales', locale.id, `${locale.label} (${locale.tag})`);
  for (const query of c.highlight_queries ?? []) add('highlight_queries', query.id, `${query.grammar}/${query.file}`);
  for (const provider of c.language_service?.providers ?? []) add('language_service', provider.id, `${provider.kind}: ${(provider.selector?.languages ?? []).join(', ')}`);
  for (const server of c.language_service?.servers ?? []) add('language_service', server.id, (server.languages ?? []).join(', '));
  for (const item of c.previews ?? []) add('previews', item.label ?? item.program, (item.extensions ?? []).join(', '));
  for (const setting of c.settings ?? []) add('settings', setting.key, setting.kind);
  return rows.slice(0, MAX_CONTRIBUTIONS);
}

/** The details file of an extension: its README, changelog and contributions. */
export function detailsOf(id, directory, manifest) {
  const {readme, changelog} = preview(id, directory, manifest);
  return {schema: 1, id, ...(readme !== undefined ? {readme} : {}), ...(changelog !== undefined ? {changelog} : {}), contributions: contributionsOf(manifest)};
}

const detailsName = (id, bytes) => `details-${id}-${hash(bytes).slice(0, 16)}.json`;

/** The version's fields in the index, from its manifest. */
const versionRecord = (version, manifest, published) => ({
  version: version.version, ...(manifest.api ? {api: manifest.api} : {}), engines: manifest.engines,
  capabilities: manifest.capabilities ?? [], requires: manifest.requires ?? [], recommends: manifest.recommends ?? [],
  artifacts: version.artifacts.map(({platform, url, sha256, size}) => ({platform, url, sha256, size})).sort((a, b) => (a.platform < b.platform ? -1 : 1)),
  published,
});

/**
 * The index for `entries`, and the details files it refers to ({name: bytes}).
 * Versions already in `previous` (the index last published) keep what was read from
 * their packages and their publication time; only new versions are downloaded.
 * `base` is where the details files are downloaded from.
 */
export async function buildRegistry({entries, previous = null, base, keyId, validityDays, now = new Date(), inspect, work = WORK}) {
  const reusable = previous?.schema === REGISTRY_SCHEMA ? previous : null;
  const details = new Map();
  const extensions = [];
  for (const entry of [...entries].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const before = reusable?.extensions.find(extension => extension.id === entry.id);
    const versions = [];
    let fresh = null;
    for (const [position, version] of entry.versions.entries()) {
      const old = before?.versions.find(candidate => candidate.version === version.version);
      let record;
      if (old) {
        assert(JSON.stringify(old.artifacts) === JSON.stringify(versionRecord(version, {}, '').artifacts),
          `${entry.id} ${version.version} is already published with different packages; release a new version`);
        record = {...old};
        delete record.yanked;
      } else {
        const inspected = await inspect(entry, version);
        record = versionRecord(version, inspected.manifest, now.toISOString());
        if (position === 0) fresh = inspected;
      }
      if (version.yanked) record.yanked = version.yanked;
      versions.push(record);
    }
    // What the newest version's package says about the extension: read from it now
    // when it is new, kept from the last index when it is not.
    let summary;
    if (fresh) {
      const {id: _id, publisher: _publisher, readme: _readme, changelog: _changelog, ...list} = describeDirectory(entry.id, fresh.directory).entry;
      const bytes = Buffer.from(JSON.stringify(detailsOf(entry.id, fresh.directory, fresh.manifest), null, 2) + '\n');
      const name = detailsName(entry.id, bytes);
      details.set(name, bytes);
      summary = {...list, details: {url: `${base}/${name}`, sha256: hash(bytes), size: bytes.length}};
    } else {
      assert(before, `${entry.id}: nothing was read from a package`);
      const {id: _id, publisher: _publisher, repository: _repository, homepage: _homepage, versions: _versions, ...kept} = before;
      summary = kept;
    }
    // The entry owns the publisher and the links.
    extensions.push({
      id: entry.id, publisher: entry.publisher, ...summary,
      ...(entry.repository ? {repository: entry.repository} : {}), ...(entry.homepage ? {homepage: entry.homepage} : {}),
      versions,
    });
  }
  const index = {
    schema: REGISTRY_SCHEMA, generated: now.toISOString(),
    expires: new Date(now.getTime() + validityDays * 86400000).toISOString(),
    sequence: (previous?.sequence ?? 0) + 1, keyId, extensions,
  };
  return {index, details};
}

/** Markdown for a pull request: what an entry's newest version will look like once merged. */
export function describeForReview(entry, inspected) {
  const {entry: list} = describeDirectory(entry.id, inspected.directory);
  const details = detailsOf(entry.id, inspected.directory, inspected.manifest);
  const lines = [`### ${list.name} \`${entry.id}\` ${inspected.manifest.version}`, '',
    `Publisher: ${entry.publisher} · License: ${list.license ?? 'not stated'}`, '', list.description, '',
    `Categories: ${(list.categories ?? []).join(', ') || 'none'}`, ''];
  if (entry.repository || entry.homepage) lines.push(`Links: ${[entry.repository, entry.homepage].filter(Boolean).join(' · ')}`, '');
  lines.push(`**Contributions (${details.contributions.length})**`, '');
  for (const row of details.contributions.slice(0, 20)) lines.push(`- ${row.kind}: \`${row.id}\`${row.detail ? ` — ${row.detail}` : ''}`);
  if (details.contributions.length > 20) lines.push(`- … and ${details.contributions.length - 20} more`);
  const excerpt = text => (text.length > 2000 ? `${text.slice(0, 2000)}\n…` : text);
  for (const [title, text] of [['README', details.readme], ['Changelog', details.changelog]]) {
    if (text) lines.push('', `<details><summary>${title}</summary>`, '', excerpt(text), '', '</details>');
  }
  return lines.join('\n') + '\n';
}
