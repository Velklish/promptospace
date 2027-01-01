import { lstatSync, realpathSync } from 'node:fs';
import path from 'node:path';
import type { HostParticipantContextRequest, HostParticipantContextSelection } from 'promptobus/host';
import { rulesFor, type Catalog } from '../inventory/catalog.js';
import type { BusPolicy } from '../seams/contracts.js';

function verifiedFile(file: string) {
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1 || realpathSync(file) !== file)
    throw Error(`Unsafe context file: ${file}`);
  return file;
}

export function participantContext(
  catalog: Catalog,
  input: HostParticipantContextRequest,
  policy: BusPolicy = {},
): HostParticipantContextSelection {
  const { task, repoDir } = input;
  catalog.assertCurrent();
  const paths = rulesFor(catalog, repoDir).filter((file) => !policy.excludeRule?.(file, input));
  const requested = [...(task.context?.skills ?? [])];
  const mandatory = input.role === 'reviewer' && policy.mandatoryReviewSkill?.(input);
  if (mandatory && !requested.some((skill) => skill.name === mandatory))
    requested.push({ name: mandatory, reason: 'Required review skill' });
  const skills = requested.map((request) => {
    if (policy.excludeSkill?.(request.name, input))
      throw Error(`Excluded skill for ${task.purpose}: ${request.name}`);
    const source = catalog.skills.find((item) => item.name === request.name);
    if (!source) throw Error(`Skill unavailable for ${task.purpose}: ${request.name}`);
    verifiedFile(path.join(source.dirAbs, 'SKILL.md'));
    return { ...request, root: source.dirAbs };
  });
  const allowed = new Set([...catalog.guides, ...catalog.templates]);
  const resources = (task.context?.resources ?? []).map((resource) => {
    if (!allowed.has(resource.path)) throw Error(`Unavailable context resource: ${resource.path}`);
    return { ...resource, path: verifiedFile(resource.path) };
  });
  for (const item of [...skills, ...resources]) {
    for (const ref of item.requires ?? []) {
      if (ref.kind === 'skill' && !skills.some((skill) => skill.name === ref.name))
        throw Error(`Unselected skill dependency: ${ref.name}`);
      if (ref.kind === 'rule' && !paths.includes(ref.path)) throw Error(`Unselected rule: ${ref.path}`);
      if (ref.kind === 'resource' && !resources.some((entry) => entry.path === ref.path))
        throw Error(`Unselected resource: ${ref.path}`);
    }
  }
  return {
    rules: paths.map((file) => ({ path: verifiedFile(file), reason: 'Workspace instructions' })),
    skills,
    resources,
  };
}
