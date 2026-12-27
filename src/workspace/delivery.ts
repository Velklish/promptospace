import path from 'node:path';
import { existsSync } from 'node:fs';
import {
  applyLayout,
  harnesses,
  machineHooks,
  planLayout,
  prepareWorkspace,
  readLayoutState,
  recoverWorkspace,
  type LayoutAdapterRegistry,
  type LayoutTarget,
} from 'promptopack';
import { hookPlan } from '../bus/hooks.js';
import type { Catalog } from '../inventory/catalog.js';
import type { WorkspaceCliConfig, WorkspaceContext } from '../seams/contracts.js';
import { atomicWrite, json, physical, readJson } from '../store/files.js';

function builtin(tool: string): tool is LayoutTarget {
  return harnesses.some((item) => item.target === tool);
}

export async function synchronize(
  context: WorkspaceContext,
  config: WorkspaceCliConfig,
  registry: LayoutAdapterRegistry<string>,
  catalog: Catalog,
  target: string,
) {
  const { project, machine } = hookPlan(context, target, catalog);
  const trust = config.policy?.machineHooksTrustPolicy;
  const workspace = target === context.root;
  if (workspace && machine.length && !trust) throw Error('Machine hooks require an explicit trust policy');
  const { skills, subagents, rules, sharedDirs, env, selection, servers, policy } = catalog;
  const common = { root: target, skills, subagents, rules, sharedDirs, env };
  const host = config.participant?.(target);
  await recoverWorkspace(target, host);
  const plan = await prepareWorkspace({
    ...common,
    selection,
    servers,
    policy,
    hooks: project,
    targets: context.tools.filter(builtin),
    gitExclude: existsSync(path.join(target, '.git')),
  });
  const extra = [];
  for (const { target: tool } of registry.list()) {
    if (builtin(tool)) continue;
    const enabled = context.tools.includes(tool);
    const file = '.agents/adapter-' + tool + '.json';
    const saved = readJson(target, file);
    if (!enabled && !saved) continue;
    const previous = saved ? readLayoutState(saved, registry) : undefined;
    const layout = planLayout(
      {
        ...common,
        target: tool,
        writeTools: enabled ? catalog.writeTools : {},
        skills: enabled ? skills : [],
        sharedDirs: enabled ? sharedDirs : [],
        rules: enabled ? rules : [],
        subagents: enabled ? subagents : [],
        servers: enabled
          ? servers
              .filter((item) => !item.readers && !item.overrides && !policy.approve)
              .map(({ name, definition, source }) => ({ name, definition, source }))
          : [],
      },
      registry,
    );
    extra.push({ file, layout, previous });
  }
  catalog.assertCurrent();
  await plan.apply(host);
  for (const { file, layout, previous } of extra) {
    await applyLayout(layout, previous, {
      publishOwnership(state) {
        atomicWrite(physical(target, file), json(state));
      },
    });
  }
  if (workspace && trust) await machineHooks({ home: context.home, modules: machine }, trust);
  return {
    root: target,
    tools: context.tools,
    writes: plan.writes,
    removes: plan.removes,
    hooksChanged: plan.hooksChanged,
    warnings: catalog.warnings,
    diagnostics: plan.diagnostics,
  };
}
