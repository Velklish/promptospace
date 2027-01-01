import { lstatSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { physical, readJson, record, validName } from '../store/files.js';
import {
  requireWorkspaceRoot,
  type CliExtension,
  type CliExtensionV2,
  type ExtensionCommandContext,
  type ExtensionInstall,
} from './contracts.js';

export function packageId(pkg: string) {
  if (!/^(?:@[a-z0-9._-]+\/)?[a-z][a-z0-9._-]*$/i.test(pkg)) throw Error('Invalid extension package');
  return validName(pkg.split('/').at(-1)!.toLowerCase().replace(/[._]/g, '-'));
}

function names(value: unknown, command = false): string[] {
  if (value === undefined) return [];
  if (
    !Array.isArray(value) ||
    value.some((x) => typeof x !== 'string' || !(command ? validName(x) : /^[a-z][a-z0-9._-]*$/i.test(x)))
  )
    throw Error('Invalid extension declarations');
  return value;
}

export function declareExtension(directory: string, hostKey?: string, legacy = false) {
  physical(directory, 'package.json', false, true);
  const pkg = readJson(directory, 'package.json');
  if (!record(pkg)) throw Error('Invalid extension manifest');
  const host = !!hostKey && Object.hasOwn(pkg, hostKey);
  const meta = host ? pkg[hostKey] : pkg.promptospace;
  if (
    !record(meta) ||
    (meta.apiVersion !== 1 && (legacy || meta.apiVersion !== 2)) ||
    typeof meta.entry !== 'string' ||
    !/\.m?js$/.test(meta.entry)
  )
    throw Error('Invalid extension metadata');
  const kind = meta.apiVersion === 2 ? 'v2' : host ? 'host' : 'legacy';
  if (
    meta.doctorChecks !== undefined &&
    (typeof meta.doctorChecks !== 'number' || !Number.isSafeInteger(meta.doctorChecks) || meta.doctorChecks < 0)
  )
    throw Error('Invalid doctor check count');
  const id = kind === 'legacy' && typeof pkg.name === 'string' ? packageId(pkg.name) : meta.id;
  if (typeof id !== 'string' || !validName(id) || (kind !== 'host' && typeof pkg.name !== 'string'))
    throw Error('Invalid extension id');
  const file = physical(directory, meta.entry, false, true);
  const one = (x: unknown) => (x === undefined ? [] : [x]);
  if (kind === 'legacy' && !Array.isArray(meta.commands)) throw Error('Invalid extension commands');
  return {
    id,
    kind,
    directory,
    entry: meta.entry,
    file,
    pkg: pkg.name,
    version: pkg.version,
    commands: names(kind === 'host' ? one(meta.command) : meta.commands, true),
    modules: names(kind === 'host' ? one(meta.moduleSchema) : meta.moduleValidators),
    workspace: names(meta.workspaceValidators),
    checks: meta.doctorChecks,
  };
}
export type Declaration = ReturnType<typeof declareExtension>;

export function legacyRoot(install: ExtensionInstall) {
  const { installRoot, confirmedRoot } = install;
  if (
    !path.isAbsolute(installRoot) ||
    realpathSync(installRoot) !== confirmedRoot ||
    path.resolve(installRoot) !== confirmedRoot
  )
    throw Error('Unconfirmed extension root');
  return physical(path.dirname(confirmedRoot), path.basename(confirmedRoot), true, true);
}

const workspaceKeys = [
  'version',
  'schemaVersion',
  'distribution',
  'tools',
  'modules',
  'overrides',
  'recommendations',
  'extensions',
  'nodeVersion',
];

export function checkBatch(entries: Declaration[], reserved: readonly string[]) {
  const sets = {
    commands: new Set(reserved),
    modules: new Set([
      'schemaVersion',
      'name',
      'version',
      'baseContract',
      'minCli',
      'role',
      'workspaceOnly',
      'machineHooks',
      'diagnostics',
      'description',
      'owners',
      'gitlabGroups',
      'rules',
      'review',
      'skills',
      'externalSkills',
      'explicitOnlySkills',
      'requiredEnv',
      'appliesTo',
      'requires',
      'supersedes',
      'budget',
      'declaredExtensions',
      'movedRepos',
      'installer',
      'ownerNamespace',
      'legacyStableHomeKey',
    ]),
    workspace: new Set(workspaceKeys),
  };
  const ids = new Set<string>();
  for (const entry of entries) {
    if (ids.has(entry.id)) throw Error(`Duplicate extension id: ${entry.id}`);
    ids.add(entry.id);
    for (const key of ['commands', 'modules', 'workspace'] as const) {
      for (const name of entry[key]) {
        if (sets[key].has(name) || Object.hasOwn(Object.prototype, name))
          throw Error(`Reserved ${key === 'commands' ? 'command' : 'validator'}: ${name}`);
        sets[key].add(name);
      }
    }
  }
  for (const { file } of entries)
    if (!lstatSync(file).isFile() || realpathSync(file) !== file) throw Error('Invalid extension entry');
}

function mismatch(): never {
  throw Error('Extension contract mismatch');
}
function functions(value: unknown): value is Record<string, unknown> {
  return record(value) && Object.values(value).every((fn) => typeof fn === 'function');
}
function workspace(ctx: ExtensionCommandContext) {
  return { ...ctx, root: requireWorkspaceRoot(ctx) };
}

function adaptLegacy(id: string, value: CliExtension): CliExtensionV2 {
  if (!functions(value.commands) || (value.validators !== undefined && !functions(value.validators)))
    mismatch();
  if (Object.keys(value.validators ?? {}).some((key) => workspaceKeys.includes(key))) mismatch();
  return {
    id,
    apiVersion: 2,
    commands: Object.fromEntries(
      Object.entries(value.commands).map(([name, command]) => [
        name,
        {
          summary: name,
          run: (ctx: ExtensionCommandContext) => command(workspace(ctx)),
        },
      ]),
    ),
    workspaceValidators: value.validators,
    doctorChecks: value.doctorChecks?.map(
      (check) => async (ctx) =>
        ctx.root === null
          ? []
          : (await check(workspace(ctx))).map((message) => ({ severity: 'error', message, extensionId: id })),
    ),
  };
}

function adaptHost(id: string, value: Record<string, unknown>): CliExtensionV2 {
  const { command, moduleSchema, doctorCheck } = value;
  const result: CliExtensionV2 = { id, apiVersion: 2 };
  if (command !== undefined) {
    if (
      !record(command) ||
      typeof command.name !== 'string' ||
      typeof command.summary !== 'string' ||
      typeof command.run !== 'function'
    )
      mismatch();
    const run = command.run;
    result.commands = {
      [command.name]: {
        summary: command.summary,
        run: (ctx) => run.call(command, [...ctx.args], workspace(ctx)),
      },
    };
  }
  if (moduleSchema !== undefined) {
    if (
      !record(moduleSchema) ||
      typeof moduleSchema.key !== 'string' ||
      typeof moduleSchema.validate !== 'function'
    )
      mismatch();
    const { key, validate } = moduleSchema;
    result.moduleValidators = {
      [key]: (section, ctx) =>
        ctx.baseSelection === null
          ? [{ message: `legacy-validator-requires-workspace: ${key}` }]
          : validate.call(moduleSchema, section, ctx),
    };
  }
  if (doctorCheck !== undefined) {
    if (typeof doctorCheck !== 'function') mismatch();
    result.doctorChecks = [(ctx) => (ctx.root === null ? [] : doctorCheck.call(value, workspace(ctx)))];
  }
  return result;
}

function matches(expected: string[], actual: string[]) {
  return actual.length === expected.length && expected.every((key) => actual.includes(key));
}
function validators(expected: string[], actual: unknown) {
  if (actual === undefined) return expected.length === 0;
  return functions(actual) && matches(expected, Object.keys(actual));
}

export async function loadExtensions(entries: Declaration[], reserved: readonly string[]) {
  checkBatch(entries, reserved);
  const extensions: CliExtensionV2[] = [];
  for (const entry of entries) {
    const { directory, file, kind, id } = entry;
    if (physical(directory, entry.entry, false, true) !== file) throw Error('Extension moved');
    const verifiedEntry = pathToFileURL(file).href;
    const value: unknown = (await import(verifiedEntry)).default;
    if (
      !record(value) ||
      value.apiVersion !== (kind === 'v2' ? 2 : 1) ||
      (kind !== 'legacy' && value.id !== id) ||
      (value.doctorChecks !== undefined &&
        (!Array.isArray(value.doctorChecks) || value.doctorChecks.some((fn) => typeof fn !== 'function')))
    )
      mismatch();
    const extension =
      kind === 'host'
        ? adaptHost(id, value)
        : kind === 'legacy'
          ? adaptLegacy(id, value as unknown as CliExtension)
          : (value as unknown as CliExtensionV2);
    const commands = extension.commands === undefined ? {} : extension.commands;
    if (
      !record(commands) ||
      !matches(entry.commands, Object.keys(commands)) ||
      Object.values(commands).some(
        (cmd) => !record(cmd) || typeof cmd.summary !== 'string' || typeof cmd.run !== 'function',
      ) ||
      !validators(entry.modules, extension.moduleValidators) ||
      (kind !== 'legacy' && !validators(entry.workspace, extension.workspaceValidators)) ||
      (entry.checks !== undefined && entry.checks !== (extension.doctorChecks?.length ?? 0))
    )
      mismatch();
    extensions.push(extension);
  }
  return extensions;
}
