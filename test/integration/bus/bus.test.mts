import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import type { HostParticipantContextTask } from 'promptobus/host';
import { selectParticipantContext } from 'promptobus/participant-context';
import { PACKAGE_VERSION } from 'promptobus/integration';
import type { BusPolicy } from 'promptospace';
import { createBusHost } from '../../../dist/bus/host.js';
import { collect } from '../../../dist/inventory/catalog.js';
import { workspace, put } from '../../support/fixtures.mts';

async function bus(t: test.TestContext) {
  const { home, root, run, fail } = await workspace(t);
  const context = { home, root, cli: 'promptospace', tools: ['codex'] };
  for (const name of ['sample', 'local'])
    put(root, `skills.local/${name}/SKILL.md`, `---\nname: ${name}\ndescription: Test\n---\nBody`);
  put(root, 'mcp.local.json', '{"mcpServers":{"personal":{"type":"stdio","command":"node"}}}');
  const catalog = await collect(context, {
    providers: [
      {
        name: 'team',
        collect: () => ({
          mcp: [{ name: 'public', definition: { type: 'stdio', command: 'node' } }],
          writeTools: { public: ['write', 'delete'] },
        }),
      },
    ],
  });
  const host = createBusHost(context, catalog, { root, routeHost: () => ({ zone: 'repos' }) });
  return { host, home, root, run, fail };
}

test('the hosted CLI delegates to the pinned bus and keeps guard commands stable', async (t) => {
  const { root, home, run, fail } = await bus(t);
  assert.equal(await run('promptobus', '--version'), 'promptospace promptobus ' + PACKAGE_VERSION);
  assert.match(await run('promptobus', 'help'), /promptospace promptobus/);
  assert.match(await fail('promptobus', 'install'), /sync/);
  await run('sync');
  const settings = JSON.parse(readFileSync(path.join(root, '.codex/hooks.json'), 'utf8'));
  for (const event of ['SessionStart', 'Stop']) {
    assert.equal(settings.hooks[event].length, 1);
    assert.equal(
      settings.hooks[event][0].hooks[0].command,
      `"${home}/.agents/bin/promptospace" "promptobus" guard`,
    );
  }
});

test('Cursor and Grok keep provider hooks without installing retired Cursor guards', async (t) => {
  for (const tool of ['cursor', 'grok']) {
    const { root, home, run } = await workspace(t, {
      tools: [tool],
      providers: [
        {
          name: 'team',
          collect: () => ({
            hooks: { cursor: [{ owner: 'team', event: 'sessionStart', args: ['status'] }] },
          }),
        },
      ],
    });
    await run('sync');
    const settings = JSON.parse(readFileSync(path.join(root, '.cursor/hooks.json'), 'utf8'));
    assert.deepEqual(settings.hooks, {
      sessionStart: [{ command: `"${home}/.agents/bin/promptospace" status` }],
    });
  }
});

test('bus resolves through workspace host routing and scopes participant tools', async (t) => {
  const { host, root } = await bus(t);
  assert.equal(host.workspaceRoot(), root);
  assert.equal(host.promptobusHome(), path.join(root, '.promptobus'));
  assert.equal(
    (await host.resolveRepo('https://code.test/group/repo.git')).abs,
    path.join(root, 'repos/group/repo'),
  );
  assert.equal(host.repoAbsPath('group/repo'), path.join(root, 'repos/group/repo'));
  assert.deepEqual(host.declaredTools(), ['codex']);
  assert.deepEqual(Object.keys(host.participantServers(root, { audience: 'worker' }).servers), [
    'public',
    'personal',
  ]);
  assert.deepEqual(host.participantServers(root, { audience: 'control' }).external, ['personal']);
  assert.deepEqual(
    host.participantDenyTools!('reviewer').tools.map(({ tool }) => tool),
    ['write', 'delete'],
  );
  assert.deepEqual(host.busArgv(['status']).slice(1), ['promptobus', 'status']);
});

