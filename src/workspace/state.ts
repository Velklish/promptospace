import { existsSync, mkdirSync, realpathSync } from 'node:fs';
import path from 'node:path';
import type { LayoutAdapterRegistry } from 'promptopack';
import { discoverRoot, WORKSPACE_DIRS } from '../navigation/layout.js';
import type { CliExtension, WorkspaceContext, WorkspaceStateProvider } from '../seams/contracts.js';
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

export function resolveRoot(cwd: string, defaultRoot: string) {
  return discoverRoot({ cwd }) ?? defaultRoot;
}

export function checkedTools(raw: unknown, registry: LayoutAdapterRegistry<string>): string[] {
  if (
    !Array.isArray(raw) ||
    !raw.length ||
    new Set(raw).size !== raw.length ||
    raw.some((item) => typeof item !== 'string' || !registry.get(item))
  )
    throw Error('Invalid workspace tools');
  return raw;
}

export function initialize(root: string, name: string, tools: readonly string[]) {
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
  atomicWrite(state, json({ version: 1, distribution: name, tools }));
  return realpathSync(root);
}

export function openWorkspace(
  directory: string,
  home: string,
  cli: string,
  registry: LayoutAdapterRegistry<string>,
  extensions: readonly CliExtension[],
  state?: WorkspaceStateProvider,
): WorkspaceContext {
  if (!existsSync(directory)) throw Error('Workspace not found. Run init.');
  const root = realpathSync(directory);
  const document = state ? state.read(root) : readJson(root, marker);
  if (!record(document) || (!state && (document.version !== 1 || document.distribution !== cli)))
    throw Error('Invalid workspace. Run init in a new directory.');
  const tools = checkedTools(document.tools, registry);
  for (const extension of extensions) {
    for (const [section, validate] of Object.entries(extension.validators ?? {})) {
      if (Object.hasOwn(document, section)) validate(document[section]);
    }
  }
  return { root, home, cli, tools };
}
