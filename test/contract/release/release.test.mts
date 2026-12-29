import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { gunzipSync, gzipSync } from 'node:zlib';
import { gzip } from 'pako';
import { normalizeGzip, sanitizeManifest } from '../../../scripts/vendor.mts';
import { put, scratch } from '../../support/fixtures.mts';
import { productionLock } from '../../../scripts/production-lock.mts';
import { releaseChannel } from '../../../scripts/release-source.mts';
const read = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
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

test('release compression preserves the tar stream across different gzip encoders', (t) => {
  const root = scratch(t);
  const stream = Buffer.from('A deterministic archive member.\n'.repeat(500));
  const compressed = gzipSync(stream, { level: 1 });
  compressed[9] = 3;
  const first = put(root, 'linux.tgz', compressed);
  const second = put(root, 'portable.tgz', gzipSync(stream, { level: 9 }));
  assert(!readFileSync(first).equals(readFileSync(second)));
  normalizeGzip(first, gzip);
  normalizeGzip(second, gzip);
  const result = readFileSync(first);
  assert(result.equals(readFileSync(second)));
  assert.equal(result[9], 255);
  assert(gunzipSync(result).equals(stream));
});

test('staged manifests preserve runtime metadata and omit development tools and scripts', (t) => {
  const root = scratch(t);
  const runtime = {
    name: 'fixture',
    version: '1.0.0',
    dependencies: { yaml: '2.9.1' },
    bin: { fixture: 'bin/fixture.js' },
  };
  const file = put(
    root,
    'package.json',
    JSON.stringify({ ...runtime, devDependencies: { backslop: '1' }, scripts: { prepare: 'npm run build' } }),
  );
  sanitizeManifest(root);
  assert.deepEqual(read(file), runtime);
});
