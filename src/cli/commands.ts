import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { grantCodexTrust, grantGrokTrust, loadManifest, type LayoutAdapterRegistry } from 'promptopack';
import { createBusHost, runBus } from '../bus/host.js';
import { manageExtensions, rememberWorkspace } from '../extensions/manager.js';
import { modules, install } from './modules.js';
import { inventory, rulesFor, type Catalog } from '../inventory/catalog.js';
import { runRepositoryCommand } from '../navigation/commands.js';
import { createNavigation, type NavigationOptions } from '../navigation/navigation.js';
import type {
  CliExtensionV2,
  ExtensionCommandContext,
  WorkspaceCliConfig,
  WorkspaceContext,
  WorkspaceDocument,
} from '../seams/contracts.js';
import { json, readJson } from '../store/files.js';
import { current, rollback } from '../store/install.js';
import { githubReleases, update } from '../store/update.js';
import { deliveryIssues } from '../workspace/diagnostics.js';
import { synchronize } from '../workspace/delivery.js';
import { checkedTools, initialize, workspaceExtensions } from '../workspace/state.js';

export interface Request {
  cli: string;
  home: string;
  root: string | null;
  cwd: string;
  args: string[];
  config: WorkspaceCliConfig;
  registry: LayoutAdapterRegistry<string>;
  reserved: readonly string[];
  extensions: readonly CliExtensionV2[];
  missing: readonly string[];
  extensionContext(): ExtensionCommandContext;
  document(): WorkspaceDocument;
  context(): WorkspaceContext;
  catalog(): Promise<Catalog>;
  out(line: string): void;
  err(line: string): void;
}

type Command = { usage: string; run(request: Request): Promise<number> | number };
const installation = path.resolve(import.meta.dirname, '../..');

export function cliVersion() {
  const manifest = readJson(installation, 'package.json');
  if (!manifest || typeof manifest !== 'object' || !('version' in manifest))
    throw Error('Invalid installation');
  return String(manifest.version);
}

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
  if (workspaceExtensions(request.document(), config.policy)?.length) rememberWorkspace(request, context.root);
  const result = config.sync
    ? await config.sync(context, target)
    : await synchronize(context, config, registry, await request.catalog(), target);
  return report(request, result);
}

async function diagnose(request: Request, smoke: boolean) {
  const issues = [...request.missing];
  const warnings: string[] = [];
  let checks = 0;
  if (request.root || smoke) {
    const context = request.context();
    const { diagnose, policy } = request.config;
    if (diagnose) {
      issues.push(...(await diagnose(context, smoke)));
      checks++;
    } else {
      const extra = (smoke ? policy?.smokeChecks : policy?.doctorChecks) ?? [];
      for (const check of extra) issues.push(...(await check(context)));
      checks += extra.length;
      if (context.tools.length) {
        const catalog = await request.catalog();
        issues.push(...deliveryIssues(context, catalog));
        warnings.push(...catalog.warnings);
      }
    }
  }
  const extensionIssues = [];
  for (const extension of smoke ? [] : request.extensions) {
    for (const check of extension.doctorChecks ?? []) {
      checks++;
      for (const issue of await check(request.extensionContext())) {
        extensionIssues.push({ extensionId: extension.id, ...issue });
        (issue.severity === 'warning' ? warnings : issues).push(issue.message);
      }
    }
  }
  report(request, {
    root: request.root,
    checks,
    issues,
    warnings,
    ...(extensionIssues.length && { extensionIssues }),
  });
  return issues.length ? 1 : 0;
}

export const commands: Readonly<Record<string, Command>> = {
  help: {
    usage: '',
    run(request) {
      const core = Object.entries(commands).map(([name, command]) => [name, command.usage].join(' ').trim());
      const extra = request.extensions.flatMap((extension) => Object.keys(extension.commands ?? {}));
      request.out(
        [`Usage: ${request.cli} [--root DIRECTORY | --extension ID] COMMAND`, ...core, ...extra].join('\n  '),
      );
      return 0;
    },
  },
  version: {
    usage: '',
    run(request) {
      request.out(cliVersion());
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
        values.tools?.split(',') ?? request.config.tools ?? request.config.workspace?.tools ?? ['codex'],
        request.registry,
        !request.config.state || request.config.policy?.allowEmptyTools === true,
      );
      const root = initialize(
        target ? path.resolve(request.cwd, target) : request.root!,
        request.cli,
        tools,
        request.config,
      );
      rememberWorkspace(request, root);
      request.out(root);
      return 0;
    },
  },
  modules: {
    usage:
      'list [--json] | budget [--json] | add NAME_OR_URL [--tag REF] | remove NAME | enable NAME | disable NAME | lint [DIR] [--require-extensions]',
    run: modules,
  },
  install: { usage: '[CHECKOUT] [--harness LIST] [--binding copy|symlink] [--dry-run]', run: install },
  extension: {
    usage:
      'list [--json] | add SPEC [--version VERSION] [--integrity SHA512] | enable ID | disable ID (add --standalone for standalone use) | remove ID [--force]',
    run: manageExtensions,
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
        request.config.policy?.bus,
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
