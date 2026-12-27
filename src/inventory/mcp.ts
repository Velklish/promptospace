import { validateHeaderName, validateHeaderValue } from 'node:http';
import type { NormalizedMcpInput, LayoutInput } from 'promptopack';
import type { WorkspacePolicyHooks } from '../seams/contracts.js';
import { readJson, record } from '../store/files.js';
import { isServerName } from './choices.js';

type Policy = NonNullable<WorkspacePolicyHooks['mcpPolicy']>;
type WriteTools = NonNullable<LayoutInput['writeTools']>;
const variable = /\$\{([A-Za-z_][A-Za-z_0-9]*)\}/g;
const text = (value: unknown): value is string => typeof value === 'string' && !value.includes('\0');

export function fillVariables(value: unknown, env: Record<string, string>): unknown {
  if (typeof value === 'string') return value.replace(variable, (match, key) => env[key] ?? match);
  if (Array.isArray(value)) return value.map((child) => fillVariables(child, env));
  if (record(value))
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fillVariables(v, env)]));
  return value;
}

function checkMap(value: unknown, headers: boolean) {
  if (value === undefined) return;
  if (!record(value)) throw Error('Expected a string map');
  for (const [key, item] of Object.entries(value)) {
    if (!key || /[=\0]/.test(key) || key.includes('${') || !text(item)) throw Error('Invalid map entry');
    if (headers) {
      validateHeaderName(key);
      validateHeaderValue(key, item);
    }
  }
}

function validate(server: unknown, template: boolean) {
  if (!record(server)) throw Error('Invalid server');
  const http = server.type === 'http';
  const fields = http ? ['type', 'headers', 'url'] : ['type', 'command', 'args', 'env'];
  if (Object.keys(server).some((key) => !fields.includes(key))) throw Error('Unexpected field');
  if (http) {
    checkMap(server.headers, true);
    if (!text(server.url) || !server.url.trim()) throw Error('Missing URL');
    if (template && server.url.includes('${')) return;
    const url = URL.parse(server.url);
    if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.hash)
      throw Error('Invalid HTTP endpoint');
  } else {
    if (server.type !== 'stdio' || !text(server.command) || !server.command.trim())
      throw Error('Invalid stdio command');
    if (server.args !== undefined && !(Array.isArray(server.args) && server.args.every(text)))
      throw Error('Invalid arguments');
    checkMap(server.env, false);
  }
}

export function connections(
  root: string,
  cli: string,
  policy: Policy,
  disabled: Set<string>,
  env: Record<string, string>,
  provided: readonly NormalizedMcpInput[],
  writeTools: WriteTools,
) {
  const doc = readJson(root, 'mcp.local.json');
  if (doc !== undefined && (!record(doc) || Object.keys(doc).length !== 1 || !record(doc.mcpServers)))
    throw Error('Expected mcpServers in mcp.local.json');
  const names = new Set<string>();
  const warnings: string[] = [];
  const servers = provided.filter((item) => !disabled.has(item.name));
  const prefix = (policy.cli ?? cli) + '-';
  function reserve(name: string) {
    const key = name.startsWith(prefix) ? name : prefix + name;
    if (!isServerName(name) || names.has(key)) throw Error(`Invalid, reserved or duplicate MCP name: ${name}`);
    names.add(key);
  }
  for (const name of [
    'promptobus',
    'promptobus-root',
    'reviewer_files',
    'codex_apps',
    ...(policy.reservedNames ?? []),
  ])
    reserve(name);
  for (const item of provided) reserve(item.name);
  for (const name of Object.keys(writeTools)) {
    if (!provided.some((item) => item.name === name)) throw Error(`Unknown write-tool server: ${name}`);
  }
  policy.validateWriteTools?.(writeTools);
  for (const [name, raw] of Object.entries(doc?.mcpServers ?? {})) {
    reserve(name);
    if (!record(raw) || (raw.enabled !== undefined && typeof raw.enabled !== 'boolean'))
      throw Error(`Invalid server: ${name}`);
    const { enabled, ...definition } = raw;
    const serialized = JSON.stringify(definition);
    if (serialized.replace(variable, '').includes('${')) throw Error(`Invalid placeholder: ${name}`);
    const keys = [...new Set([...serialized.matchAll(variable)].map((match) => match[1]))];
    try {
      validate(definition, true);
      if (enabled === false || disabled.has(name) || policy.allowLocalMcp === false) continue;
      const missing = keys.filter((key) => !Object.hasOwn(env, key) || !env[key]);
      if (missing.length) {
        warnings.push(`Skipped ${name}. Missing environment variables: ${missing.join(', ')}`);
        continue;
      }
      validate(fillVariables(definition, env), false);
    } catch {
      // Transport parsers can include credentials in exceptions.
      throw Error(`Invalid transport in mcp.local.json: ${name}`);
    }
    servers.push({ name, definition, source: 'local', personal: true });
  }
  return { servers, warnings, writeTools, policy: { cli, secretPrefix: 'MCP_SECRET_', ...policy } };
}
