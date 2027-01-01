import { createHash, randomUUID } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
} from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import type { Request } from '../cli/commands.js';
import { requireWorkspaceRoot, type WorkspaceCliConfig } from '../seams/contracts.js';
import {
  checkBatch,
  declareExtension,
  legacyRoot,
  loadExtensions,
  packageId,
  type Declaration,
} from '../seams/extensions.js';
import { extract, versionPattern } from '../store/archive.mjs';
import { atomicWrite, json, physical, privateDir, readJson, record, validName } from '../store/files.js';
import { editWorkspace, extensionIds, marker, readWorkspace, workspaceExtensions } from '../workspace/state.js';

interface Installed {
  id: string;
  package: string;
  activeVersion: string;
  integrity: string;
  treeSha256: string;
  enabledStandalone: boolean;
  installedAt: string;
}
interface Registry {
  schemaVersion: 2;
  confirmedRoot: string;
  installed: Record<string, Installed>;
}
type Host = { home: string; cli: string; config: WorkspaceCliConfig };
const base = ({ cli }: Host) => `.agents/cli/${validName(cli)}`;
const sri = /^sha512-[A-Za-z0-9+/]{86}==$/;
function readPrivate(host: Host, name: string) {
  const file = `${base(host)}/${name}`;
  physical(host.home, file, false, true);
  return readJson(host.home, file);
}
function registry(host: Host): Registry {
  const confirmedRoot = physical(host.home, `${base(host)}/extension-store`, true, true);
  const data = readPrivate(host, 'extension-store.json');
  if (data === undefined) return { schemaVersion: 2, confirmedRoot, installed: Object.create(null) };
  if (
    !record(data) ||
    data.schemaVersion !== 2 ||
    data.confirmedRoot !== confirmedRoot ||
    !record(data.installed)
  )
    throw Error('Unconfirmed extension store');
  for (const [id, row] of Object.entries(data.installed)) {
    if (
      !record(row) ||
      row.id !== validName(id) ||
      typeof row.package !== 'string' ||
      typeof row.activeVersion !== 'string' ||
      !versionPattern.test(row.activeVersion) ||
      typeof row.integrity !== 'string' ||
      !sri.test(row.integrity) ||
      typeof row.treeSha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(row.treeSha256) ||
      typeof row.enabledStandalone !== 'boolean' ||
      typeof row.installedAt !== 'string'
    )
      throw Error(`Invalid extension record: ${id}`);
  }
  return data as unknown as Registry;
}

function treeSha256(root: string) {
  const hash = createHash('sha256');
  function visit(dir: string) {
    for (const name of readdirSync(dir).sort()) {
      const file = path.join(dir, name);
      const info = lstatSync(file);
      if (
        (!info.isDirectory() && (!info.isFile() || info.nlink !== 1)) ||
        (process.getuid && (info.uid !== process.getuid() || info.mode & 0o022))
      )
        throw Error(`Unsafe extension path: ${file}`);
      hash.update(
        JSON.stringify([
          path.relative(root, file).split(path.sep).join('/'),
          info.mode,
          info.isFile() ? info.size : null,
        ]),
      );
      if (info.isDirectory()) visit(file);
      else hash.update(readFileSync(file));
    }
  }
  visit(root);
  return hash.digest('hex');
}

function verify(store: Registry, row: Installed, hostKey?: string) {
  if (!existsSync(store.confirmedRoot)) throw Error(`Missing extension store; reinstall ${row.id}`);
  const dir = physical(store.confirmedRoot, `${row.id}@${row.activeVersion}`, true, true);
  if (
    !existsSync(dir) ||
    (process.getuid && (lstatSync(dir).mode & 0o777) !== 0o700) ||
    treeSha256(dir) !== row.treeSha256
  )
    throw Error(`Extension tree changed; reinstall ${row.id}`);
  const entry = declareExtension(dir, hostKey);
  if (entry.id !== row.id || entry.pkg !== row.package || entry.version !== row.activeVersion)
    throw Error(`Extension identity changed; reinstall ${row.id}`);
  return entry;
}

