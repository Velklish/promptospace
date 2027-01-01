import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  harnesses,
  installProject,
  readBaseSelection,
  readModuleSelection,
  renderModuleDeclaration,
  validateModuleSections,
  writeModuleSelection,
  type LayoutTarget,
  type WorkspaceModuleEntry,
} from 'promptopack';
import { json, validName } from '../store/files.js';
import { editWorkspace } from '../workspace/state.js';
import type { Request } from './commands.js';

function directory(request: Request, args: string[]) {
  if (args.length > 1) throw Error('Expected at most one directory');
  return path.resolve(request.cwd, args[0] ?? '.');
}

function lint(request: Request, args: string[]) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { 'require-extensions': { type: 'boolean' } },
  });
  const { policy } = request.config;
  for (const message of request.missing) request.err(message);
  const root = request.root && request.context().root;
  const baseSelection =
    root && (policy?.mandatoryBaseName || request.document().modules?.some((m) => m.role === 'base'))
      ? readBaseSelection(root, policy)
      : null;
  const validators = request.extensions.flatMap((extension) =>
    Object.entries(extension.moduleValidators ?? {}).map(([key, validate]) => ({ key, validate })),
  );
  const issues = validateModuleSections(directory(request, positionals), validators, { policy, baseSelection });
  let failed = request.missing.length > 0;
  for (const issue of issues) {
    if (
      values['require-extensions'] ||
      !/^(?:Extension not loaded|legacy-validator-requires-workspace): /.test(issue.message)
    )
      failed = true;
    request.err(`${issue.path}: ${issue.message}`);
  }
  return failed ? 1 : 0;
}

function moduleEntry(spec: string, tag: string | undefined, request: Request): WorkspaceModuleEntry {
  const policy = request.config.policy;
  const url = URL.canParse(spec);
  const name = url ? path.posix.basename(new URL(spec).pathname, '.git') : validName(spec);
  const resolved = !url && policy?.resolveModule?.(name);
  const repo = resolved ? resolved.repo : url ? spec : `https://github.com/Velklish/${name}.git`;
  const version = tag ?? (resolved ? resolved.tag : 'latest');
  renderModuleDeclaration([{ name, source: repo, version }], policy);
  return {
    name,
    repo,
    tag: version,
    ...(resolved && !tag && resolved.releaseSha && { releaseSha: resolved.releaseSha }),
  };
}

export async function modules(request: Request) {
  const [action, ...args] = request.args;
  if (action === 'lint') return lint(request, args);
  const { root } = request.context();
  const { policy } = request.config;
  const selection = readModuleSelection(root, policy);
  if (action === 'list' || action === 'budget') {
    const { values } = parseArgs({ args, options: { json: { type: 'boolean' } } });
    if (action === 'list') {
      request.out(
        values.json
          ? json(selection.modules).trimEnd()
          : selection.modules.map((m) => `${m.name}@${m.tag} ${m.enabled ? 'enabled' : 'disabled'}`).join('\n'),
      );
    } else {
      const catalog = await request.catalog();
      const rows = selection.modules
        .filter((m) => m.enabled)
        .map(({ name }) => {
          const skills = catalog.skills.filter((item) => item.source === name);
          const bytes = skills.reduce(
            (sum, item) => sum + statSync(path.join(item.dirAbs, 'SKILL.md')).size,
            0,
          );
          return { name, skills: skills.length, bytes };
        });
      request.out(
        values.json
          ? json(rows).trimEnd()
          : rows.map((row) => `${row.name}: ${row.skills} skills, ${row.bytes} bytes`).join('\n'),
      );
    }
    return 0;
  }
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: { tag: { type: 'string' } },
  });
  if (
    positionals.length !== 1 ||
    !['add', 'remove', 'enable', 'disable'].includes(action) ||
    (action !== 'add' && values.tag !== undefined)
  )
    throw Error('Expected modules add, remove, enable or disable and a module');
  const [name] = positionals;
  const item = selection.modules.find((m) => m.name === name);
  if (action !== 'add' && !item) throw Error(`Unknown or mandatory module: ${name}`);
  if (action === 'enable' || action === 'disable') {
    writeModuleSelection(
      root,
      selection.revision,
      { ...request.document().overrides, [name]: action === 'enable' },
      policy,
    );
  } else {
    editWorkspace(root, request.cli, request.config, (doc) => {
      if (readModuleSelection(root, policy).revision !== selection.revision)
        throw Error('Stale module selection');
      if (action === 'add') {
        const entry = moduleEntry(name, values.tag, request);
        if (
          selection.modules.some((m) => m.name === entry.name) ||
          doc.modules?.some((m) => m.name === entry.name)
        )
          throw Error(`Duplicate module: ${entry.name}`);
        doc.modules = [...(doc.modules ?? []), entry];
      } else {
        if (item?.source === 'modules.local.json') throw Error('Remove the module from modules.local.json');
        doc.modules = doc.modules?.filter((m) => m.name !== name);
        for (const key of ['overrides', 'recommendations'] as const) {
          if (doc[key]) doc[key] = Object.fromEntries(Object.entries(doc[key]).filter(([id]) => id !== name));
        }
      }
    });
  }
  request.out(name);
  return 0;
}

export async function install(request: Request) {
  const { values, positionals } = parseArgs({
    args: request.args,
    allowPositionals: true,
    options: { harness: { type: 'string' }, binding: { type: 'string' }, 'dry-run': { type: 'boolean' } },
  });
  const { policy } = request.config;
  const selected =
    values.harness?.split(',') ??
    (request.root ? request.context().tools : (request.config.tools ?? ['codex']));
  const targets = selected.map((name): LayoutTarget => {
    const adapter = harnesses.find((item) => item.target === name);
    if (!adapter) throw Error(`Unknown harness: ${name}`);
    return adapter.target;
  });
  if (values.binding !== undefined && values.binding !== 'copy' && values.binding !== 'symlink')
    throw Error('Expected --binding copy or symlink');
  const checkoutDir = directory(request, positionals);
  if (!existsSync(checkoutDir)) throw Error('Checkout not found');
  const { writes, removes, diagnostics } = await installProject({
    storeDir: path.join(request.home, '.agents/store'),
    ...policy?.moduleOptions,
    policy,
    checkoutDir,
    workspaceRoot: request.root ?? undefined,
    harnesses: targets,
    bindingMode: values.binding,
    dryRun: values['dry-run'],
  });
  request.out(json({ writes, removes, diagnostics }).trimEnd());
  return 0;
}
