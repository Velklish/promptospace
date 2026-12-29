import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, linkSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createWorkspaceCli, type HarnessAdapter } from 'promptospace';
import { put, workspace, workspaceCli } from '../../support/fixtures.mts';

test('host sync and diagnostics replace delivery and checks without collecting content', async (t) => {
  const { home, root, run, fail } = workspaceCli(t, {
    state: {
      resolveRoot(cwd, defaultRoot) {
        assert.equal(cwd, home);
        assert.equal(defaultRoot, root);
        return path.join(home, 'alias');
      },
      read(directory) {
        assert.equal(directory, selected);
        return { tools: ['claude'] };
      },
    },
    providers: [{ name: 'unused', collect: () => assert.fail('Unexpected catalog request') }],
    sync: async ({ root, tools }, target) => ({ root, tools, target }),
    diagnose: async ({ root }, smoke) => (smoke ? [`Check ${root}`] : []),
  });
  const selected = path.join(home, 'selected');
  mkdirSync(selected);
  symlinkSync(selected, path.join(home, 'alias'), 'dir');
  assert.deepEqual(JSON.parse(await run('sync')), { root: selected, tools: ['claude'], target: selected });
  assert.deepEqual(JSON.parse(await run('doctor')), { root: selected, checks: 1, issues: [], warnings: [] });
  assert.deepEqual(JSON.parse(await fail('smoke')).issues, [`Check ${selected}`]);
  assert(!existsSync(path.join(selected, '.agents/workspace.json')));
});

test('--root bypasses host discovery for workspace commands and navigation', async (t) => {
  const { home, run } = workspaceCli(t, {
    state: {
      resolveRoot: () => assert.fail('Unexpected root discovery'),
      read: () => ({ tools: ['codex'] }),
    },
    sync: async ({ root }, target) => ({ root, target }),
    diagnose: async () => [],
  });
  const root = path.join(home, 'selected');
  const project = path.join(root, 'external/project');
  const rule = put(project, 'AGENTS.md', 'Project instructions');
  const nested = path.join(project, 'nested');
  mkdirSync(nested);
  execFileSync('git', ['init', '-q', project]);
  const invoke = (...args: string[]) => run('--root', 'selected', ...args);
  assert.deepEqual(JSON.parse(await invoke('sync')), { root, target: root });
  assert.deepEqual(JSON.parse(await invoke('prepare', nested)), { root, target: project });
  for (const command of ['doctor', 'smoke', 'status'])
    assert.equal(JSON.parse(await invoke(command)).root, root);
  assert.ok(JSON.parse(await invoke('inventory')).skills.length);
  assert.ok((await invoke('rules', project)).includes(rule));
  assert.equal(JSON.parse(await invoke('trust'))[0].status, 'applied');
  assert.ok(readFileSync(path.join(home, '.codex/config.toml'), 'utf8').includes(root));
  assert.equal(await invoke('path', 'project', '--no-fresh'), project);
  assert.equal(await invoke('clone', 'external/project'), project);
  assert.equal(JSON.parse(await invoke('fresh', 'external/project')).abs, project);
  assert.equal(await invoke('project-root', project), project);
  assert.equal(JSON.parse(await invoke('doctor-zone'))[0].repo, 'external/project');
  assert(!existsSync(path.join(root, '.agents/workspace.json')));
});

test('host state alone keeps the default root, delivery and diagnostics', async (t) => {
  const { root, run } = workspaceCli(t, { state: { read: () => ({ tools: ['codex'] }) } });
  mkdirSync(root);
  assert.equal(JSON.parse(await run('sync')).root, root);
  assert.ok(existsSync(path.join(root, '.codex/hooks.json')));
  assert.deepEqual(JSON.parse(await run('doctor')).issues, []);
  assert(!existsSync(path.join(root, '.agents/workspace.json')));
});

test('only host state can open a workspace without a marker and it still requires valid tools', async (t) => {
  const { fail } = workspaceCli(t);
  assert.match(await fail('--root', '.', 'status'), /Invalid workspace/);
  for (const tools of [[], ['unknown'], ['codex', 'codex']]) {
    const app = workspaceCli(t, { state: { read: () => ({ tools }) } });
    assert.match(await app.fail('--root', '.', 'status'), /Invalid workspace tools/);
  }
});

