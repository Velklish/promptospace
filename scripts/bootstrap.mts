import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, copyFileSync, writeFileSync, cpSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { read, checkedLock, encode } from './production-lock.mts';
import { digest, vendorBus, releaseAsset } from './vendor.mts';

const lock = checkedLock();
const inputs = path.resolve('release/inputs');
mkdirSync(inputs, { recursive: true });
const resolved = read('package-lock.json');
const vendor = read('vendor.json');
for (const [key, row] of Object.entries(lock.packages)) {
  if (!('resolved' in row) || !row.resolved.startsWith('https://github.com/')) continue;
  const filename = path.basename(row.resolved);
  const local = path.join(inputs, filename);
  if (process.argv[2]) {
    copyFileSync(path.resolve(process.argv[2], filename), local);
  } else if (key === 'node_modules/promptobus' && vendor) {
    await vendorBus(vendor, inputs);
  } else {
    await releaseAsset(row.resolved, local);
  }
  assert.equal('sha512-' + digest(local, 'sha512'), row.integrity);
  resolved.packages[key].resolved = pathToFileURL(local).href;
}

// Only the disposable install has local resolutions. npm verifies every locked integrity.
const cwd = mkdtempSync(path.join(tmpdir(), 'dependencies-'));
try {
  copyFileSync('package.json', path.join(cwd, 'package.json'));
  writeFileSync(path.join(cwd, 'package-lock.json'), encode(resolved));
  execFileSync(
    'npm',
    ['ci', '--ignore-scripts', '--no-fund', '--no-audit', '--registry=https://registry.npmjs.org'],
    { cwd, stdio: 'inherit' },
  );
  if (existsSync('node_modules')) rmSync('node_modules', { recursive: true });
  cpSync(path.join(cwd, 'node_modules'), 'node_modules', { recursive: true, verbatimSymlinks: true });
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
