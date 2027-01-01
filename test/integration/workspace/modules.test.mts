import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { renderModuleDeclaration } from 'promptopack';
import { defaultInitRoot, discoverWorkspaceRoot } from 'promptospace';
import { put, scratch, workspace, workspaceCli } from '../../support/fixtures.mts';

test('discovery never selects an unrelated default workspace; only v3 or an explicit policy allows empty tools', async (t) => {
  const { root, home, run, fail } = workspaceCli(t, { tools: [] });
  assert.equal(defaultInitRoot(home), root);
  await run('init');
  assert.equal(discoverWorkspaceRoot(home), null);
  assert.equal(discoverWorkspaceRoot(home, 'Promptospace'), root);
  assert.equal(discoverWorkspaceRoot(path.join(root, 'sandbox')), root);
  const file = path.join(root, '.agents/workspace.json');
  const doc = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual(doc, { version: 1, schemaVersion: 3, distribution: 'promptospace', tools: [] });
  assert.deepEqual(JSON.parse(await run('status')).tools, []);
  put(root, '.agents/workspace.json', JSON.stringify({ ...doc, schemaVersion: undefined }));
  assert.match(await fail('status'), /Invalid workspace tools/);
  for (const config of [
    { state: { read: () => ({ schemaVersion: 3, tools: [] }) } },
    { state: { read: () => ({ tools: [] }) }, policy: { allowEmptyTools: true } },
  ]) {
    const app = workspaceCli(t, config);
    assert.deepEqual(JSON.parse(await app.run('--root', '.', 'status')).tools, []);
  }
});

test('module changes respect the host origin, recommendations and passthrough keys', async (t) => {
  const { root, run, fail } = await workspace(t, {
    workspace: { color: 'blue', recommendations: { notes: false }, nodeVersion: '26', extensions: [] },
    policy: {
      allowedRepoOrigins: ['https://example.test'],
      passthroughWorkspaceKeys: ['color'],
      resolveModule: (name) => ({ name, repo: `https://example.test/${name}`, tag: '1.0.0' }),
    },
  });
  await run('modules', 'add', 'notes');
  await run('modules', 'add', 'https://example.test/other.git', '--tag', 'v2.0.0');
  await fail('modules', 'add', 'https://elsewhere.test/other');
  const list = async () => JSON.parse(await run('modules', 'list', '--json'));
  assert.equal((await list())[0].enabled, false);
  assert.equal((await list())[1].tag, 'v2.0.0');
  await run('modules', 'enable', 'notes');
  assert.equal((await list())[0].enabled, true);
  await run('modules', 'disable', 'other');
  assert.equal(JSON.parse(await run('modules', 'budget', '--json'))[0].name, 'notes');
  await run('modules', 'remove', 'notes');
  const doc = JSON.parse(readFileSync(path.join(root, '.agents/workspace.json'), 'utf8'));
  assert.deepEqual(doc.overrides, { other: false });
  assert.deepEqual(doc.recommendations, {});
  assert.equal(doc.color, 'blue');
  assert.equal(doc.nodeVersion, '26');
  assert.deepEqual(doc.extensions, []);
  assert.equal(doc.version, 1);
});

function repository(dir: string) {
  const git = (...args: string[]) =>
    execFileSync('git', [
      '-C',
      dir,
      '-c',
      'user.name=Example',
      '-c',
      'user.email=test@example.test',
      '-c',
      'commit.gpgsign=false',
      ...args,
    ]);
  git('init', '-q');
  git('add', '.');
  git('commit', '-qm', 'Test module');
  git('tag', 'v1.0.0');
  return pathToFileURL(dir).href;
}

test('installed external skills reach the workspace catalog and project copy and symlink bindings', async (t) => {
  const dir = realpathSync(scratch(t));
  const external = path.join(dir, 'library');
  const module = path.join(dir, 'team');
  const checkout = path.join(dir, 'checkout');
  const skill = '---\nname: code-review\ndescription: Check code\n---\nReview changes.';
  put(external, 'skills/code-review/SKILL.md', skill);
  put(
    module,
    'module.json',
    JSON.stringify({
      name: 'team',
      schemaVersion: 3,
      version: '1.0.0',
      minCli: '0.1.0',
      externalSkills: [{ repo: repository(external), ref: 'v1.0.0', path: 'skills', skills: ['code-review'] }],
    }),
  );
  put(module, 'rules/AGENTS.md', 'Review instructions');
  const repo = repository(module);
  put(checkout, 'AGENTS.md', renderModuleDeclaration([{ name: 'team', source: repo, version: 'v1.0.0' }]));
  const policy = { allowedRepoOrigins: ['file:///'], moduleOptions: { storeDir: path.join(dir, 'store') } };
  const { run } = await workspace(t, {
    policy,
    workspace: { modules: [{ name: 'team', repo, tag: 'v1.0.0' }] },
  });
  const inventory = JSON.parse(await run('inventory'));
  assert.equal(inventory.skills.find((item: { name: string }) => item.name === 'code-review').source, 'team');
  assert.match(inventory.rules.at(-1), /rules\/AGENTS.md$/);
  const budget = JSON.parse(await run('modules', 'budget', '--json'));
  assert.deepEqual(budget, [{ name: 'team', skills: 1, bytes: Buffer.byteLength(skill) }]);
  const app = workspaceCli(t, { policy });
  const install = ['install', checkout, '--harness', 'codex', '--binding'];
  const binding = path.join(checkout, '.agents/modules/team');
  const file = path.join(checkout, '.codex/skills/code-review/SKILL.md');
  await app.run(...install, 'symlink', '--dry-run');
  assert(!existsSync(binding) && !existsSync(file));
  await app.run(...install, 'symlink');
  assert(lstatSync(binding).isSymbolicLink());
  assert.match(readFileSync(file, 'utf8'), /Review changes/);
  await app.run(...install, 'copy');
  assert(!existsSync(binding));
  assert.match(readFileSync(file, 'utf8'), /Review changes/);
  await app.fail(...install, 'unknown');
});
