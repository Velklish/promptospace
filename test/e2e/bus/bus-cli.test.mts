import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { addrDir, newTaskIdentity, openEngine, ORCHESTRATOR, roleOf } from 'promptobus';
import { PACKAGE_VERSION } from 'promptobus/integration';
import { COMMANDS } from 'promptobus/cli';
import { put, workspace } from '../../support/fixtures.mts';

const bin = path.resolve('bin/promptospace.js');

function invoke({ home, root }: { home: string; root: string }, args: string[], expected = 0) {
  const result = spawnSync(process.execPath, [bin, 'promptobus', ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { HOME: home, TMPDIR: home, PATH: path.dirname(process.execPath) },
    timeout: 10000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, expected, result.stdout + result.stderr);
  return expected ? result.stderr : result.stdout;
}

test('the installed command surface reports upstream flags and unknown commands', async (t) => {
  const space = await workspace(t);
  const unknown = invoke(space, ['unknown-command'], 1);
  assert(unknown.includes(COMMANDS.join(', ')));
  assert.match(unknown, /unknown command "unknown-command"/);
  const option = invoke(space, ['lease', '--unexpected-option'], 1);
  assert.match(option, /Unknown option/);
  assert.match(option, /known flags/);
  assert.doesNotMatch(unknown + option, /at file:/);
});

test('project hooks stay under sync even with a repeated command name', async (t) => {
  const space = await workspace(t);
  for (const command of ['install', 'uninstall']) {
    for (const prefix of [[], ['promptospace promptobus']]) {
      const result = invoke(space, [...prefix, command, '--harnesses', 'codex'], 1);
      assert.match(result, /Use workspace sync/);
    }
  }
  assert(!existsSync(path.join(space.root, '.codex/hooks.json')));
});

test('model previews honor the workspace policy without probing or changing the cached inventory', async (t) => {
  const space = await workspace(t);
  const checkedAt = new Date().toISOString();
  const codex = {
    state: 'available',
    checkedAt,
    source: 'probe',
    models: [{ model: 'primary', isDefault: true }, { model: 'secondary' }],
    windows: [],
  };
  const inventory = JSON.stringify({ schemaVersion: 2, takenAt: checkedAt, harnesses: { codex } });
  const cache = put(space.home, '.promptobus/model-routing/cache.json', inventory);
  const policy = { schemaVersion: 2, account: { codex: { covered: ['primary', 'secondary'] } } };
  const overlay = '.promptobus/model-routing.json';
  put(space.root, overlay, JSON.stringify(policy));
  const preview = () =>
    JSON.parse(invoke(space, ['models', '--no-probe', '--json', '--prefer', 'speed', '--complexity', 'low']));
  const first = preview();
  assert.equal(first.chosen?.harness, 'codex');
  const secondary = first.candidates.find((row: { model: string }) => row.model === 'secondary');
  assert.equal(secondary.excluded, null);
  const deny = { byRole: { worker: { tuples: [secondary.tupleId] } } };
  put(space.root, overlay, JSON.stringify({ ...policy, deny }));
  invoke(space, ['models', 'validate']);
  invoke(space, ['models', 'history', '--no-probe']);
  const next = preview();
  assert.equal(next.chosen?.model, 'primary');
  assert.equal(
    next.candidates.find((row: { model: string }) => row.model === 'secondary').excluded,
    'policy workspace',
  );
  assert.equal(readFileSync(cache, 'utf8'), inventory);
});

function participant(address: string) {
  return {
    id: addrDir(address),
    role: roleOf(address),
    mode: 'attached' as const,
    harness: 'codex',
    sessionRef: null,
    metadata: { address },
    capabilities: null,
  };
}

test('status and history share the workspace store and leave task facts unchanged', async (t) => {
  const space = await workspace(t);
  const engine = openEngine({ root: space.root, policy: () => ({ allow: true }), cli: PACKAGE_VERSION });
  const { id } = newTaskIdentity('fixture');
  const owner = participant(ORCHESTRATOR);
  const worker = participant('worker:example');
  engine.createTask({ id, title: 'Summarize changes', owner });
  engine.addParticipant(id, worker);
  const body = 'Which files changed?';
  engine.sendSync(id, { from: owner.id, to: [worker.id], type: 'question', body });
  assert.equal(engine.read(id, worker.id).messages.length, 1);
  engine.closeTask(id);
  const before = engine.facts(id);
  const status = invoke(space, ['status', '--task', id]);
  assert.match(status, /Summarize changes.*done/);
  assert.match(status, /worker:example/);
  assert(invoke(space, ['history', '--task', id, '--all']).includes(body));
  assert.deepEqual(engine.facts(id), before);
  const other = await workspace(t);
  assert(!invoke(other, ['history', '--all']).includes(body));
});
