import { parseEnv } from 'node:util';
import type { Activation } from 'promptopack';
import { readJson, readText, record } from '../store/files.js';

const skillName = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export function isServerName(name: string) {
  return /^[a-z0-9][a-z0-9_-]*$/i.test(name) && !Object.hasOwn(Object.prototype, name);
}

function skillList(raw: unknown) {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.some((name) => typeof name !== 'string' || !skillName.test(name)))
    throw Error('Invalid skill list');
  return raw as string[];
}

const files = [
  '.agents/workspace.json',
  '.agents/disabled-resources.json',
  '.agents/skill-activation.json',
  'skills.local/disabled.json',
  'skills.local/overrides.json',
  'mcp.local.json',
  '.env',
];

export function choices(root: string) {
  const before = files.map((name) => readText(root, name));
  const disabled = new Set<string>();
  const servers = new Set<string>();
  const entries = readJson(root, '.agents/disabled-resources.json');
  if (entries !== undefined && !Array.isArray(entries)) throw Error('Invalid disabled resources');
  for (const row of entries ?? []) {
    if (
      !record(row) ||
      Object.keys(row).length !== 2 ||
      typeof row.name !== 'string' ||
      (row.kind !== 'mcp' && row.kind !== 'skill')
    )
      throw Error('Invalid disabled resource');
    const target = row.kind === 'skill' ? disabled : servers;
    if (target.has(row.name) || !(row.kind === 'skill' ? skillName.test(row.name) : isServerName(row.name)))
      throw Error('Duplicate or invalid disabled resource');
    target.add(row.name);
  }
  for (const name of skillList(readJson(root, 'skills.local/disabled.json'))) disabled.add(name);
  const overrides = skillList(readJson(root, 'skills.local/overrides.json'));
  const modes = new Map<string, Activation>();
  const activation = readJson(root, '.agents/skill-activation.json');
  if (activation !== undefined && !record(activation)) throw Error('Invalid activation map');
  for (const [name, mode] of Object.entries(activation ?? {})) {
    if (!skillName.test(name) || (mode !== 'explicit-only' && mode !== 'auto' && mode !== 'name-only'))
      throw Error(`Invalid activation for ${name}`);
    modes.set(name, mode);
  }
  const env = parseEnv(readText(root, '.env') ?? '') as Record<string, string>;
  function assertCurrent() {
    for (const [index, file] of files.entries()) {
      if (readText(root, file) !== before[index]) throw Error(`Resource changed during planning: ${file}`);
    }
  }
  return { disabled, servers, modes, overrides, env, assertCurrent };
}
