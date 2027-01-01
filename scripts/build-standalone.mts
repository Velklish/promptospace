import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gzip } from 'pako';
import { create, extract } from 'tar';
import { checkedLock, read, type PackageRow } from './production-lock.mts';
import { digest, download, normalizeGzip, sanitizeManifest, releaseAsset, vendorBus } from './vendor.mts';

const lock = checkedLock();
const output = path.resolve('release');
const inputs = path.join(output, 'inputs');
const base = lock.name + '-' + lock.version;
const canonical = base + '.tgz';
const standalone = base + '-standalone.tgz';
const busRow = lock.packages['node_modules/promptobus'];
assert('resolved' in busRow);
const bus = path.basename(busRow.resolved);

async function materialize(root: string, key: string, row: PackageRow) {
  const file = path.join(inputs, path.basename(row.resolved));
  if (!existsSync(file)) {
    if (key === 'node_modules/promptobus' && read('vendor.json')) await vendorBus(read('vendor.json'), inputs);
    else if (row.resolved.startsWith('https://github.com/')) await releaseAsset(row.resolved, file);
    else writeFileSync(file, await download(row.resolved));
  }
  assert.equal('sha512-' + digest(file, 'sha512'), row.integrity, `Invalid release bytes for ${key}`);
  const dest = path.join(root, key);
  mkdirSync(dest, { recursive: true });
  await extract({ file, cwd: dest, strip: 1, strict: true });
  const doc = read(path.join(dest, 'package.json'));
  assert.equal(doc.name, key.slice('node_modules/'.length));
  assert.equal(doc.version, row.version);
  assert.deepEqual(doc.dependencies ?? {}, row.dependencies ?? {});
  sanitizeManifest(dest);
}

async function pack(cwd: string, root: string, filename: string) {
  const files = [];
  for (const relative of readdirSync(root, { recursive: true, encoding: 'utf8' }).sort()) {
    const file = path.join(root, relative);
    const stat = lstatSync(file);
    if (stat.isDirectory()) continue;
    assert(stat.isFile() && stat.nlink === 1, `Unexpected entry: ${relative}`);
    chmodSync(file, stat.mode & 0o111 ? 0o755 : 0o644);
    files.push('package/' + relative);
  }
  await create({ cwd, file: path.join(output, filename), gzip: true, noMtime: true, portable: true }, files);
  normalizeGzip(path.join(output, filename), gzip);
}

async function build() {
  const cwd = mkdtempSync(path.join(tmpdir(), 'standalone-'));
  mkdirSync(inputs, { recursive: true });
  try {
    const previous = 'promptospace-0.2.0-standalone.tgz';
    const fixture = path.join(inputs, previous);
    if (!existsSync(fixture))
      await releaseAsset(
        `https://github.com/Velklish/promptospace/releases/download/v0.2.0/${previous}`,
        fixture,
      );
    execFileSync('npm', ['pack', '--silent', '--ignore-scripts', '--pack-destination', cwd], {
      stdio: 'inherit',
    });
    await extract({ cwd, file: path.join(cwd, canonical), strict: true });
    const root = path.join(cwd, 'package');
    assert.deepEqual(read(path.join(root, 'production-lock.json')), lock);
    sanitizeManifest(root);
    await pack(cwd, root, canonical);
    for (const [key, row] of Object.entries(lock.packages)) {
      if ('resolved' in row) await materialize(root, key, row);
    }
    // Omit development guides with references outside the runtime packages. Preserve licenses.
    for (const id of ['yaml', 'smol-toml'])
      rmSync(path.join(root, 'node_modules', id, 'README.md'), { force: true });
    await pack(cwd, root, standalone);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
  copyFileSync(path.join(inputs, bus), path.join(output, bus));
  copyFileSync('production-lock.json', path.join(output, 'production-lock.json'));
  copyFileSync('dist/store/archive.mjs', path.join(output, 'install.mjs'));
  copyFileSync('scripts/install.sh', path.join(output, 'install.sh'));
  const archives = [canonical, standalone, bus];
  for (const file of archives) {
    execFileSync(process.execPath, ['scripts/audit-public.mts', '--tarball', path.join(output, file)], {
      stdio: 'inherit',
    });
  }
  const sum = (name: string) => digest(path.join(output, name)) + '  ' + name + '\n';
  const assets = [...archives, 'production-lock.json', 'install.mjs', 'install.sh'];
  writeFileSync(path.join(output, 'SHA256SUMS'), assets.map(sum).join(''));
  if (read('vendor.json')) {
    const vendor = path.join(output, 'vendor');
    mkdirSync(vendor, { recursive: true });
    copyFileSync(path.join(output, bus), path.join(vendor, bus));
    writeFileSync(path.join(vendor, 'SHA256SUMS'), sum(bus));
  }
  console.log(`Verified ${archives.length} archives and ${assets.length} release checksums`);
}

await build();
