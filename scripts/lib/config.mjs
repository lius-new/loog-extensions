// loog-ext.toml, with the checks that keep a typo from publishing to the wrong place.
import fs from 'node:fs';
import path from 'node:path';
import {ROOT, assert, readToml} from './util.mjs';
import {validId} from './manifest.mjs';

export function loadConfig(root = ROOT) {
  const file = path.join(root, 'loog-ext.toml');
  assert(fs.existsSync(file), 'loog-ext.toml is missing');
  const config = readToml(file);
  assert(config.schema === 1, 'loog-ext.toml: schema must be 1');
  assert(/^[\w.-]+\/[\w.-]+$/.test(config.repository ?? ''), 'loog-ext.toml: repository must be owner/name');
  assert(Array.isArray(config.bundled) && config.bundled.every(validId), 'loog-ext.toml: bundled must list extension ids');
  assert(new Set(config.bundled).size === config.bundled.length, 'loog-ext.toml: bundled lists an extension twice');
  // The people who can change any registry entry and hold the loog. ids, as `github:<login>`.
  const maintainers = config.registry?.maintainers ?? [];
  assert(Array.isArray(maintainers) && maintainers.every(name => /^github:[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(name)), 'loog-ext.toml: registry.maintainers must list github:<login> names');
  const index = config.index ?? {};
  assert(typeof index['key-id'] === 'string' && /^[\w.-]+$/.test(index['key-id']), 'loog-ext.toml: index.key-id is required');
  assert(Number.isInteger(index['validity-days']) && index['validity-days'] > 0, 'loog-ext.toml: index.validity-days must be a positive number');
  return config;
}