function legacy(host: Host, store: Registry, selected?: readonly string[]) {
  const entries: Declaration[] = [];
  if (selected?.every((id) => Object.hasOwn(store.installed, id))) return entries;
  const saved = readPrivate(host, 'extensions.json');
  const root = path.join(realpathSync(host.home), base(host), 'extensions');
  if (saved !== undefined && (!record(saved) || saved.confirmedRoot !== root || !Array.isArray(saved.packages)))
    throw Error('Unconfirmed extension root');
  const installs = [host.config.extensions];
  if (record(saved))
    installs.push({ installRoot: root, confirmedRoot: root, packages: extensionIds(saved.packages) });
  for (const install of installs) {
    if (!install) continue;
    for (const pkg of install.packages) {
      const id = packageId(pkg);
      if (Object.hasOwn(store.installed, id) || (selected && !selected.includes(id))) continue;
      const dir = physical(legacyRoot(install), pkg, true, true);
      const entry = declareExtension(
        dir,
        install === host.config.extensions ? undefined : host.config.policy?.hostExtensionManifestKey,
        true,
      );
      if (entry.id !== id || (entry.kind !== 'host' && entry.pkg !== pkg))
        throw Error(`Invalid extension manifest: ${pkg}`);
      entries.push(entry);
    }
  }
  return entries;
}

export async function activeExtensions(
  host: Host,
  reserved: readonly string[],
  standalone: boolean,
  selected?: readonly string[],
) {
  const store = registry(host);
  const entries = standalone ? [] : legacy(host, store, selected);
  for (const row of Object.values(store.installed)) {
    if (selected?.includes(row.id) || (standalone && row.enabledStandalone))
      entries.push(verify(store, row, host.config.policy?.hostExtensionManifestKey));
  }
  const missing = (selected ?? [])
    .filter((id) => !entries.some((entry) => entry.id === id))
    .map((id) => `extension-not-installed: ${id}`);
  return { extensions: await loadExtensions(entries, reserved), missing };
}

export function rememberWorkspace(host: Host, root: string) {
  const dir = privateDir(host.home, `${base(host)}/workspaces`);
  const key = createHash('sha256').update(root).digest('hex');
  atomicWrite(path.join(dir, key), json(root));
}

function affected(request: Request, id: string) {
  const roots = new Set<string>();
  if (request.root) roots.add(request.root);
  const dir = physical(request.home, `${base(request)}/workspaces`, true, true);
  for (const key of existsSync(dir) ? readdirSync(dir) : []) {
    const root = readPrivate(request, `workspaces/${key}`);
    if (typeof root === 'string' && path.isAbsolute(root)) roots.add(root);
  }
  return [...roots].filter((root) => {
    if (!existsSync(root) || (!request.config.state && !existsSync(path.join(root, marker)))) return false;
    const doc = readWorkspace(root, request.cli, request.config);
    return workspaceExtensions(doc, request.config.policy)?.includes(id);
  });
}

async function download(url: string) {
  if (new URL(url).protocol !== 'https:') throw Error('Expected HTTPS');
  const response = await fetch(url, { signal: AbortSignal.timeout(60000) });
  if (!response.ok || (response.url && new URL(response.url).protocol !== 'https:'))
    throw Error('Extension download failed');
  return Buffer.from(await response.arrayBuffer());
}

async function archive(spec: string, scope: string, version?: string, integrity?: string) {
  let url = spec;
  let pkg: string | undefined;
  if (!spec.startsWith('https://')) {
    pkg = spec.startsWith('@') ? spec : `${scope}/${spec}`;
    if (!/^@[a-z0-9-]+$/.test(scope) || !pkg.startsWith(scope + '/'))
      throw Error('Expected host extension scope');
    packageId(pkg);
    const metadata = JSON.parse(
      (
        await download(`https://registry.npmjs.org/${encodeURIComponent(pkg)}/${version ?? 'latest'}`)
      ).toString(),
    );
    if (
      metadata.name !== pkg ||
      !versionPattern.test(metadata.version) ||
      (version && metadata.version !== version) ||
      !sri.test(metadata.dist?.integrity) ||
      (integrity && metadata.dist.integrity !== integrity)
    )
      throw Error('Invalid registry identity or integrity');
    version = metadata.version;
    integrity = metadata.dist.integrity;
    url = metadata.dist.tarball;
  }
  if (!integrity || !sri.test(integrity)) throw Error('Expected --integrity sha512-...');
  const bytes = await download(url);
  if ('sha512-' + createHash('sha512').update(bytes).digest('base64') !== integrity)
    throw Error('Extension integrity mismatch');
  return { pkg, version, bytes, integrity };
}