test('private workspace keeps sources and memories separate from generated files', async (t) => {
  const { root, run, home } = await workspace(t);
  assert.equal(root, path.join(home, 'Promptospace'));
  execFileSync('git', ['init', '-q', root]);
  put(root, 'memories/context.md', 'local notes');
  put(root, 'skills.local/writer/SKILL.md', '---\nname: writer\ndescription: Write text\n---\nBody');
  put(
    root,
    'subagents.local/reader.yaml',
    'name: reader\ndescription: Read files\nprompt: |\n  Read the file\ntools: [Read]',
  );
  put(
    root,
    'mcp.local.json',
    JSON.stringify({
      mcpServers: { code: { type: 'stdio', command: 'node', env: { KEY: '${MCP_SECRET_API}' } } },
    }),
  );
  put(root, '.env', 'MCP_SECRET_API=local-token\n');
  await run('sync');
  await run('sync');
  assert.match(readFileSync(path.join(root, '.codex/config.toml'), 'utf8'), /promptospace-code/);
  const items = await run('inventory');
  assert.doesNotMatch(items, /local-token/);
  assert.equal(JSON.parse(items).subagents[0].name, 'reader');
  for (const file of ['package.json', 'node_modules', 'package-lock.json', '.npmrc'])
    assert(!existsSync(path.join(root, file)));
  const files = execFileSync('git', ['-C', root, 'ls-files', '--others', '--exclude-standard'], {
    encoding: 'utf8',
  });
  assert.match(files, /memories\/context/);
  assert.match(files, /mcp\.local/);
  assert.doesNotMatch(files, /\.env|\.agents\/|\.codex\//);
});

test('local choices control skill activation and missing variables suppress connections', async (t) => {
  const { root, run } = await workspace(t);
  for (const name of ['sample', 'manual', 'off', 'auto', 'declared']) {
    const policy = name === 'declared' ? 'disable-model-invocation: true\n' : '';
    put(root, `skills.local/${name}/SKILL.md`, `---\nname: ${name}\ndescription: A test\n${policy}---\nTest`);
  }
  put(root, 'skills.local/disabled.json', '["off"]');
  put(root, '.agents/skill-activation.json', '{"auto":"name-only","manual":"explicit-only","declared":"auto"}');
  put(
    root,
    'mcp.local.json',
    JSON.stringify({
      mcpServers: {
        one: { type: 'stdio', command: 'node', args: ['${TOKEN}'] },
        two: { type: 'stdio', command: 'node', enabled: false },
      },
    }),
  );
  const inv: { skills: { name: string; activation: string }[]; mcp: unknown[]; warnings: string[] } =
    JSON.parse(await run('inventory'));
  assert.equal(inv.mcp.length, 0);
  assert.match(inv.warnings[0], /TOKEN/);
  const modes = Object.fromEntries(inv.skills.map(({ name, activation }) => [name, activation]));
  assert.equal(modes.auto, 'name-only');
  assert.equal(modes.manual, 'explicit-only');
  assert.equal(modes.declared, 'explicit-only');
  assert(!modes.off);
  const rules = await run('rules');
  assert.doesNotMatch(rules, /sample\/SKILL.md/);
  await run('sync');
  put(
    root,
    '.agents/disabled-resources.json',
    '[{"kind":"skill","name":"sample"},{"kind":"skill","name":"manual"}]',
  );
  await run('sync');
  assert(!existsSync(path.join(root, '.codex/skills/sample')));
  assert(!existsSync(path.join(root, '.codex/skills/manual')));
});

test('unsafe files, transport shapes and duplicate names stop delivery before writes', async (t) => {
  const { home, root, fail } = await workspace(t);
  const server = { type: 'stdio', command: 'node' };
  for (const mcpServers of [
    { promptobus: server },
    { x: server, 'promptospace-x': server },
    { x: { ...server, args: 1 } },
    { x: { type: 'http', url: 'https://user:password@example.org' } },
    { x: { type: 'http', url: 'https://example.org', headers: { value: 'bad\nline' } } },
    { x: { ...server, env: { KEY: '${missing:-default}' } } },
  ]) {
    put(root, 'mcp.local.json', JSON.stringify({ mcpServers }));
    assert.doesNotMatch(await fail('sync'), /password|bad\nline/);
  }
  put(root, 'mcp.local.json', '{"mcpServers":{}}');
  const source = put(home, 'foreign', '[]');
  linkSync(source, path.join(root, 'skills.local/disabled.json'));
  assert.match(await fail('sync'), /Unsafe/);
  symlinkSync(source, path.join(root, '.agents/disabled-resources.json'));
  assert.match(await fail('sync'), /Unsafe/);
  assert(!existsSync(path.join(root, '.codex/skills')));
});

test('prepare locates the actual Git checkout and rolls back a failed participant', async (t) => {
  const { home, root, run } = await workspace(t);
  const project = path.join(root, 'sandbox/example');
  put(project, 'AGENTS.md', 'Project instructions');
  put(project, 'nested/readme', 'nested');
  execFileSync('git', ['init', '-q', project]);
  assert.equal(await run('project-root', path.join(project, 'nested')), project);
  assert.match(await run('rules', project), /example\/AGENTS.md/);
  const calls: string[] = [];
  const cli = createWorkspaceCli({
    home,
    participant: () => ({
      prepare() {
        calls.push('prepare');
      },
      commit() {
        throw Error('Refused');
      },
      rollback() {
        calls.push('rollback');
      },
    }),
  });
  assert.equal(await cli.run(['prepare', project], { cwd: root, err: () => {} }), 1);
  assert.deepEqual(calls, ['prepare', 'rollback']);
  assert(!existsSync(path.join(project, '.codex/hooks.json')));
  await run('prepare', project);
  assert(existsSync(path.join(project, '.codex/hooks.json')));
  assert.equal(readFileSync(path.join(project, 'AGENTS.md'), 'utf8'), 'Project instructions');
});

const adapter: HarnessAdapter = {
  descriptor: {
    target: 'editor',
    skillsDir: '.editor/skills',
    agentsDir: '.editor/agents',
    configPath: '.editor/mcp.json',
    ext: 'md',
    mcpMerge: false,
    preservesServerSettings: false,
    reportsInvalidTimeout: false,
    acceptsMcpReference: false,
    agentResets: false,
  },
  load: () => ({
    renderAgent: (agent) => String(agent.prompt),
    renderMcp: (servers) => ({
      file: { path: '.editor/mcp.json', content: JSON.stringify(servers) },
      empty: !Object.keys(servers).length,
    }),
  }),
};

test('provider content, checks, machine trust, and custom harness receive explicit inputs', async (t) => {
  let authorized = false;
  const { root, run, home } = await workspace(t, {
    tools: ['editor', 'codex'],
    adapters: [adapter],
    providers: [
      {
        name: 'team',
        collect: ({ root }) => ({
          skills: path.join(root, 'team'),
          requiredSkills: ['shared'],
          rules: [path.join(root, 'rule.md')],
          guides: ['guide.md'],
          templates: ['template.md'],
          mcp: [{ name: 'docs', definition: { type: 'stdio', command: 'node' } }],
          writeTools: { docs: ['edit'] },
          machineHooks: [{ agent: 'codex', owner: 'notify', event: 'Stop', args: ['status'] }],
        }),
      },
    ],
    policy: {
      machineHooksTrustPolicy: {
        withLock: (_home, work) => work(),
        authorize(_home, mod) {
          authorized = mod.name === 'team' && mod.machineHooks[0].command.includes('.agents/bin/promptospace');
          return authorized;
        },
      },
      doctorChecks: [() => []],
      smokeChecks: [() => []],
      mcpPolicy: { validateWriteTools: (tools) => assert.deepEqual(tools.docs.write, ['edit']) },
    },
  });
  put(root, 'rule.md', 'Read first');
  put(root, 'team/shared/SKILL.md', '---\nname: shared\ndescription: A shared skill\n---\nBody');
  put(root, '.agents/disabled-resources.json', '[{"kind":"skill","name":"shared"}]');
  const inventory = JSON.parse(await run('inventory'));
  assert.deepEqual(inventory.guides, ['guide.md']);
  assert.deepEqual(inventory.templates, ['template.md']);
  await run('sync');
  assert(authorized);
  assert(existsSync(path.join(home, '.codex/hooks.json')));
  assert(existsSync(path.join(root, '.editor/skills/shared/SKILL.md')));
  assert.equal(JSON.parse(await run('doctor')).checks, 1);
  assert.equal(JSON.parse(await run('smoke')).checks, 1);
});

test('a concurrent preference edit invalidates the plan', async (t) => {
  const { root, fail } = await workspace(t, {
    providers: [
      {
        name: 'concurrent',
        collect({ root }) {
          writeFileSync(path.join(root, '.env'), 'TOKEN=changed');
          return {};
        },
      },
    ],
  });
  assert.match(await fail('sync'), /changed during planning/);
  assert(!existsSync(path.join(root, '.codex/hooks.json')));
});

test('doctor reports changed files and missing callbacks without repairing them', async (t) => {
  const { root, run, fail } = await workspace(t);
  put(root, 'skills.local/writer/SKILL.md', '---\nname: writer\ndescription: Write text\n---\nBody');
  await run('sync');
  assert.deepEqual(JSON.parse(await run('doctor')).issues, []);
  const file = put(root, '.codex/skills/writer/SKILL.md', 'personal change');
  const hooks = put(root, '.codex/hooks.json', '{"hooks":{}}');
  const { issues }: { issues: string[] } = JSON.parse(await fail('doctor'));
  assert(issues.some((issue) => issue.includes('writer/SKILL.md')));
  assert(issues.some((issue) => issue.includes('codex hooks')));
  assert.equal(readFileSync(file, 'utf8'), 'personal change');
  assert.equal(readFileSync(hooks, 'utf8'), '{"hooks":{}}');
});

test('trust is explicit, scoped to the selected home, and idempotent', async (t) => {
  const { root, home, run } = await workspace(t);
  const config = path.join(home, '.codex/config.toml');
  await run('sync');
  assert(!existsSync(config));
  const [first] = JSON.parse(await run('trust'));
  assert.equal(first.status, 'applied');
  assert.equal(first.file, config);
  assert(readFileSync(config, 'utf8').includes(root));
  const [second] = JSON.parse(await run('trust'));
  assert.equal(second.status, 'already');
});
