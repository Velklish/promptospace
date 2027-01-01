import { fileURLToPath } from 'node:url';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import {
  bundledAssets,
  collectSharedDirs,
  parseFrontmatter,
  collectSkills,
  collectSubagents,
  resolveActivation,
  readModuleSelection,
  resolveModuleBundle,
  type LayoutInput,
  type SkillSource,
  type Skill,
  type NormalizedMcpInput,
} from 'promptopack';
import type { WorkspaceCliConfig, WorkspaceContext } from '../seams/contracts.js';
import { physical, readText } from '../store/files.js';
import { choices } from './choices.js';
import { connections } from './mcp.js';

function selectSkill(skill: Skill, prefs: ReturnType<typeof choices>, required: Set<string>) {
  const text = readFileSync(physical(skill.dirAbs, 'SKILL.md'), 'utf8');
  const metadata = parseFrontmatter(text);
  const policy = parse(readText(skill.dirAbs, 'agents/openai.yaml') ?? '');
  const { activation } = resolveActivation(
    {
      sourceExplicit:
        metadata?.['disable-model-invocation'] === true || policy?.policy?.allow_implicit_invocation === false,
      autoOnly: metadata?.['user-invocable'] === false,
    },
    required.has(skill.name),
    prefs.modes.get(skill.name),
  );
  return { name: skill.name, dirAbs: skill.dirAbs, source: skill.source, activation };
}

function skillSource(dirAbs: string, source: string): SkillSource {
  return { dirAbs, source, ownerLabel: source, coords: source, relBase: dirAbs };
}

function agents(sources: { dirAbs: string; source: string }[]): LayoutInput['subagents'] {
  return collectSubagents(sources).map(({ name, description, prompt, model, tools, file, source }) => {
    if (
      typeof name !== 'string' ||
      typeof description !== 'string' ||
      typeof prompt !== 'string' ||
      (model !== undefined && typeof model !== 'string') ||
      (tools !== undefined && !Array.isArray(tools))
    )
      throw Error(`Invalid subagent: ${file}`);
    return { name, description, prompt, model, tools, file, source };
  });
}

export async function collect(context: WorkspaceContext, config: WorkspaceCliConfig) {
  const { root, cli } = context;
  const prefs = choices(root);
  const policy = config.policy;
  let bundle = await config.moduleBundle?.(context);
  if (!bundle && policy?.moduleOptions) {
    const selection = readModuleSelection(root, policy);
    const requests = selection.modules
      .filter((item) => item.enabled)
      .map(({ name, repo, tag, releaseSha }) => ({ name, repo, ref: tag, releaseSha }));
    bundle = await resolveModuleBundle(requests, {
      storeDir: path.join(context.home, '.agents/store'),
      allowFloatingRefs: true,
      ...policy.moduleOptions,
      policy,
    });
  }
  const local = physical(root, 'skills.local', true);
  const sources: SkillSource[] = [
    { ...skillSource(local, 'local'), overrides: prefs.overrides },
    skillSource(
      path.resolve(path.dirname(fileURLToPath(import.meta.resolve('promptobus'))), '../skills'),
      'promptobus',
    ),
    { ...skillSource(path.dirname(bundledAssets.askingQuestions), 'built-in'), include: ['asking-questions'] },
  ];
  const agentSources = [{ dirAbs: physical(root, 'subagents.local', true), source: 'local' }];
  const requiredSkills = new Set<string>();
  const content = await Promise.all(
    (config.providers ?? []).map(async (provider) => ({
      name: provider.name,
      data: await provider.collect(context),
    })),
  );
  const provided: NormalizedMcpInput[] = [];
  const writeTools: Record<string, { source: string; write: readonly string[] }> = Object.create(null);
  for (const { name, data } of content) {
    if (data.skills) sources.push(skillSource(data.skills, name));
    if (data.subagents) agentSources.push({ dirAbs: data.subagents, source: name });
    for (const skill of data.requiredSkills ?? []) requiredSkills.add(skill);
    for (const item of data.mcp ?? []) provided.push({ ...item, source: name });
    for (const [server, tools] of Object.entries(data.writeTools ?? {})) {
      if (!data.mcp?.some((item) => item.name === server)) throw Error(`Unknown write-tool server: ${server}`);
      writeTools[server] = { source: name, write: tools };
    }
  }
  const catalog = collectSkills(sources);
  for (const skill of bundle?.skills ?? []) {
    const prior = catalog.skills.find((item) => item.name === skill.name);
    if (prior?.override) continue;
    if (prior) throw Error(`Conflicting skill: ${skill.name}`);
    catalog.skills.push(skill);
  }
  if (catalog.errors.length) throw Error(catalog.errors.join('\n'));
  const conflict = catalog.conflicts.find((item) => !item.kept.override);
  if (conflict) throw Error(`Conflicting skill: ${conflict.name}`);
  if (catalog.missingDeclared.length) throw Error('Missing declared skill');
  for (const name of requiredSkills) {
    if (!catalog.skills.some((item) => item.name === name)) throw Error(`Missing required skill: ${name}`);
  }
  const skills = catalog.skills
    .filter(({ name }) => requiredSkills.has(name) || !prefs.disabled.has(name))
    .map((item) => selectSkill(item, prefs, requiredSkills));
  const rules = [
    ...bundledAssets.workspaceRules,
    ...(bundle?.rules ?? []),
    ...content.flatMap(({ data }) => data.rules ?? []),
  ];
  const mcp = connections(
    root,
    cli,
    config.policy?.mcpPolicy ?? {},
    prefs.servers,
    prefs.env,
    provided,
    writeTools,
  );
  return {
    ...mcp,
    content,
    skills,
    rules,
    subagents: agents(agentSources),
    sharedDirs: [...collectSharedDirs(sources), ...(bundle?.sharedDirs ?? [])],
    selection: { requiredSkills, choices: prefs.modes, disabled: prefs.disabled },
    guides: content.flatMap(({ data }) => data.guides ?? []),
    templates: content.flatMap(({ data }) => data.templates ?? []),
    env: prefs.env,
    assertCurrent: prefs.assertCurrent,
  };
}

export type Catalog = Awaited<ReturnType<typeof collect>>;

export function rulesFor(catalog: Catalog, project: string) {
  const file = path.join(project, 'AGENTS.md');
  return [...new Set([...catalog.rules, ...(existsSync(file) ? [file] : [])])];
}

export function inventory(catalog: Catalog) {
  const { skills, rules, subagents, servers, templates, guides, warnings, writeTools } = catalog;
  return {
    skills,
    rules,
    subagents: subagents.map(({ name, source }) => ({ name, source })),
    mcp: servers.map(({ name, source }) => ({ name, source })),
    templates,
    guides,
    writeTools,
    warnings,
  };
}
