import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { selectParticipantContext } from 'promptobus/participant-context';
import { PACKAGE_VERSION } from 'promptobus/integration';
import { createBusHost } from '../dist/bus/host.js';
import { collect } from '../dist/inventory/catalog.js';
import { workspace, put } from './fixtures.mjs';

async function bus(t) {
  const { home, root, run, fail } = await workspace(t);
  const context = { home, root, cli: 'promptospace', tools: ['codex'] };
  for (const name of ['my-voice', 'local'])
    put(root, `skills.local/${name}/SKILL.md`, `---\nname: ${name}\ndescription: Test\n---\nBody`);
  put(root, 'skills.local/my-voice/AUTHOR-VOICE.md', 'Drafts only');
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
  const settings = JSON.parse(readFileSync(path.join(root, '.codex/hooks.json')));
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
    const settings = JSON.parse(readFileSync(path.join(root, '.cursor/hooks.json')));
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
    host.participantDenyTools().tools.map(({ tool }) => tool),
    ['write', 'delete'],
  );
  assert.deepEqual(host.busArgv(['status']).slice(1), ['promptobus', 'status']);
});

test('selected context respects task purpose, explicit dependencies and resource boundaries', async (t) => {
  const { host, root } = await bus(t);
  const select = (purpose, context) =>
    selectParticipantContext(host, { root, role: 'worker', task: { id: 'example', purpose, context } });
  const paths = (purpose) =>
    select(purpose)
      .rules.map(({ path }) => path)
      .join('\n');
  assert.doesNotMatch(paths('technical'), /my-voice/);
  assert.match(paths('user-facing'), /my-voice\/SKILL/);
  assert.doesNotMatch(paths('user-facing'), /AUTHOR-VOICE/);
  assert.match(paths('author-voice'), /AUTHOR-VOICE/);
  assert.equal(
    select('technical', { skills: [{ name: 'local', reason: 'Requested' }], resources: [] }).skills[0].name,
    'local',
  );
  assert.throws(() =>
    select('technical', { skills: [{ name: 'my-voice', reason: 'Requested' }], resources: [] }),
  );
  assert.throws(() =>
    select('technical', { skills: [], resources: [{ path: path.join(root, '.env'), reason: 'Requested' }] }),
  );
  assert.throws(() =>
    select('technical', {
      skills: [{ name: 'local', reason: 'Requested', requires: [{ kind: 'skill', name: 'my-voice' }] }],
      resources: [],
    }),
  );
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
