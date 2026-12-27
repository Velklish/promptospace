import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  chmodSync,
  mkdirSync,
  renameSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { read, versionPattern } from './production-lock.mjs';

export const digest = (file, algo = 'sha256') =>
  createHash(algo)
    .update(readFileSync(file))
    .digest(algo === 'sha512' ? 'base64' : 'hex');

export async function download(url, optional = false) {
  const response = await fetch(url, { signal: AbortSignal.timeout(90000) });
  if (optional && response.status === 404) return null;
  if (!response.ok) throw Error(`${response.status} fetching ${url}`);
  return Buffer.from(await response.arrayBuffer());
}

export async function releaseAsset(url, destination, { optional = false } = {}) {
  const bytes = await download(url, optional);
  if (!bytes) return false;
  const sums = await download(new URL('SHA256SUMS', url));
  const filename = path.basename(url);
  const sum = createHash('sha256').update(bytes).digest('hex');
  assert(
    sums
      .toString()
      .split(/\r?\n/)
      .some((line) => line === sum + '  ' + filename || line === sum + ' *' + filename),
    `Unverified release: ${filename}`,
  );
  writeFileSync(destination, bytes);
  return true;
}

export async function vendorBus({ tag, sha }, output) {
  assert.match(sha, /^[a-f0-9]{40}$/);
  const version = tag.slice(1);
  assert.match(version, versionPattern);
  assert.equal(tag, 'v' + version);
  const repo = 'Velklish/promptobus';
  const commit = JSON.parse((await download(`https://api.github.com/repos/${repo}/commits/${tag}`)).toString());
  assert.equal(commit.sha, sha, 'The upstream tag has moved');
  const cwd = mkdtempSync(path.join(tmpdir(), 'vendor-'));
  const run = (cmd, args, options = {}) => execFileSync(cmd, args, { cwd, stdio: 'inherit', ...options });
  mkdirSync(output, { recursive: true });
  try {
    const archive = await download(`https://codeload.github.com/${repo}/tar.gz/${sha}`);
    run('tar', ['xzf', '-', '--strip-components=1'], { input: archive, stdio: ['pipe', 'inherit', 'inherit'] });
    const manifest = read(path.join(cwd, 'package.json'));
    assert.equal(manifest.name, 'promptobus');
    assert.equal(manifest.version, version);
    if (!existsSync(path.join(cwd, 'dist/index.js'))) {
      // Build just the compiler closure. Never run upstream lifecycle scripts.
      const compiler = path.join(cwd, '.compiler');
      mkdirSync(compiler);
      const packages = ['typescript', '@types/node'].map((id) => {
        const pin = manifest.devDependencies[id];
        assert.match(pin, versionPattern);
        return id + '@' + pin;
      });
      run('npm', [
        'install',
        '--prefix',
        compiler,
        '--ignore-scripts',
        '--no-save',
        '--no-audit',
        '--no-fund',
        '--registry=https://registry.npmjs.org',
        ...packages,
      ]);
      renameSync(path.join(compiler, 'node_modules'), path.join(cwd, 'node_modules'));
      for (const config of ['tsconfig.json', 'tsconfig.runtime.json'])
        run(path.join(cwd, 'node_modules/.bin/tsc'), ['-p', config, '--removeComments']);
      for (const file of Object.values(manifest.bin)) chmodSync(path.join(cwd, file), 0o755);
    }
    // Source-only references are absent from the published file set.
    const readme = path.join(cwd, 'README.md');
    writeFileSync(readme, readFileSync(readme, 'utf8').replace(/^A change is complete when .*$/m, ''));
    run('npm', ['pack', '--ignore-scripts', '--silent', '--pack-destination', path.resolve(output)]);
    const filename = `promptobus-${version}.tgz`;
    writeFileSync(
      path.join(output, 'SHA256SUMS'),
      digest(path.join(output, filename)) + '  ' + filename + '\n',
    );
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

if (import.meta.main) await vendorBus(read('vendor.json'), process.argv[2] ?? 'release/vendor');
