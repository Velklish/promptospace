import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { productionLock } from '../scripts/production-lock.mjs';
import { releaseChannel } from '../scripts/release-source.mjs';
const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
test('only candidates can come from release branches', () => {
  const main = ['refs/remotes/origin/main'],
    rc = ['refs/remotes/origin/rc/next'];
  assert.equal(releaseChannel('v1.0.0', '1.0.0', main), false);
  for (const refs of [main, rc]) assert.equal(releaseChannel('v1.0.0-rc.3', '1.0.0-rc.3', refs), true);
  assert.throws(() => releaseChannel('v1.0.0', '1.0.0', rc));
  assert.throws(() => releaseChannel('v1.0.0-rc.3', '1.0.0-rc.3', ['refs/remotes/fork/rc/next']));
  assert.throws(() => releaseChannel('v1.0.0', '1.0.1', main));
  assert.throws(() => releaseChannel('v1.0.0-beta', '1.0.0-beta', main));
});
test('runtime lock excludes development entries and rejects drift', () => {
  const manifest = read('package.json'),
    lock = read('package-lock.json');
  const prod = productionLock(manifest, lock);
  const devLock = structuredClone(lock);
  devLock.packages['node_modules/typescript'].version = '1.0.0-rc.7';
  assert.deepEqual(productionLock(manifest, devLock), prod);
  assert.deepEqual(Object.keys(prod.packages), [
    '',
    'node_modules/promptobus',
    'node_modules/promptopack',
    'node_modules/smol-toml',
    'node_modules/yaml',
  ]);
  assert.doesNotMatch(JSON.stringify(prod), /devDependencies/);
  for (const patch of [
    { integrity: 'sha512-bad' },
    { resolved: 'https://example.org' },
    { version: '1.0.0-rc.4' },
    { dev: true },
  ]) {
    const altered = structuredClone(lock);
    Object.assign(altered.packages['node_modules/yaml'], patch);
    assert.throws(() => productionLock(manifest, altered));
  }
});
