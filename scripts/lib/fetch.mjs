// Pinned downloads: nothing is downloaded unless its SHA-256 is written down first.
import fs from 'node:fs';
import {downloadVerified} from './download.mjs';
import {assert, fileHash} from './util.mjs';

/** Download `url` to `destination` if it is not already there with the right hash. */
export async function fetchPinned(url, expected, destination, {offline = false, ...options} = {}) {
  if (fs.existsSync(destination) && fileHash(destination) === expected) return destination;
  assert(!offline, `Missing or corrupt offline input: ${destination}`);
  assert(new URL(url).protocol === 'https:', `Only https downloads are allowed: ${url}`);
  return downloadVerified({url, destination, sha256: expected}, options);
}
