import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { inspectRecovery, loadManifest, projectHookBatch, verifyWorkspaceHookOwnership } from 'promptopack';
import { hookPlan } from '../bus/hooks.js';
import type { Catalog } from '../inventory/catalog.js';
import type { WorkspaceContext } from '../seams/contracts.js';
import { physical } from '../store/files.js';

/** Check delivered bytes and owned callbacks without running recovery or rewriting user edits. */
export function deliveryIssues(context: WorkspaceContext, catalog: Catalog): string[] {
  const issues: string[] = [];
  const { root } = context;
  const pending = inspectRecovery(root);
  if (pending.hooks.pending || pending.layouts.length) issues.push('Pending delivery. Run sync.');

  const manifest = loadManifest(root);
  for (const [tool, state] of Object.entries(manifest.targets)) {
    for (const [file, expected] of Object.entries(state.files)) {
      const output = physical(root, file);
      if (!existsSync(output)) {
        issues.push(`Missing ${tool} output: ${file}`);
      } else if (createHash('sha256').update(readFileSync(output)).digest('hex') !== expected) {
        issues.push(`Changed ${tool} output: ${file}`);
      }
    }
  }

  const { project } = hookPlan(context, root, catalog);
  const { stateLocation, selections } = projectHookBatch(root, project);
  for (const { target, enabled, hooks } of selections) {
    if (!hooks.length) continue;
    const result = verifyWorkspaceHookOwnership({ root, stateLocation, target, wanted: { enabled, hooks } });
    if (result.status !== 'verified' && result.status !== 'equivalent') {
      const reason = result.status === 'conflict' ? result.code : result.status;
      issues.push(`Check ${target} hooks: ${reason}`);
    }
  }
  return issues;
}
