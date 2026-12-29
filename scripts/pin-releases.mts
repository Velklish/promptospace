import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { assetUrl, productionLock, read, encode, versionPattern } from './production-lock.mts';
import { digest, releaseAsset, vendorBus } from './vendor.mts';

const { values } = parseArgs({
  options: {
    promptopack: { type: 'string' },
    promptobus: { type: 'string' },
    sha: { type: 'string' },
    assets: { type: 'string' },
  },
});
const manifest = read('package.json');
const lock = read('package-lock.json');
const input = path.resolve(values.assets ?? 'release/inputs');
mkdirSync(input, { recursive: true });
const changes = new Map<string, { file: string; url: string }>();
let vendor;
for (const name of ['promptopack', 'promptobus'] as const) {
  const version = values[name];
  if (!version) continue;
  assert.match(version, versionPattern);
  const filename = `${name}-${version}.tgz`;
  const file = path.join(input, filename);
  let url = assetUrl(name, version);
  if (!values.assets && !(await releaseAsset(url, file, { optional: name === 'promptobus' }))) {
    assert(values.sha, 'Specify --sha COMMIT for a source pin');
    vendor = { tag: 'v' + version, sha: values.sha };
    await vendorBus(vendor, input);
  }
  if (name === 'promptobus' && values.assets && values.sha) vendor = { tag: 'v' + version, sha: values.sha };
  if (vendor && name === 'promptobus') {
    assert.match(vendor.sha, /^[0-9a-f]{40}$/);
    url = assetUrl(name, version, true);
  }
  const doc = JSON.parse(execFileSync('tar', ['xOf', file, 'package/package.json'], { encoding: 'utf8' }));
  assert.equal(doc.name, name);
  assert.equal(doc.version, version);
  changes.set(name, { file, url });
  manifest.dependencies[name] = version;
}
assert(changes.size, 'Specify --promptopack VERSION or --promptobus VERSION [--sha COMMIT]');
const cwd = mkdtempSync(path.join(tmpdir(), 'resolve-'));
try {
  // Resolve only in scratch space. Restore canonical identities before persisting either lock.
  const scratch = structuredClone(manifest);
  for (const [name, { file }] of changes) scratch.dependencies[name] = 'file:' + file;
  writeFileSync(path.join(cwd, 'package.json'), encode(scratch));
  writeFileSync(path.join(cwd, 'package-lock.json'), encode(lock));
  execFileSync(
    'npm',
    [
      'install',
      '--package-lock-only',
      '--ignore-scripts',
      '--no-fund',
      '--no-audit',
      '--registry=https://registry.npmjs.org',
    ],
    { cwd, stdio: 'inherit' },
  );
  const next = read(path.join(cwd, 'package-lock.json'));
  next.packages[''].dependencies = manifest.dependencies;
  for (const [name, { url, file }] of changes) {
    const row = next.packages['node_modules/' + name];
    assert.equal(row.integrity, 'sha512-' + digest(file, 'sha512'));
    row.resolved = url;
  }
  const production = productionLock(manifest, next);
  for (const [name, doc] of Object.entries({
    'package.json': manifest,
    'package-lock.json': next,
    'production-lock.json': production,
  }))
    writeFileSync(name, encode(doc));
  if (values.promptobus) writeFileSync('vendor.json', encode(vendor ?? null));
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
