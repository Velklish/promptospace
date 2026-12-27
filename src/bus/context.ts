import { existsSync, lstatSync, realpathSync } from 'node:fs';
import path from 'node:path';
import type { HostParticipantContextRequest, HostParticipantContextSelection } from 'promptobus/host';
import { rulesFor, type Catalog } from '../inventory/catalog.js';

function verifiedFile(file: string) {
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1 || realpathSync(file) !== file)
    throw Error(`Unsafe context file: ${file}`);
  return file;
}

export function participantContext(
  catalog: Catalog,
  input: HostParticipantContextRequest,
): HostParticipantContextSelection {
  const { task, repoDir } = input;
  catalog.assertCurrent();
  const voice = catalog.skills.find((item) => item.name === 'my-voice');
  const profile = voice && path.join(voice.dirAbs, 'SKILL.md');
  const author = voice && path.join(voice.dirAbs, 'AUTHOR-VOICE.md');
  const paths = rulesFor(catalog, repoDir).filter((file) => file !== profile && file !== author);
  if (task.purpose !== 'technical' && profile) paths.push(profile);
  if (task.purpose === 'author-voice' && author && existsSync(author)) paths.push(author);

  const skills = (task.context?.skills ?? []).map((request) => {
    const source = catalog.skills.find((item) => item.name === request.name);
    if (!source || (request.name === 'my-voice' && task.purpose !== 'author-voice'))
      throw Error(`Skill unavailable for ${task.purpose}: ${request.name}`);
    verifiedFile(path.join(source.dirAbs, 'SKILL.md'));
    return { ...request, root: source.dirAbs };
  });
  const allowed = new Set([...catalog.guides, ...catalog.templates]);
  const resources = (task.context?.resources ?? []).map((resource) => {
    if (!allowed.has(resource.path) || resource.path === profile || resource.path === author)
      throw Error(`Unavailable context resource: ${resource.path}`);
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
