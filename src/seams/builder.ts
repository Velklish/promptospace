import { homedir } from 'node:os';
import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { createLayoutAdapterRegistry } from 'promptopack';
import { commands, cliVersion, type Request } from '../cli/commands.js';
import { activeExtensions } from '../extensions/manager.js';
import { collect, type Catalog } from '../inventory/catalog.js';
import { validName } from '../store/files.js';
import {
  defaultInitRoot,
  discoverWorkspaceRoot,
  extensionIds,
  openWorkspace,
  readWorkspace,
  workspaceExtensions,
} from '../workspace/state.js';
import {
  requireWorkspaceRoot,
  type Invocation,
  type WorkspaceCliConfig,
  type WorkspaceContext,
  type WorkspaceDocument,
  type CliExtensionV2,
} from './contracts.js';

export function createWorkspaceCli(config: WorkspaceCliConfig = {}) {
  const cli = validName(config.name ?? 'promptospace');
  const home = path.resolve(config.home ?? homedir());
  const registry = createLayoutAdapterRegistry(config.adapters);
  const reservedCommands = Object.freeze(Object.keys(commands));

  function resolveRoot(cwd: string, explicit?: string) {
    if (explicit || !config.state) return discoverWorkspaceRoot(cwd, explicit);
    // A legacy host may own an existing workspace without a native marker.
    const fallback = path.resolve(config.defaultRoot ?? path.join(home, 'Promptospace'));
    if (!config.state.resolveRoot)
      return discoverWorkspaceRoot(cwd) ?? (existsSync(fallback) ? realpathSync(fallback) : null);
    const selected = config.state.resolveRoot(cwd, fallback);
    return selected === null ? null : realpathSync(selected);
  }

  async function run(argv: readonly string[], io: Invocation = {}): Promise<number> {
    const cwd = path.resolve(io.cwd ?? process.cwd());
    const out = io.out ?? console.log;
    const err = io.err ?? console.error;
    try {
      const args = [...argv];
      let explicit: string | undefined;
      const selected: string[] = [];
      while (args[0] === '--root' || args[0] === '--extension') {
        const flag = args.shift();
        const value = args.shift();
        if (!value) throw Error(`Missing value for ${flag}`);
        if (flag === '--root') explicit = path.resolve(cwd, value);
        else selected.push(validName(value));
      }
      const raw = args.shift() ?? 'help';
      const name = raw === '--help' || raw === '-h' ? 'help' : raw === '--version' ? 'version' : raw;
      const physicalRoot =
        name === 'init' ? (explicit ?? defaultInitRoot(home, config.defaultRoot)) : resolveRoot(cwd, explicit);
      if (physicalRoot && selected.length) throw Error('--extension is for standalone use');
      let doc: WorkspaceDocument | undefined;
      const document = () => (doc ??= readWorkspace(requireWorkspaceRoot({ root: physicalRoot }), cli, config));
      let extensions: CliExtensionV2[] = [];
      let missing: string[] = [];
      const builtin = Object.hasOwn(commands, name);
      if (
        !builtin ||
        ['help', 'sync', 'prepare', 'doctor', 'inventory', 'rules', 'promptobus'].includes(name) ||
        (name === 'modules' && args[0] === 'lint')
      ) {
        const ids = physicalRoot ? workspaceExtensions(document(), config.policy) : extensionIds(selected);
        ({ extensions, missing } = await activeExtensions(
          { home, cli, config },
          reservedCommands,
          !physicalRoot,
          ids,
        ));
        if (missing.length && (selected.length || name === 'sync' || name === 'prepare'))
          throw Error(missing.join('\n'));
      }
      let opened: WorkspaceContext | undefined;
      let collected: Promise<Catalog> | undefined;
      const context = () =>
        (opened ??= openWorkspace(
          requireWorkspaceRoot({ root: physicalRoot }),
          home,
          cli,
          registry,
          extensions,
          document(),
          config.policy,
        ));
      const extensionContext = () => ({
        root: physicalRoot,
        home,
        cli,
        cwd,
        cliVersion: cliVersion(),
        tools: physicalRoot ? context().tools : [],
        out,
        err,
        args,
      });
      const request: Request = {
        cli,
        home,
        root: physicalRoot,
        reserved: reservedCommands,
        missing,
        extensionContext,
        document,
        cwd,
        out,
        err,
        registry,
        extensions,
        args,
        config,
        context,
        catalog: () => (collected ??= collect(context(), config)),
      };
      if (builtin) {
        const command = commands[name];
        if (!command.usage && args.length) throw Error(`Unexpected arguments for ${name}`);
        return await command.run(request);
      }
      const extension = extensions.find((item) => Object.hasOwn(item.commands ?? {}, name));
      if (!extension?.commands) throw Error(`Unknown command: ${name}`);
      return await extension.commands[name].run(extensionContext());
    } catch (error) {
      err(error instanceof Error ? error.message : String(error));
      return 1;
    }
  }
  return Object.freeze({ run, reservedCommands });
}
