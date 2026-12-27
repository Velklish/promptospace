import { homedir } from 'node:os';
import path from 'node:path';
import { createLayoutAdapterRegistry } from 'promptopack';
import { commands, type Request } from '../cli/commands.js';
import { collect, type Catalog } from '../inventory/catalog.js';
import { validName } from '../store/files.js';
import { openWorkspace, resolveRoot } from '../workspace/state.js';
import type { Invocation, WorkspaceCliConfig, WorkspaceContext } from './contracts.js';
import { loadExtensions } from './extensions.js';

export function createWorkspaceCli(config: WorkspaceCliConfig = {}) {
  const cli = validName(config.name ?? 'promptospace');
  const home = path.resolve(config.home ?? homedir());
  const defaultRoot = path.resolve(config.defaultRoot ?? path.join(home, 'Promptospace'));
  const registry = createLayoutAdapterRegistry(config.adapters);
  const reservedCommands = Object.freeze(Object.keys(commands));

  async function run(argv: readonly string[], io: Invocation = {}): Promise<number> {
    const cwd = path.resolve(io.cwd ?? process.cwd());
    const out = io.out ?? console.log;
    const err = io.err ?? console.error;
    try {
      const args = [...argv];
      let root: string;
      if (args[0] === '--root') {
        args.shift();
        const value = args.shift();
        if (!value) throw Error('Expected a workspace directory');
        root = path.resolve(cwd, value);
      } else {
        root = config.state?.resolveRoot?.(cwd, defaultRoot) ?? resolveRoot(cwd, defaultRoot);
      }
      const raw = args.shift() ?? 'help';
      const name = raw === '--help' || raw === '-h' ? 'help' : raw === '--version' ? 'version' : raw;
      const extensions = await loadExtensions(config.extensions, reservedCommands);
      let opened: WorkspaceContext | undefined;
      let collected: Promise<Catalog> | undefined;
      const context = () => (opened ??= openWorkspace(root, home, cli, registry, extensions, config.state));
      const request: Request = {
        cli,
        home,
        root,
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
      if (Object.hasOwn(commands, name)) {
        const command = commands[name];
        if (!command.usage && args.length) throw Error(`Unexpected arguments for ${name}`);
        return await command.run(request);
      }
      const extension = extensions.find((item) => Object.hasOwn(item.commands, name));
      if (!extension) throw Error(`Unknown command: ${name}`);
      return await extension.commands[name]({ ...context(), out, args });
    } catch (error) {
      err(error instanceof Error ? error.message : String(error));
      return 1;
    }
  }
  return Object.freeze({ run, reservedCommands });
}
