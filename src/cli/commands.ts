import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { grantCodexTrust, grantGrokTrust, loadManifest, type LayoutAdapterRegistry } from 'promptopack';
import { createBusHost, runBus } from '../bus/host.js';
import { inventory, rulesFor, type Catalog } from '../inventory/catalog.js';
import { runRepositoryCommand } from '../navigation/commands.js';
import { createNavigation, type NavigationOptions } from '../navigation/navigation.js';
import type { CliExtension, WorkspaceCliConfig, WorkspaceContext } from '../seams/contracts.js';
import { json, readJson } from '../store/files.js';
import { current, rollback } from '../store/install.js';
import { githubReleases, update } from '../store/update.js';
import { deliveryIssues } from '../workspace/diagnostics.js';
import { synchronize } from '../workspace/delivery.js';
import { checkedTools, initialize } from '../workspace/state.js';

export interface Request {
  cli: string;
  home: string;
  root: string;
  cwd: string;
  args: string[];
  config: WorkspaceCliConfig;
  registry: LayoutAdapterRegistry<string>;
  extensions: readonly CliExtension[];
  context(): WorkspaceContext;
  catalog(): Promise<Catalog>;
  out(line: string): void;
  err(line: string): void;
}

type Command = { usage: string; run(request: Request): Promise<number> | number };
const installation = path.resolve(import.meta.dirname, '../..');

function position(args: string[]) {
  if (args.length > 1 || args[0]?.startsWith('-')) throw Error('Expected at most one path');
  return args[0];
}

function navigation(request: Request): NavigationOptions {
  return {
    root: request.context().root,
    cwd: request.cwd,
    routeHost: request.config.policy?.navigationHosts ?? (() => ({ zone: 'external' })),
  };
}

function repository(command: 'path' | 'clone' | 'fresh' | 'zone', usage: string): Command {
  return {
    usage,
    run(request) {
      const { values, positionals } = parseArgs({
        args: request.args,
        allowPositionals: true,
        options: command === 'path' ? { 'no-fresh': { type: 'boolean' }, clone: { type: 'boolean' } } : {},
      });
      return runRepositoryCommand(
        navigation(request),
        command,
        {
          target: position(positionals),
          clone: !!values.clone,
          fresh: !values['no-fresh'],
        },
        request,
      );
    },
  };
}

function destination(request: Request) {
  const root = request.context().root;
  const target = position(request.args);
  if (!target && !existsSync(path.join(request.cwd, '.git')) && !request.cwd.startsWith(root + path.sep))
    return root;
  const directory = path.resolve(request.cwd, target ?? '.');
  if (existsSync(directory) && realpathSync(directory) === root) return root;
  return createNavigation(navigation(request)).locateCheckout(directory).abs;
}

function report(request: Request, result: unknown) {
  request.out(json(result).trimEnd());
  return 0;
}

async function sync(request: Request, target: string) {
  const { config, registry } = request;
  const context = request.context();
  const result = config.sync
    ? await config.sync(context, target)
    : await synchronize(context, config, registry, await request.catalog(), target);
  return report(request, result);
}

async function diagnose(request: Request, smoke: boolean) {
  const context = request.context();
  function finish(issues: readonly string[], checks: number, warnings: readonly string[]) {
    report(request, { root: context.root, checks, issues, warnings });
    return issues.length ? 1 : 0;
  }
  if (request.config.diagnose) return finish(await request.config.diagnose(context, smoke), 1, []);
  const catalog = await request.catalog();
  const policy = request.config.policy;
  const checks = smoke
    ? (policy?.smokeChecks ?? [])
    : [...(policy?.doctorChecks ?? []), ...request.extensions.flatMap((e) => e.doctorChecks ?? [])];
  const issues = (await Promise.all(checks.map((check) => check(context)))).flat();
  issues.push(...deliveryIssues(context, catalog));
  return finish(issues, checks.length, catalog.warnings);
}

