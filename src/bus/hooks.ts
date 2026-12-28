import { planHookIntents } from 'promptobus/integration';
import type { MachineModule, ProjectHooks, WorkspaceHook } from 'promptopack';
import type { Catalog } from '../inventory/catalog.js';
import type { HookIntent, WorkspaceContext } from '../seams/contracts.js';
import { shimPath } from '../store/shims.js';

const hookTargets = ['claude', 'codex', 'cursor'] as const;

export function hookPlan(
  context: WorkspaceContext,
  target: string,
  catalog: Catalog,
): { project: ProjectHooks; machine: MachineModule[] } {
  const shim = shimPath(context.home, context.cli);
  if (/["\r\n$`%]/.test(shim)) throw Error('Unsafe hook entry path');
  const selected = hookTargets.filter(
    (name) => context.tools.includes(name) || (name === 'cursor' && context.tools.includes('grok')),
  );
  // Providers still share Cursor hooks with Grok. The bus uses native Grok hooks instead.
  const intents = planHookIntents(
    {
      nodePath: () => shim,
      guardArgv: (args) => ['promptobus', ...args],
      busHookRel: () => '.promptobus/hooks/bus.mjs',
      installManifestRel: () => '.promptobus/manifest.json',
    },
    target,
    selected.filter((name) => name !== 'cursor'),
  );
  const project: ProjectHooks = {};
  const machine: MachineModule[] = [];
  function render({ args, ...hook }: HookIntent): WorkspaceHook {
    if (!args.length || args.some((arg) => !/^[a-z0-9._-]+$/i.test(arg))) throw Error('Invalid hook arguments');
    return { ...hook, command: `"${shim}" ${args.join(' ')}` };
  }
  for (const name of hookTargets) {
    const hooks: WorkspaceHook[] = intents
      .filter((item) => item.target === name)
      .map(({ owner, command, event }) => ({ owner, command, event }));
    if (selected.includes(name)) {
      for (const { data } of catalog.content) hooks.push(...(data.hooks?.[name] ?? []).map(render));
    }
    project[name] = hooks;
  }
  for (const { name, data } of catalog.content) {
    if (data.machineHooks)
      machine.push({
        name,
        machineHooks: data.machineHooks.map(({ agent, ...hook }) => ({ agent, ...render(hook) })),
      });
  }
  return { project, machine };
}
