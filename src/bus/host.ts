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
import type { BusPolicy, WorkspaceContext } from '../seams/contracts.js';
import { shimPath } from '../store/shims.js';
import { participantContext } from './context.js';

export function createBusHost(
  context: WorkspaceContext,
  catalog: Catalog,
  navigation: NavigationOptions,
  entrypoint?: string,
  policy: BusPolicy = {},
): PromptobusHost {
  const { root, home, cli, tools } = context;
  const entry = entrypoint ?? path.resolve(import.meta.dirname, '../../bin/promptospace.js');
  const shim = shimPath(home, cli);
  const launcher = path.join(home, '.agents', 'bin', cli + '.cjs');
  const userState = path.join(home, '.promptobus');
  const workspaceState = path.join(root, '.promptobus');
  const commandName = cli + ' promptobus';
  const base = createStandaloneHost({
    id: cli,
    cwd: root,
    home: workspaceState,
    locale: 'en',
    commandName,
    version: PACKAGE_VERSION,
    binPath: entry,
    config: { tools, skills: 'skills.local', mcp: {} },
  });
  const nav = createNavigation(navigation);
  const commands = (args: string[]) => [commandName, ...args].join(' ');
  const host: PromptobusHost = {
    ...base,
    workspaceRoot: () => root,
    findRoot: () => root,
    routingPaths: () => ({
      cacheFile: path.join(userState, 'model-routing/cache.json'),
      overlays: [
        { id: 'user', path: path.join(userState, 'model-routing.json') },
        { id: 'workspace', path: path.join(workspaceState, 'model-routing.json'), writable: true },
      ],
    }),
    harnessStateHome: (harness) => (/^[a-z0-9-]+$/.test(harness) ? path.join(userState, harness) : null),
    skillsDir: () => path.join(root, 'skills.local'),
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
    memorySection: policy.memorySection ?? base.memorySection,
    selectParticipantContext(input) {
      if (input.role === 'reviewer' && policy.requireCompleteReviewerWriteTools)
        host.participantDenyTools!('reviewer', input.repoDir);
      return participantContext(catalog, input, policy);
    },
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
    participantDenyTools(role) {
      const entries = catalog.servers.filter((item) => !item.personal);
      const complete = entries.every(({ name }) => Object.hasOwn(catalog.writeTools, name));
      if (role === 'reviewer' && policy.requireCompleteReviewerWriteTools && !complete)
        throw Error('Incomplete reviewer write tools');
      return {
        tools: entries.flatMap(({ name }) =>
          (catalog.writeTools[name]?.write ?? []).map((tool) => ({ server: name, tool })),
        ),
        complete,
      };
    },
  };
  return host;
}

export async function runBus(host: PromptobusHost, args: string[], cwd: string, out: (text: string) => void) {
  // The upstream parser accepts its display name as an optional first argument.
  const command = args[0] === host.commandName ? args[1] : args[0];
  if (command === 'install' || command === 'uninstall') {
    throw Error('Use workspace sync to manage bus hooks');
  }
  return runPromptobus(args, {
    host,
    cwd,
    createHost: () => host,
    output: out === console.log ? process.stdout : { write: (chunk) => out(chunk.replace(/\n$/, '')) },
  });
}
