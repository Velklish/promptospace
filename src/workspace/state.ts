import { existsSync, mkdirSync, realpathSync, rmdirSync } from 'node:fs';
import path from 'node:path';
import type { LayoutAdapterRegistry } from 'promptopack';
import { discoverRoot, WORKSPACE_DIRS } from '../navigation/layout.js';
import type {
  CliExtensionV2,
  WorkspaceCliConfig,
  WorkspaceContext,
  WorkspaceDocument,
  WorkspacePolicyHooks,
} from '../seams/contracts.js';
import { atomicWrite, json, physical, readJson, readText, record } from '../store/files.js';

export const marker = '.agents/workspace.json';
const privatePaths = [
  '.env',
  '.agents/',
  '.promptobus/',
  'repos/',
  'external/',
  'sandbox/',
  '.codex/',
  '.claude/',
  '.cursor/',
  '.opencode/',
  '.mcp.json',
  'opencode.json',
  '.grok/',
  '.gemini/',
];

export function discoverWorkspaceRoot(cwd: string, explicitRoot?: string): string | null {
  return discoverRoot({ cwd, root: explicitRoot === undefined ? undefined : path.resolve(cwd, explicitRoot) });
}

export function defaultInitRoot(home: string, configured?: string) {
  return path.resolve(configured ?? path.join(home, 'Promptospace'));
}

export function checkedTools(
  raw: unknown,
  registry: LayoutAdapterRegistry<string>,
  allowEmpty = false,
): string[] {
  if (
    !Array.isArray(raw) ||
    (!raw.length && !allowEmpty) ||
    new Set(raw).size !== raw.length ||
    raw.some((item) => typeof item !== 'string' || !registry.get(item))
  )
    throw Error('Invalid workspace tools');
  return raw;
}

export function extensionIds(value: unknown): string[] {
  if (
    !Array.isArray(value) ||
    new Set(value).size !== value.length ||
    value.some((id) => typeof id !== 'string' || !/^[a-z][a-z0-9-]*$/.test(id))
  )
    throw Error('Invalid or duplicate extension id');
  return value;
}

export function workspaceExtensions(document: WorkspaceDocument, policy?: WorkspacePolicyHooks) {
  const key = policy?.hostWorkspaceExtensionsKey ?? policy?.hostExtensionManifestKey;
  if (Object.hasOwn(document, 'extensions')) return extensionIds(document.extensions);
  if (key && Object.hasOwn(document, key)) return extensionIds(Reflect.get(document, key));
}

export function initialize(
  root: string,
  name: string,
  tools: readonly string[],
  config: WorkspaceCliConfig = {},
) {
  const keys = [
    'modules',
    'overrides',
    'recommendations',
    'extensions',
    'nodeVersion',
    ...(config.policy?.passthroughWorkspaceKeys ?? []),
  ];
  const extras = Object.fromEntries(
    Object.entries(config.workspace ?? {}).filter(([key]) => keys.includes(key)),
  );
  const document = { ...extras, version: 1, schemaVersion: 3, distribution: name, tools };
  workspaceExtensions(document, config.policy);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const state = physical(root, marker);
  if (existsSync(state)) throw Error('Workspace already initialized');
  for (const dir of ['.agents', 'skills.local', 'subagents.local', 'memories', ...WORKSPACE_DIRS]) {
    mkdirSync(physical(root, dir, true), { recursive: true, mode: 0o700 });
  }
  const ignore = readText(root, '.gitignore') ?? '';
  const additions = privatePaths.filter((item) => !ignore.split(/\r?\n/).includes(item));
  if (additions.length)
    atomicWrite(
      path.join(root, '.gitignore'),
      ignore + (ignore && !ignore.endsWith('\n') ? '\n' : '') + additions.join('\n') + '\n',
    );
  if (config.state?.write) config.state.write(realpathSync(root), document);
  else atomicWrite(state, json(document));
  return realpathSync(root);
}

export function readWorkspace(root: string, cli: string, config: WorkspaceCliConfig): WorkspaceDocument {
  const document = config.state ? config.state.read(root) : readJson(root, marker);
  if (
    !record(document) ||
    (document.schemaVersion !== undefined && document.schemaVersion !== 3) ||
    (document.version !== undefined && document.version !== 1) ||
    (!config.state && (document.version !== 1 || document.distribution !== cli))
  )
    throw Error('Invalid workspace. Run init in a new directory.');
  if (Object.hasOwn(document, 'extensions')) extensionIds(document.extensions);
  return document as unknown as WorkspaceDocument;
}

export function editWorkspace(
  root: string,
  cli: string,
  config: WorkspaceCliConfig,
  edit: (doc: WorkspaceDocument) => void,
) {
  if (config.state) {
    if (!config.state.write) throw Error('Host workspace is read-only');
    const doc = structuredClone(readWorkspace(root, cli, config));
    edit(doc);
    config.state.write(root, doc);
    return;
  }
  const lock = physical(root, '.agents/selection.lock', true);
  mkdirSync(lock, { mode: 0o700 });
  try {
    const doc = readWorkspace(root, cli, config);
    edit(doc);
    atomicWrite(physical(root, marker), json(doc));
  } finally {
    rmdirSync(lock);
  }
}

export function openWorkspace(
  root: string,
  home: string,
  cli: string,
  registry: LayoutAdapterRegistry<string>,
  extensions: readonly CliExtensionV2[],
  document: WorkspaceDocument,
  policy?: WorkspacePolicyHooks,
): WorkspaceContext {
  const tools = checkedTools(
    document.tools,
    registry,
    document.schemaVersion === 3 || policy?.allowEmptyTools === true,
  );
  for (const extension of extensions) {
    for (const [key, validate] of Object.entries(extension.workspaceValidators ?? {})) {
      if (!Object.hasOwn(document, key)) continue;
      const issues = validate(Reflect.get(document, key), { root, cli });
      if (issues?.length)
        throw Error(issues.map((issue) => `${issue.path ?? key}: ${issue.message}`).join('\n'));
    }
  }
  return { root, home, cli, tools };
}
