import path from 'node:path';
import { runPromptobus } from 'promptobus/cli';
import { createStandaloneHost, HostResolveError, type PromptobusHost } from 'promptobus/host';
import { PACKAGE_VERSION } from 'promptobus/integration';
import { rulesFor, type Catalog } from '../inventory/catalog.js';
import { fillVariables } from '../inventory/mcp.js';
import { NavigationError } from '../navigation/checkout-root.js';
import { freshenRepo } from '../navigation/fresh.js';
import { cloneOf, repoAbsPath } from '../navigation/layout.js';
import { createNavigation, type NavigationOptions } from '../navigation/navigation.js';
import type { WorkspaceContext } from '../seams/contracts.js';
import { shimPath } from '../store/shims.js';
import { participantContext } from './context.js';

export function createBusHost(
  context: WorkspaceContext,
  catalog: Catalog,
  navigation: NavigationOptions,
  entrypoint?: string,
): PromptobusHost {
  const { root, home, cli, tools } = context;
  const entry = entrypoint ?? path.resolve(import.meta.dirname, '../../bin/promptospace.js');
  const shim = shimPath(home, cli);
  const launcher = path.join(home, '.agents', 'bin', cli + '.cjs');
  const commandName = cli + ' promptobus';
  const base = createStandaloneHost({
    id: cli,
    cwd: root,
    home: path.join(root, '.promptobus'),
    locale: 'en',
    commandName,
    version: PACKAGE_VERSION,
    binPath: entry,
    config: { tools, skills: 'skills.local', mcp: {} },
  });
  const nav = createNavigation(navigation);
  const commands = (args: string[]) => [commandName, ...args].join(' ');
  return {
    ...base,
    workspaceRoot: () => root,
    findRoot: () => root,
    toolsManifestRel: () => '.agents/workspace.json',
    layoutBinPath: () => shim,
    busArgv: (args) => [entry, 'promptobus', ...args],
    guardArgv: (args) => [launcher, 'promptobus', ...args],
    busCommand: commands,
    formatNpx: commands,
    syncHint: () => cli + ' sync',
    cloneHint: (name) => cli + ' clone ' + name,
    collectRules: (dir) => rulesFor(catalog, dir),
    reviewSkillDir: (name) =>
      catalog.skills.find((item) => item.name === name)?.dirAbs ?? base.reviewSkillDir(name),
    cloneOf: (dir) => cloneOf(root, dir),
    repoAbsPath: (name) => repoAbsPath(root, name),
    selectParticipantContext: (input) => participantContext(catalog, input),
    async resolveRepo(query) {
      try {
        const match = await nav.resolve(query);
        return { nsPath: match.nsPath, abs: match.abs, via: match.source, group: match.group };
      } catch (error) {
        if (error instanceof NavigationError) throw new HostResolveError(error.message, error.candidates);
        throw error;
      }
    },
    freshenRepo(dir) {
      const state = freshenRepo(dir);
      return { ...state, warnings: state.warnings.map((issue) => JSON.stringify(issue)) };
    },
    participantServers(_dir, audience) {
      const selected = catalog.servers.filter(
        (item) =>
          !item.readers &&
          !item.overrides &&
          !catalog.policy.approve &&
          (!item.personal || audience?.audience === 'worker'),
      );
      return {
        servers: Object.fromEntries(
          selected.map(({ name, definition }) => [name, fillVariables(definition, catalog.env)]),
        ),
        external: catalog.servers.filter((item) => !selected.includes(item)).map((item) => item.name),
        isolateProject: true,
      };
    },
    participantDenyTools() {
      const entries = catalog.servers.filter((item) => !item.personal);
      return {
        tools: entries.flatMap(({ name }) =>
          (catalog.writeTools[name]?.write ?? []).map((tool) => ({ server: name, tool })),
        ),
        complete: entries.every(({ name }) => Object.hasOwn(catalog.writeTools, name)),
      };
    },
  };
}

export async function runBus(host: PromptobusHost, args: string[], cwd: string, out: (text: string) => void) {
  if (args[0] === 'install' || args[0] === 'uninstall') throw Error('Use workspace sync to manage bus hooks');
  return runPromptobus(args, {
    host,
    cwd,
    createHost: () => host,
    output: { write: (chunk) => out(chunk.trimEnd()) },
  });
}
