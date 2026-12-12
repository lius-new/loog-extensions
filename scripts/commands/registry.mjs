// registry: the entries in entries/ are the registry. `check` judges a pull request,
// `build` makes the index from the entries, `publish` signs and uploads it. See
// docs/registry-design.md.
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {DIST, ROOT, WORK, assert, readJson, writeAtomic} from '../lib/util.mjs';
import {loadConfig} from '../lib/config.mjs';
import {parseArgs} from '../lib/cli.mjs';
import {findValidator, runValidator} from '../lib/validator.mjs';
import {GitHubReleases, REGISTRY_TAG} from '../lib/github.mjs';
import {checkSigningKey, readRegistry} from '../lib/release.mjs';
import {signIndex} from '../lib/sign.mjs';
import {indexFile, signatureFile, validateIndex} from '../lib/index.mjs';
import {buildRegistry, checkChange, describeForReview, entryPath, inspectVersion, readEntries, validateEntry} from '../lib/registry.mjs';

export const usage = 'registry <check|build|publish|preflight>    Check a pull request\'s entries, build the index from the entries, sign and publish it; preflight checks the signing key';

const COMMENT_MARKER = '<!-- registry-check -->';
const git = (...args) => execFileSync('git', args, {cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024});
const releaseBase = config => `https://github.com/${config.repository}/releases/download/${REGISTRY_TAG}`;

function validatorOptions() {
  const validator = findValidator();
  if (!validator) console.warn('loog-ext-validate was not found; highlight packages are checked structurally only.');
  return validator ? {validate: directory => runValidator(validator, directory, null)} : {};
}

/** The entry files a pull request changed, as `{id, status}`; anything else under entries/ is a problem. */
function changedEntries(base) {
  const mergeBase = git('merge-base', base, 'HEAD').trim();
  const changes = [], stray = [];
  for (const line of git('diff', '--name-status', '--no-renames', `${mergeBase}...HEAD`, '--', 'entries').split('\n').filter(Boolean)) {
    const [status, file] = line.split('\t');
    const match = /^entries\/([^/]+)\.json$/.exec(file);
    if (match) changes.push({id: match[1], status: status[0]}); else stray.push(file);
  }
  return {mergeBase, changes, stray};
}

function entryAt(revision, id) {
  try { return JSON.parse(git('show', `${revision}:entries/${id}.json`)); } catch { return null; }
}

/** Judge one changed entry; returns its problems and, when a new version was read, its review text. */
async function judge({id, status}, {mergeBase, actor, maintainers, inspectOptions}) {
  const before = entryAt(mergeBase, id);
  if (status === 'D') {
    const who = `github:${actor}`;
    return {id, problems: maintainers.some(name => name.toLowerCase() === who.toLowerCase()) ? [] : ['only the Loog maintainers can remove an entry; yank its versions instead'], review: ''};
  }
  const file = entryPath(id);
  let entry;
  try { entry = readJson(file); } catch (error) { return {id, problems: [`not valid JSON: ${error.message}`], review: ''}; }
  const problems = validateEntry(entry, id);
  if (problems.length) return {id, problems, review: ''};
  problems.push(...checkChange(entry, before, {actor, maintainers}));
  if (problems.length) return {id, problems, review: ''};
  const known = new Set((before?.versions ?? []).map(version => version.version));
  let review = '';
  for (const [position, version] of entry.versions.entries()) {
    if (known.has(version.version)) continue;
    try {
      const inspected = await inspectVersion(entry, version, inspectOptions);
      if (position === 0) review = describeForReview(entry, inspected);
    } catch (error) { problems.push(error.message); }
  }
  return {id, problems, review};
}

async function check(argv, config) {
  const {options} = parseArgs(argv, {base: 'string', actor: 'string', comment: 'string'});
  const actor = options.actor ?? process.env.GITHUB_ACTOR;
  const maintainers = config.registry?.maintainers ?? [];
  const {mergeBase, changes, stray} = changedEntries(options.base ?? 'origin/main');
  const inspectOptions = {work: WORK, ...validatorOptions()};
  const results = [];
  for (const change of changes) results.push(await judge(change, {mergeBase, actor, maintainers, inspectOptions}));
  const lines = [COMMENT_MARKER, '## Registry check', ''];
  if (!changes.length && !stray.length) lines.push('No entries changed.');
  for (const file of stray) lines.push(`- ❌ \`${file}\`: entries/ holds only \`<id>.json\` files.`);
  for (const result of results) {
    lines.push(`- ${result.problems.length ? '❌' : '✅'} \`${result.id}\``);
    for (const problem of result.problems) lines.push(`  - ${problem.replaceAll('\n', ' ')}`);
  }
  for (const result of results.filter(item => item.review)) lines.push('', result.review);
  const text = lines.join('\n') + '\n';
  console.log(text);
  if (options.comment) writeAtomic(path.resolve(options.comment), text);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
  assert(!stray.length && results.every(result => !result.problems.length), 'The registry check found problems');
}