export const commands: Readonly<Record<string, Command>> = {
  help: {
    usage: '',
    run(request) {
      const core = Object.entries(commands).map(([name, command]) => [name, command.usage].join(' ').trim());
      const extra = request.extensions.flatMap((extension) => Object.keys(extension.commands));
      request.out([`Usage: ${request.cli} [--root DIRECTORY] COMMAND`, ...core, ...extra].join('\n  '));
      return 0;
    },
  },
  version: {
    usage: '',
    run(request) {
      const manifest = readJson(installation, 'package.json');
      if (!manifest || typeof manifest !== 'object' || !('version' in manifest))
        throw Error('Invalid installation');
      request.out(String(manifest.version));
      return 0;
    },
  },
  installation: {
    usage: '',
    run(request) {
      request.out(installation);
      return 0;
    },
  },
  init: {
    usage: '[DIRECTORY] [--tools codex,claude]',
    run(request) {
      const { values, positionals } = parseArgs({
        args: request.args,
        allowPositionals: true,
        options: { tools: { type: 'string' } },
      });
      const target = position(positionals);
      const tools = checkedTools(
        values.tools?.split(',') ?? request.config.tools ?? ['codex'],
        request.registry,
      );
      request.out(initialize(target ? path.resolve(request.cwd, target) : request.root, request.cli, tools));
      return 0;
    },
  },
  sync: { usage: '', run: (request) => sync(request, request.context().root) },
  prepare: { usage: '[CHECKOUT]', run: (request) => sync(request, destination(request)) },
  rules: {
    usage: '[CHECKOUT]',
    async run(request) {
      request.out(rulesFor(await request.catalog(), destination(request)).join('\n'));
      return 0;
    },
  },
  trust: {
    usage: '[CHECKOUT]',
    run(request) {
      const dir = destination(request);
      const env: NodeJS.ProcessEnv = { ...process.env, HOME: request.home, USERPROFILE: request.home };
      if (request.config.home) {
        delete env.CODEX_HOME;
        delete env.GROK_HOME;
      }
      const tools = request.context().tools;
      return report(request, [
        ...(tools.includes('codex') ? [grantCodexTrust(dir, { env })] : []),
        ...(tools.includes('grok') ? [grantGrokTrust(dir, { env })] : []),
      ]);
    },
  },
  inventory: {
    usage: '',
    async run(request) {
      return report(request, inventory(await request.catalog()));
    },
  },
  status: {
    usage: '',
    run(request) {
      const context = request.context();
      return report(request, {
        ...context,
        active: current(request.home, request.cli)?.version,
        delivered: Object.keys(loadManifest(context.root).targets),
      });
    },
  },
  doctor: { usage: '', run: (request) => diagnose(request, false) },
  smoke: { usage: '', run: (request) => diagnose(request, true) },
  path: repository('path', 'REPOSITORY [--clone] [--no-fresh]'),
  clone: repository('clone', 'URL'),
  fresh: repository('fresh', '[REPOSITORY]'),
  'doctor-zone': repository('zone', ''),
  'project-root': {
    usage: '[DIRECTORY]',
    run(request) {
      request.out(createNavigation(navigation(request)).locateCheckout(position(request.args)).abs);
      return 0;
    },
  },
  promptobus: {
    usage: '[COMMAND ...]',
    async run(request) {
      const host = createBusHost(
        request.context(),
        await request.catalog(),
        navigation(request),
        request.config.entrypoint,
      );
      return runBus(host, request.args, request.cwd, request.out);
    },
  },
  update: {
    usage: '[--version VERSION]',
    async run(request) {
      const { values } = parseArgs({ args: request.args, options: { version: { type: 'string' } } });
      const channel = request.config.policy?.updateChannel ?? githubReleases(process.env.PSPACE_RELEASES_URL);
      return report(request, await update(request.home, request.cli, channel, values.version));
    },
  },
  rollback: { usage: '', run: (request) => report(request, rollback(request.home, request.cli)) },
};
