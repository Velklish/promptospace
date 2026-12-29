import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
  chmodSync,
  mkdirSync,
  renameSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { gunzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { gzip as compress } from 'pako';
import { encode, read, versionPattern } from './production-lock.mts';

type Run = (cmd: string, args: string[]) => void;
export function sanitizeManifest(root: string) {
  const file = path.join(root, 'package.json');
  const manifest = read(file);
  delete manifest.devDependencies;
  delete manifest.scripts;
  writeFileSync(file, encode(manifest));
}

export const digest = (file: string, algo = 'sha256') =>
  createHash(algo)
    .update(readFileSync(file))
    .digest(algo === 'sha512' ? 'base64' : 'hex');

export function download(url: string | URL): Promise<Buffer>;
export function download(url: string | URL, optional: boolean): Promise<Buffer | null>;
export async function download(url: string | URL, optional = false): Promise<Buffer | null> {
  const response = await fetch(url, { signal: AbortSignal.timeout(90000) });
  if (optional && response.status === 404) return null;
  if (!response.ok) throw Error(`${response.status} fetching ${url}`);
  return Buffer.from(await response.arrayBuffer());
}

export async function releaseAsset(url: string, destination: string, { optional = false } = {}) {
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

// Node builds can ship different deflaters even at the same Node and npm versions.
// Preserve npm's exact tar stream and fix compression, timestamp and the gzip OS byte.
export function normalizeGzip(file: string, gzip: typeof compress) {
  const bytes = gzip(gunzipSync(readFileSync(file)), { level: 9 });
  bytes[9] = 255;
  writeFileSync(file, bytes);
}

function installToolchain(cwd: string, manifest: { devDependencies: Record<string, string> }, run: Run) {
  // Bootstrap runs before this checkout has node_modules. Install tools in a separate
  // directory so the upstream manifest cannot add dependencies or lifecycle scripts.
  const tools = path.join(cwd, '.compiler');
  mkdirSync(tools);
  const compressor = read('package-lock.json').packages['node_modules/pako'];
  const packages = ['pako@' + compressor.version];
  for (const id of ['typescript', '@types/node']) {
    const pin = manifest.devDependencies[id];
    assert.match(pin, versionPattern);
    packages.push(id + '@' + pin);
  }
  run('npm', [
    'install',
    '--prefix',
    tools,
    '--ignore-scripts',
    '--save-exact',
    '--no-audit',
    '--no-fund',
    '--registry=https://registry.npmjs.org',
    ...packages,
  ]);
  const installed = read(path.join(tools, 'package-lock.json')).packages['node_modules/pako'];
  assert.equal(installed.integrity, compressor.integrity);
  renameSync(path.join(tools, 'node_modules'), path.join(cwd, 'node_modules'));
  return createRequire(path.join(cwd, 'package.json'))('pako').gzip;
}

function buildBus(cwd: string, run: Run) {
  // Keep EventEmitter's default type implicit in both emitted RPC declarations.
  // The inferred Node 20 default ([never]) is not a valid Node 26 event map.
  const rpc = path.join(cwd, 'src/transport/json-rpc-stdio.ts');
  const method = 'onNotification(fn: (message: unknown) => void)';
  const rpcSource = readFileSync(rpc, 'utf8');
  assert(rpcSource.includes(method + ' {'), 'Unexpected upstream notification signature');
  writeFileSync(rpc, rpcSource.replace(method + ' {', method + ': () => EventEmitter {'));

  run(path.join(cwd, 'node_modules/.bin/tsc'), ['-p', 'tsconfig.json', '--removeComments']);
  // Encode the transliteration keys as equivalent JavaScript escapes in the public archive.
  const protocol = path.join(cwd, 'dist/protocol/addresses.js');
  const js = readFileSync(protocol, 'utf8');
  writeFileSync(
    protocol,
    js.replace(/[\u0400-\u04ff](?=: ')/gu, (key) => '\\u' + key.charCodeAt(0).toString(16).padStart(4, '0')),
  );
  const prompts = 'orchestration/prompts/README.md';
  copyFileSync(path.join(cwd, 'src', prompts), path.join(cwd, 'dist', prompts));

  // Read the two static templates as data. Never evaluate the upstream build script.
  const script = path.join(cwd, 'scripts/build.mts');
  const build = readFileSync(existsSync(script) ? script : path.join(cwd, 'scripts/build.mjs'), 'utf8');
  const template = /^  '?([\w-]+)'?: `((?:[^\\`$]|\\[\\`$]|\$(?!\{))*)`,$/gm;
  const wrappers = new Map(Array.from(build.matchAll(template), ([, name, source]) => [name, source]));
  for (const name of ['promptobus', 'promptobus-bb-root']) {
    const source = wrappers.get(name);
    assert(
      source && source.startsWith('#!/usr/bin/env node\n') && source.includes(`../dist/bin/${name}.js`),
      `Missing or unsupported wrapper: ${name}`,
    );
    const file = path.join(cwd, 'bin', name + '.js');
    writeFileSync(file, source.replace(/\\([\\`$])/g, '$1'));
    chmodSync(file, 0o755);
  }
}

export async function vendorBus({ tag, sha }: { tag: string; sha: string }, output: string) {
  assert.match(sha, /^[a-f0-9]{40}$/);
  const version = tag.slice(1);
  assert.match(version, versionPattern);
  assert.equal(tag, 'v' + version);
  const repo = 'Velklish/promptobus';
  const commit = JSON.parse((await download(`https://api.github.com/repos/${repo}/commits/${tag}`)).toString());
  assert.equal(commit.sha, sha, 'The upstream tag has moved');
  const cwd = realpathSync(mkdtempSync(path.join(tmpdir(), 'vendor-')));
  const run = (cmd: string, args: string[], options: import('node:child_process').ExecFileSyncOptions = {}) =>
    execFileSync(cmd, args, { cwd, stdio: 'inherit', ...options });
  mkdirSync(output, { recursive: true });
  try {
    const archive = await download(`https://codeload.github.com/${repo}/tar.gz/${sha}`);
    run('tar', ['xzf', '-', '--strip-components=1'], { input: archive, stdio: ['pipe', 'inherit', 'inherit'] });
    const manifest = read(path.join(cwd, 'package.json'));
    assert.equal(manifest.name, 'promptobus');
    assert.equal(manifest.version, version);
    const gzip = installToolchain(cwd, manifest, run);
    buildBus(cwd, run);
    // Source-only references are absent from the published file set.
    const readme = path.join(cwd, 'README.md');
    writeFileSync(readme, readFileSync(readme, 'utf8').replace(/^A change is complete when .*$/m, ''));
    sanitizeManifest(cwd);
    run('npm', ['pack', '--ignore-scripts', '--silent', '--pack-destination', path.resolve(output)]);
    const filename = `promptobus-${version}.tgz`;
    normalizeGzip(path.join(output, filename), gzip);
    writeFileSync(
      path.join(output, 'SHA256SUMS'),
      digest(path.join(output, filename)) + '  ' + filename + '\n',
    );
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

if (import.meta.main) await vendorBus(read('vendor.json'), process.argv[2] ?? 'release/vendor');
