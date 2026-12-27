import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  rmdirSync,
} from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { versionPattern } from './archive.mjs';
import { atomicWrite, json, physical, privateDir, readJson, record, validName } from './files.js';
import { installShims } from './shims.js';

interface Receipt {
  version: string;
  sha256: string;
  tree: string;
}
export interface Pointer extends Receipt {
  previous?: Receipt;
}

function isReceipt(value: unknown): value is Receipt {
  return (
    record(value) &&
    typeof value.version === 'string' &&
    versionPattern.test(value.version) &&
    typeof value.sha256 === 'string' &&
    /^[a-f0-9]{64}$/.test(value.sha256) &&
    typeof value.tree === 'string' &&
    /^[a-f0-9]{64}$/.test(value.tree)
  );
}

export function current(home: string, name: string): Pointer | undefined {
  const relative = `.agents/cli/${validName(name)}/current.json`;
  physical(home, relative, false, true);
  const state = readJson(home, relative);
  if (state === undefined) return;
  if (!isReceipt(state) || ('previous' in state && !isReceipt(state.previous)))
    throw Error('Invalid CLI pointer');
  return state;
}

function treeDigest(directory: string) {
  const hash = createHash('sha256');
  for (const relative of readdirSync(directory, { recursive: true, encoding: 'utf8' }).sort()) {
    const file = path.join(directory, relative);
    const stat = lstatSync(file);
    if (stat.isDirectory()) continue;
    if (!stat.isFile() || stat.nlink !== 1) throw Error(`Unexpected release entry: ${relative}`);
    hash.update(JSON.stringify([relative, stat.mode, stat.size]));
    hash.update(readFileSync(file));
  }
  return hash.digest('hex');
}

function validatePackage(root: string, name: string) {
  const lock = readJson(root, 'production-lock.json');
  if (
    !record(lock) ||
    lock.name !== name ||
    lock.lockfileVersion !== 3 ||
    !record(lock.packages) ||
    !Object.hasOwn(lock.packages, '') ||
    typeof lock.version !== 'string' ||
    !versionPattern.test(lock.version)
  )
    throw Error('Invalid release lock');
  for (const [key, row] of Object.entries(lock.packages)) {
    const id = key ? key.replace(/^node_modules\//, '') : name;
    const manifest = readJson(root, key ? key + '/package.json' : 'package.json');
    if (
      !record(row) ||
      !record(manifest) ||
      manifest.name !== id ||
      row.version !== manifest.version ||
      (!key && row.version !== lock.version) ||
      row.dev ||
      (key && !/^sha512-[A-Za-z0-9+/]{86}==$/.test(String(row.integrity)))
    )
      throw Error(`Incomplete runtime package: ${id}`);
    if (!lock.version.includes('-') && /-rc\./i.test(json([row, manifest.dependencies, manifest.version])))
      throw Error('Candidate in stable runtime');
    for (const [dep, version] of Object.entries(manifest.dependencies ?? {})) {
      const pin = lock.packages['node_modules/' + dep];
      if (!record(pin) || pin.version !== version) throw Error(`Unpinned package: ${dep}`);
    }
  }
  if (!lstatSync(physical(root, 'bin/' + name + '.js')).isFile()) throw Error('Missing CLI entry');
  return lock.version;
}

function publish(home: string, name: string, select: (root: string, prior?: Pointer) => Receipt) {
  const root = privateDir(home, `.agents/cli/${validName(name)}`);
  const lock = path.join(root, '.installing');
  mkdirSync(lock, { mode: 0o700 });
  try {
    const prior = current(home, name);
    const next = select(root, prior);
    if (prior?.version === next.version) {
      if (prior.sha256 !== next.sha256 || prior.tree !== next.tree) throw Error('Version contents changed');
      return prior;
    }
    const pointer: Pointer = { ...next };
    if (prior) pointer.previous = { version: prior.version, sha256: prior.sha256, tree: prior.tree };
    atomicWrite(path.join(root, 'current.json'), json(pointer));
    return pointer;
  } finally {
    rmdirSync(lock);
  }
}

export function install(home: string, name: string, source: string, sha256: string, bootstrap = false) {
  const version = validatePackage(source, name);
  if (!/^[0-9a-f]{64}$/.test(sha256)) throw Error('Missing archive digest');
  return publish(home, name, (root) => {
    const target = physical(root, version, true, true);
    const stage = mkdtempSync(path.join(root, '.stage-'));
    try {
      cpSync(source, stage, { recursive: true });
      const tree = treeDigest(stage);
      if (existsSync(target)) {
        if (treeDigest(target) !== tree) throw Error(`Different contents for installed version ${version}`);
      } else {
        renameSync(stage, target);
      }
      if (bootstrap) installShims(home, name);
      return { version, sha256, tree };
    } finally {
      rmSync(stage, { recursive: true, force: true });
    }
  });
}

export function rollback(home: string, name: string) {
  return publish(home, name, (root, prior) => {
    if (!prior?.previous) throw Error('No previous installation');
    const target = physical(root, prior.previous.version, true, true);
    if (treeDigest(target) !== prior.previous.tree) throw Error('Previous installation changed');
    return prior.previous;
  });
}

if (import.meta.main) {
  const root = path.resolve(import.meta.dirname, '../..');
  const state = install(homedir(), 'promptospace', root, process.argv[2], true);
  console.log(`Installed promptospace ${state.version}`);
}