/** Build the index and details files from the entries into `dist/index`. */
async function build(argv, config) {
  const {options} = parseArgs(argv, {previous: 'string', fresh: 'boolean'});
  const entries = readEntries();
  const broken = entries.filter(item => item.problems.length);
  assert(!broken.length, broken.map(item => `${item.id}:\n  ${item.problems.join('\n  ')}`).join('\n'));
  let current = null;
  if (options.previous) current = {index: readJson(path.resolve(options.previous))};
  else if (!options.fresh) current = await readRegistry(config);
  const {index, details} = await buildRegistry({
    entries: entries.map(item => item.entry), previous: current?.index ?? null, base: releaseBase(config),
    keyId: config.index['key-id'], validityDays: config.index['validity-days'],
    inspect: (entry, version) => inspectVersion(entry, version, {work: WORK, ...validatorOptions()}),
  });
  // A sequence is never reused, not even one only an interrupted publication reached.
  index.sequence = Math.max(current?.maxSequence ?? 0, current?.index.sequence ?? 0) + 1;
  const problems = validateIndex(index);
  assert(!problems.length, `Invalid generated index: ${problems.join('; ')}`);
  const out = path.dirname(indexFile(DIST));
  fs.rmSync(out, {recursive: true, force: true});
  const bytes = Buffer.from(JSON.stringify(index, null, 2) + '\n');
  writeAtomic(indexFile(DIST), bytes);
  for (const [name, content] of details) writeAtomic(path.join(out, name), content);
  const key = process.env.LOOG_INDEX_KEY;
  if (key) {
    checkSigningKey(config, key);
    writeAtomic(signatureFile(DIST), signIndex(bytes, key, config.index['key-id']));
  }
  console.log(`Built index ${index.sequence}: ${index.extensions.length} extension(s), ${details.size} new details file(s)${key ? ', signed' : ', not signed'}.`);
  return {index, bytes, details, current};
}

async function publish(argv, config) {
  checkSigningKey(config, process.env.LOOG_INDEX_KEY);
  const {index, bytes, details, current} = await build(argv, config);
  const releases = new GitHubReleases(config.repository);
  releases.ensureRegistry();
  const out = path.dirname(indexFile(DIST));
  const signature = fs.readFileSync(signatureFile(DIST), 'utf8');
  // The index refers to the details files: they go up first, and are never replaced.
  const present = new Set(releases.view(REGISTRY_TAG).assets.map(asset => asset.name));
  const missing = [...details.keys()].filter(name => !present.has(name));
  if (missing.length) releases.upload(REGISTRY_TAG, missing.map(name => path.join(out, name)));
  // An immutable generation first, then the two current files that name it.
  const generation = path.join(out, `index-${index.sequence}.json`);
  writeAtomic(generation, bytes);
  writeAtomic(`${generation}.sig`, signature);
  releases.upload(REGISTRY_TAG, [generation, `${generation}.sig`]);
  const staged = await readRegistry(config);
  assert(staged.index.sequence === index.sequence && staged.bytes.equals(bytes) && staged.signature === signature, 'The uploaded generation did not verify');
  releases.upload(REGISTRY_TAG, [indexFile(DIST), signatureFile(DIST)], {clobber: true});
  const result = await readRegistry(config);
  assert(!result.recovered && result.bytes.equals(bytes) && result.signature === signature, 'The published index and signature did not verify');
  console.log(`Published index ${index.sequence} (previously ${current?.index.sequence ?? 'none'}).`);
}

export async function run(argv) {
  const [action, ...rest] = argv;
  const actions = {check, build, publish, preflight: async (_argv, config) => checkSigningKey(config, process.env.LOOG_INDEX_KEY)};
  assert(actions[action], usage);
  await actions[action](rest, loadConfig());
}