async function add(
  request: Request,
  store: Registry,
  spec: string,
  standalone: boolean,
  version?: string,
  integrity?: string,
) {
  const policy = request.config.policy;
  if (version !== undefined && !versionPattern.test(version)) throw Error('Expected an exact version');
  const source = await archive(spec, policy?.extensionScope ?? '@promptospace', version, integrity);
  const stage = path.join(store.confirmedRoot, '.staging-' + randomUUID());
  mkdirSync(stage, { mode: 0o700 });
  try {
    const dir = extract(stage, source.bytes);
    chmodSync(dir, 0o700);
    const tree = treeSha256(dir);
    const entry = declareExtension(dir, policy?.hostExtensionManifestKey);
    const { id, pkg, version: activeVersion } = entry;
    if (
      typeof pkg !== 'string' ||
      typeof activeVersion !== 'string' ||
      !versionPattern.test(activeVersion) ||
      (source.pkg && source.pkg !== pkg) ||
      (source.version && source.version !== activeVersion)
    )
      throw Error('Extension identity mismatch');
    packageId(pkg);
    const prior = Object.hasOwn(store.installed, id) ? store.installed[id] : undefined;
    if (prior && prior.package !== pkg) throw Error(`Duplicate extension id: ${id}`);
    const others = Object.values(store.installed)
      .filter((row) => row.id !== id)
      .map((row) => verify(store, row, policy?.hostExtensionManifestKey));
    store.installed[id] = {
      id,
      package: pkg,
      activeVersion,
      integrity: source.integrity,
      treeSha256: tree,
      enabledStandalone: standalone || !!prior?.enabledStandalone,
      installedAt: new Date().toISOString(),
    };
    checkBatch([...others, ...legacy(request, store), entry], request.reserved);
    const target = physical(store.confirmedRoot, `${id}@${activeVersion}`, true, true);
    if (existsSync(target)) {
      if (treeSha256(target) !== tree) throw Error('Version contents changed; remove before reinstalling');
    } else renameSync(dir, target);
    return id;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

export async function manageExtensions(request: Request) {
  const [action, ...args] = request.args;
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      json: { type: 'boolean' },
      standalone: { type: 'boolean' },
      force: { type: 'boolean' },
      version: { type: 'string' },
      integrity: { type: 'string' },
    },
  });
  const allowed: Record<string, string[]> = {
    list: ['json'],
    add: ['version', 'integrity', 'standalone'],
    remove: ['force'],
    enable: ['standalone'],
    disable: ['standalone'],
  };
  if (
    !Object.hasOwn(allowed, action) ||
    positionals.length !== (action === 'list' ? 0 : 1) ||
    Object.keys(values).some((key) => !allowed[action].includes(key))
  )
    throw Error('Expected extension list, add, enable, disable or remove');
  if (action === 'list') {
    const store = registry(request);
    const rows = [
      ...Object.values(store.installed),
      ...legacy(request, store).map(({ id }) => ({ id, legacy: true })),
    ];
    request.out(values.json ? json(rows).trimEnd() : rows.map((row) => row.id).join('\n'));
    return 0;
  }
  const parent = privateDir(request.home, base(request));
  // The OS releases this lock after an interrupted download, so staging cleanup can run again.
  const lock = new DatabaseSync(physical(parent, '.extensions-lock', false, true));
  try {
    lock.exec('BEGIN EXCLUSIVE');
    const store = registry(request);
    const dir = privateDir(request.home, `${base(request)}/extension-store`);
    for (const name of readdirSync(dir))
      if (name.startsWith('.staging-')) rmSync(path.join(dir, name), { recursive: true, force: true });
    const id =
      action === 'add'
        ? await add(request, store, positionals[0], !!values.standalone, values.version, values.integrity)
        : validName(positionals[0]);
    const row = Object.hasOwn(store.installed, id) ? store.installed[id] : undefined;
    if (action === 'remove') {
      if (!row) throw Error(`extension-not-installed: ${id}`);
      const paths = values.force ? [] : affected(request, id);
      if (paths.length) throw Error(`Extension enabled in: ${paths.join(', ')}`);
      delete store.installed[id];
    } else if (action !== 'add') {
      if (values.standalone) {
        if (!row) throw Error(`extension-not-installed: ${id}`);
        row.enabledStandalone = action === 'enable';
      } else {
        const root = requireWorkspaceRoot(request);
        const defaults = legacy(request, store).map((entry) => entry.id);
        if (action === 'enable' && !row && !defaults.includes(id))
          throw Error(`extension-not-installed: ${id}`);
        rememberWorkspace(request, root);
        editWorkspace(root, request.cli, request.config, (doc) => {
          const ids = new Set(workspaceExtensions(doc, request.config.policy) ?? defaults);
          if (action === 'enable') ids.add(id);
          else ids.delete(id);
          doc.extensions = [...ids];
        });
      }
    }
    if (action === 'remove' || action === 'add' || values.standalone)
      atomicWrite(path.join(parent, 'extension-store.json'), json(store));
    if (action === 'remove')
      for (const name of readdirSync(dir))
        if (name.startsWith(id + '@')) rmSync(path.join(dir, name), { recursive: true, force: true });
    request.out(id);
    return 0;
  } finally {
    lock.close();
  }
}
