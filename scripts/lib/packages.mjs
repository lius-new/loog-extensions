// Finished packages: what is handed to `check` and `dev` is a `.loogext`, not the way it
// was made. Each one is unpacked and must be a package Loog can import; how its project
// was laid out or built is not looked at.
import fs from 'node:fs';
import path from 'node:path';
import {WORK, assert, removeUnder} from './util.mjs';
import {extractPackage} from './archive.mjs';
import {checkExtension} from './manifest.mjs';
import {artifactName, validPlatform} from './platform.mjs';
import {runValidator} from './validator.mjs';

/** `.loogext` files named on the command line, or found in the folders named. */
export function packageFiles(paths) {
  return paths.flatMap(item => (fs.statSync(item).isDirectory()
    ? fs.readdirSync(item).filter(name => name.endsWith('.loogext')).sort().map(name => path.resolve(item, name))
    : [path.resolve(item)]));
}

/** The platform in `<id>-<version>-<platform>.loogext`. */
export function platformOf(file, manifest) {
  const name = path.basename(file), prefix = `${manifest.id}-${manifest.version}-`;
  assert(name.startsWith(prefix) && name.endsWith('.loogext'), `${name}: the file is named ${prefix}<platform>.loogext`);
  const platform = name.slice(prefix.length, -'.loogext'.length);
  assert(validPlatform(platform), `${name}: ${platform} is not a platform`);
  assert(artifactName(manifest.id, manifest.version, platform) === name, `${name}: unexpected file name`);
  return platform;
}

/**
 * Check every package. One result per extension: `{id, version, platforms}`, or
 * `{id, error}` for one that is rejected. With a `validator`, a package that contributes
 * highlighting must also be accepted by Loog's own loaders.
 */
export async function checkPackages(files, {work = WORK, validator, validate = runValidator} = {}) {
  assert(files.length, 'No packages were given');
  const scratch = path.join(work, 'check');
  const groups = new Map();
  for (const [number, file] of files.entries()) {
    const destination = path.join(scratch, String(number));
    removeUnder(work, destination);
    const directory = await extractPackage(file, destination);
    const {manifest, problems} = checkExtension(directory, {built: true});
    assert(!problems.length, `${path.basename(file)}:\n  ${problems.join('\n  ')}`);
    assert(path.basename(directory) === manifest.id, `${path.basename(file)}: the package root is not named ${manifest.id}`);
    const group = groups.get(manifest.id) ?? {id: manifest.id, items: []};
    group.items.push({file, directory, manifest, platform: platformOf(file, manifest)});
    groups.set(manifest.id, group);
  }
  const results = [];
  for (const {id, items} of groups.values()) {
    try {
      const [{manifest: {version}}] = items;
      assert(items.every(item => item.manifest.version === version), `${id}: the packages are of different versions`);
      assert(new Set(items.map(item => item.platform)).size === items.length, `${id}: two packages for one platform`);
      for (const item of items) if (validator && item.manifest.contributes?.highlight?.length) validate(validator, item.directory, null);
      results.push({id, version, platforms: items.map(item => item.platform)});
    } catch (error) {
      results.push({id, error: error.message});
    }
  }
  removeUnder(work, scratch);
  return results;
}