test('selected context respects task purpose, explicit dependencies and resource boundaries', async (t) => {
  const { host, root } = await bus(t);
  const select = (
    purpose: HostParticipantContextTask['purpose'],
    context?: HostParticipantContextTask['context'],
  ) => {
    const selection = selectParticipantContext(host, {
      root,
      role: 'worker',
      task: { id: 'example', purpose, context },
    });
    assert(selection);
    return selection;
  };
  for (const purpose of ['technical', 'user-facing', 'author-voice'] as const) {
    const { rules } = select(purpose);
    assert.ok(rules.length);
    assert.ok(rules.every(({ path }) => !path.includes('skills.local')));
    const context = { skills: [{ name: 'sample', reason: 'Requested' }], resources: [] };
    assert.equal(select(purpose, context).skills[0].name, 'sample');
  }
  assert.equal(
    select('technical', { skills: [{ name: 'local', reason: 'Requested' }], resources: [] }).skills[0].name,
    'local',
  );
  assert.throws(() =>
    select('technical', { skills: [{ name: 'missing', reason: 'Requested' }], resources: [] }),
  );
  assert.throws(() =>
    select('technical', { skills: [], resources: [{ path: path.join(root, '.env'), reason: 'Requested' }] }),
  );
  assert.throws(() =>
    select('technical', {
      skills: [{ name: 'local', reason: 'Requested', requires: [{ kind: 'skill', name: 'sample' }] }],
      resources: [],
    }),
  );
});

async function reviewHosts(t: test.TestContext) {
  const { home, root } = await workspace(t);
  const context = { home, root, cli: 'promptospace', tools: ['codex'] };
  const personal = put(root, 'personal-voice.md', 'Personal');
  for (const name of ['personal-voice', 'code-review'])
    put(root, `skills.local/${name}/SKILL.md`, `---\nname: ${name}\ndescription: Test\n---\nBody`);
  const catalog = await collect(context, {
    providers: [
      {
        name: 'team',
        collect: () => ({
          rules: [personal],
          mcp: [{ name: 'team-memory', definition: { type: 'stdio', command: 'node' } }],
        }),
      },
    ],
  });
  const policy: BusPolicy = {
    mandatoryReviewSkill: () => 'code-review',
    excludeRule: (file, { task }) => task.purpose === 'technical' && file === personal,
    excludeSkill: (name, { task }) => task.purpose === 'technical' && name === 'personal-voice',
    memorySection: (tool) => tool('team-memory', 'read'),
    requireCompleteReviewerWriteTools: true,
  };
  const makeHost = (writeTools: typeof catalog.writeTools) =>
    createBusHost(
      context,
      { ...catalog, writeTools },
      { root, routeHost: () => ({ zone: 'repos' }) },
      undefined,
      policy,
    );
  const incomplete = makeHost({});
  const host = makeHost({ 'team-memory': { source: 'team', write: ['save'] } });
  return { incomplete, host, root, personal };
}

test('technical reviewers receive the required skill and approved memory but no personal context', async (t) => {
  const { incomplete, host, root, personal } = await reviewHosts(t);
  const task = { id: 'sample', purpose: 'technical' as const };
  const select = (bus: typeof host) => selectParticipantContext(bus, { root, role: 'reviewer', task });
  assert.throws(() => select(incomplete), /Incomplete reviewer/);
  assert.throws(() => incomplete.participantDenyTools!('reviewer'), /Incomplete reviewer/);
  assert.equal(
    host.memorySection((server, tool) => `${server}.${tool}`),
    'team-memory.read',
  );
  const selected = select(host);
  assert.deepEqual(
    selected?.skills.map((s) => s.name),
    ['code-review'],
  );
  assert(!selected?.rules.some((rule) => rule.path === personal));
  const request = { skills: [{ name: 'personal-voice', reason: 'Requested' }], resources: [] };
  assert.throws(
    () => selectParticipantContext(host, { root, role: 'worker', task: { ...task, context: request } }),
    /Excluded skill/,
  );
  const authored = selectParticipantContext(host, {
    root,
    role: 'worker',
    task: { ...task, purpose: 'author-voice', context: request },
  });
  assert.equal(authored?.skills[0].name, 'personal-voice');
  assert(authored?.rules.some((rule) => rule.path === personal));
});

test('embedded hosts keep routing and harness state inside the selected home', async (t) => {
  const { host, home, root } = await bus(t);
  const routing = host.routingPaths();
  assert.equal(routing.cacheFile, path.join(home, '.promptobus/model-routing/cache.json'));
  assert.equal(routing.overlays[0].path, path.join(home, '.promptobus/model-routing.json'));
  assert.equal(routing.overlays[1].path, path.join(root, '.promptobus/model-routing.json'));
  assert.equal(routing.overlays[1].writable, true);
  assert.equal(host.harnessStateHome('codex'), path.join(home, '.promptobus/codex'));
});
