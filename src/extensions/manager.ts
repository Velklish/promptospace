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
import {
  requireWorkspaceRoot,
  type WorkspaceCliConfig,
  type WorkspacePolicyHooks,
} from '../seams/contracts.js';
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

export interface InstalledExtension {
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
  installed: Record<string, InstalledExtension>;
}
export interface ExtensionStoreHost {
  home: string;
  cli: string;
  config: Pick<WorkspaceCliConfig, 'policy' | 'extensions' | 'state'>;
}
export interface ExtensionInstallOptions {
  spec: string;
  reserved: readonly string[];
  version?: string;
  integrity?: string;
  standalone?: boolean;
}
export interface ExtensionStoreSnapshot extends Registry {
  legacyIds: readonly string[];
}
const lockedHost = Symbol('lockedHost');
export interface ExtensionStoreLock {
  [lockedHost](): ExtensionStoreHost;
}
const base = ({ cli }: ExtensionStoreHost) => `.agents/cli/${validName(cli)}`;
const sri = /^sha512-[A-Za-z0-9+/]{86}==$/;
function readPrivate(host: ExtensionStoreHost, name: string) {
  const file = `${base(host)}/${name}`;
  physical(host.home, file, false, true);
  return readJson(host.home, file);
}
function registry(host: ExtensionStoreHost): Registry {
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

function verify(store: Registry, row: InstalledExtension, hostKey?: string) {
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

function legacy(host: ExtensionStoreHost, store: Registry, selected?: readonly string[]) {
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

export function readExtensionStore(host: ExtensionStoreHost): ExtensionStoreSnapshot {
  const store = registry(host);
  const older = legacy(host, store);
  const managed = Object.values(store.installed).map((row) =>
    verify(store, row, host.config.policy?.hostExtensionManifestKey),
  );
  checkBatch([...managed, ...older], []);
  return { ...store, legacyIds: older.map(({ id }) => id) };
}

export async function activeExtensions(
  host: ExtensionStoreHost,
  reserved: readonly string[],
  standalone: boolean,
  selected?: readonly string[],
) {
  if (selected) extensionIds(selected);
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

export function rememberWorkspace(host: ExtensionStoreHost, root: string) {
  const dir = privateDir(host.home, `${base(host)}/workspaces`);
  const key = createHash('sha256').update(root).digest('hex');
  atomicWrite(path.join(dir, key), json(root));
}

function affected(request: ExtensionStoreHost, id: string, currentRoot?: string | null) {
  const roots = new Set<string>();
  if (currentRoot) roots.add(currentRoot);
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

async function download(url: string, origin?: string) {
  const target = new URL(url);
  if (target.protocol !== 'https:') throw Error('Expected HTTPS');
  if (origin && target.origin !== origin) throw Error('Unexpected extension registry origin');
  const response = await fetch(url, {
    signal: AbortSignal.timeout(60000),
    redirect: origin ? 'error' : 'follow',
  });
  if (!response.ok || (response.url && new URL(response.url).protocol !== 'https:'))
    throw Error('Extension download failed');
  return Buffer.from(await response.arrayBuffer());
}

async function archive(
  { spec, version, integrity }: ExtensionInstallOptions,
  policy: WorkspacePolicyHooks = {},
) {
  if (version !== undefined && !versionPattern.test(version)) throw Error('Expected an exact version');
  let url = spec;
  let pkg: string | undefined;
  let origin: string | undefined;
  if (!spec.startsWith('https://')) {
    const scope = policy.extensionScope ?? '@promptospace';
    const prefix = `${scope}/${policy.extensionPackagePrefix ?? ''}`;
    pkg = spec.startsWith('@') ? spec : prefix + spec;
    if (!/^@[a-z0-9-]+$/.test(scope) || !pkg.startsWith(prefix) || pkg.length === prefix.length)
      throw Error('Expected host extension scope');
    packageId(pkg);
    const registryBase = (policy.extensionRegistryUrl ?? 'https://registry.npmjs.org').replace(/\/+$/, '');
    origin = new URL(registryBase).origin;
    const packument = JSON.parse(
      (await download(`${registryBase}/${encodeURIComponent(pkg)}`, origin)).toString(),
    );
    if (version === undefined) {
      const latest = packument['dist-tags']?.latest;
      if (typeof latest !== 'string' || !versionPattern.test(latest) || latest.includes('-'))
        throw Error('Expected a stable latest version');
      version = latest;
    }
    const metadata = packument.versions?.[version];
    if (
      packument.name !== pkg ||
      metadata?.name !== pkg ||
      metadata.version !== version ||
      typeof metadata.dist?.tarball !== 'string' ||
      typeof metadata.dist.integrity !== 'string' ||
      !sri.test(metadata.dist.integrity) ||
      (integrity !== undefined && metadata.dist.integrity !== integrity)
    )
      throw Error('Invalid registry identity or integrity');
    integrity = metadata.dist.integrity;
    url = metadata.dist.tarball;
  }
  if (!integrity || !sri.test(integrity)) throw Error('Expected --integrity sha512-...');
  const bytes = await download(url, origin);
  if ('sha512-' + createHash('sha512').update(bytes).digest('base64') !== integrity)
    throw Error('Extension integrity mismatch');
  return { pkg, version, bytes, integrity };
}

export async function withExtensionStoreLock<T>(
  { home, cli, config }: ExtensionStoreHost,
  work: (lock: ExtensionStoreLock) => T | Promise<T>,
): Promise<T> {
  const host = { home: realpathSync(home), cli, config };
  const parent = privateDir(host.home, base(host));
  // The OS releases this lock after an interrupted download, so staging cleanup can run again.
  const db = new DatabaseSync(physical(parent, '.extensions-lock', false, true));
  try {
    db.exec('BEGIN EXCLUSIVE');
    const dir = privateDir(host.home, `${base(host)}/extension-store`);
    for (const name of readdirSync(dir))
      if (name.startsWith('.staging-')) rmSync(path.join(dir, name), { recursive: true, force: true });
    return await work({
      [lockedHost]() {
        if (!db.isOpen) throw Error('Extension store lock has expired');
        return host;
      },
    });
  } finally {
    db.close();
  }
}

function save(store: Registry) {
  atomicWrite(path.join(path.dirname(store.confirmedRoot), 'extension-store.json'), json(store));
}

export async function stageExtensionInstall(
  lock: ExtensionStoreLock,
  options: ExtensionInstallOptions,
): Promise<InstalledExtension> {
  const policy = lock[lockedHost]().config.policy;
  const source = await archive(options, policy);
  const host = lock[lockedHost]();
  const store = registry(host);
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
      enabledStandalone: !!options.standalone || !!prior?.enabledStandalone,
      installedAt: new Date().toISOString(),
    };
    checkBatch([...others, ...legacy(host, store), entry], options.reserved);
    const target = physical(store.confirmedRoot, `${id}@${activeVersion}`, true, true);
    if (existsSync(target)) {
      verify(store, store.installed[id], policy?.hostExtensionManifestKey);
    } else renameSync(dir, target);
    save(store);
    return store.installed[id];
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

export function removeExtensionFromStore(
  lock: ExtensionStoreLock,
  id: string,
  options: { force?: boolean; root?: string | null } = {},
) {
  const host = lock[lockedHost]();
  const store = registry(host);
  if (!Object.hasOwn(store.installed, validName(id))) throw Error(`extension-not-installed: ${id}`);
  const paths = options.force ? [] : affected(host, id, options.root);
  if (paths.length) throw Error(`Extension enabled in: ${paths.join(', ')}`);
  delete store.installed[id];
  save(store);
  for (const name of readdirSync(store.confirmedRoot))
    if (name.startsWith(id + '@'))
      rmSync(path.join(store.confirmedRoot, name), { recursive: true, force: true });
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
    const store = readExtensionStore(request);
    const rows = [...Object.values(store.installed), ...store.legacyIds.map((id) => ({ id, legacy: true }))];
    request.out(values.json ? json(rows).trimEnd() : rows.map((row) => row.id).join('\n'));
    return 0;
  }
  return withExtensionStoreLock(request, async (lock) => {
    if (action === 'add') {
      const { id } = await stageExtensionInstall(lock, {
        spec: positionals[0],
        reserved: request.reserved,
        ...values,
      });
      request.out(id);
      return 0;
    }
    const id = validName(positionals[0]);
    if (action === 'remove') {
      removeExtensionFromStore(lock, id, { force: values.force, root: request.root });
    } else {
      const store = registry(request);
      const row = Object.hasOwn(store.installed, id) ? store.installed[id] : undefined;
      if (values.standalone) {
        if (!row) throw Error(`extension-not-installed: ${id}`);
        row.enabledStandalone = action === 'enable';
        save(store);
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
    request.out(id);
    return 0;
  });
}
