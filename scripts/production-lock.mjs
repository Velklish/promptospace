import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';

export const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
export const encode = (value) => JSON.stringify(value, null, 2) + '\n';
export const versionPattern = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-rc\.(?:0|[1-9]\d*))?$/;

export function assetUrl(name, version, vendor = false) {
  const repository = vendor ? 'promptospace' : name;
  const prefix = vendor ? 'vendor-promptobus-' : '';
  return `https://github.com/Velklish/${repository}/releases/download/${prefix}v${version}/${name}-${version}.tgz`;
}

export function productionLock(manifest, lock) {
  const { name, version, dependencies, license, bin, engines } = manifest;
  assert.match(version, versionPattern);
  assert.equal(lock.lockfileVersion, 3);
  assert.equal(lock.name, name);
  assert.equal(lock.version, version);
  assert.equal(lock.packages[''].version, version);
  assert.deepEqual(lock.packages[''].dependencies, dependencies);
  assert.deepEqual(lock.packages[''].devDependencies, manifest.devDependencies);
  assert.doesNotMatch(encode([manifest, lock]), /file:|\/tmp\//i);
  const stable = !version.includes('-');
  const packages = { '': { name, version, license, dependencies, bin, engines } };
  function visit(edges) {
    for (const [id, pin] of Object.entries(edges).sort()) {
      assert.match(pin, versionPattern);
      const key = 'node_modules/' + id;
      const row = lock.packages[key];
      assert.equal(row.version, pin, key);
      if (packages[key]) continue;
      assert(
        !row.dev && !row.devDependencies && !row.optionalDependencies && !row.peerDependencies && !row.link,
        `Unsupported graph for ${id}`,
      );
      const allowed =
        id === 'promptobus'
          ? [assetUrl(id, pin, true), assetUrl(id, pin)]
          : id === 'promptopack'
            ? [assetUrl(id, pin)]
            : [`https://registry.npmjs.org/${id}/-/${id}-${pin}.tgz`];
      assert(allowed.includes(row.resolved), `Unexpected source for ${id}`);
      assert.match(row.integrity, /^sha512-[A-Za-z0-9+/]{86}==$/);
      packages[key] = row;
      visit(row.dependencies ?? {});
    }
  }
  visit(dependencies);
  for (const [key, row] of Object.entries(lock.packages)) {
    if (row.dev) continue;
    assert(Object.hasOwn(packages, key), `Unreachable runtime package ${key}`);
    if (stable) assert.doesNotMatch(encode(row), /-rc\./i, `Candidate in stable graph: ${key}`);
  }
  return { name, version, lockfileVersion: 3, requires: true, packages };
}

export function checkedLock() {
  const lock = productionLock(read('package.json'), read('package-lock.json'));
  assert.equal(readFileSync('production-lock.json', 'utf8'), encode(lock), 'Run npm run lock');
  return lock;
}

if (import.meta.main) {
  if (process.argv[2] === '--write')
    writeFileSync(
      'production-lock.json',
      encode(productionLock(read('package.json'), read('package-lock.json'))),
    );
  console.log('Verified runtime packages:', Object.keys(checkedLock().packages).length - 1);
}
