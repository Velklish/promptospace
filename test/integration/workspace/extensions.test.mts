import assert from 'node:assert/strict';
import { chmodSync, existsSync, linkSync, mkdirSync, symlinkSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createWorkspaceCli } from 'promptospace';
import { put, workspace } from '../../support/fixtures.mts';

async function extensions(t: test.TestContext) {
  const { home, root, cli } = await workspace(t);
  const marker = path.join(home, 'loaded');
  const installRoot = path.join(home, 'extensions');
  const entry = put(
    installRoot,
    'extra/main.mjs',
    `
    import { writeFileSync } from 'node:fs';

    writeFileSync(${JSON.stringify(marker)}, 'loaded');
    export default {
      apiVersion: 1,
      commands: {
        greet({ args, out }) {
          out('Hello ' + args[0]);
          return 0;
        },
      },
      validators: {
        greeting(value) {
          if (typeof value !== 'string') throw Error('Invalid greeting');
        },
      },
      doctorChecks: [() => ['Check the extension']],
    };
  `,
  );
  const metadata = (overrides = {}, name = 'extra') =>
    put(
      installRoot,
      name + '/package.json',
      JSON.stringify({
        name,
        promptospace: { apiVersion: 1, commands: ['greet'], entry: 'main.mjs', ...overrides },
      }),
    );
  metadata();
  const invoke = async (args: string[], code: number, options = {}) => {
    const app = createWorkspaceCli({
      home,
      extensions: { installRoot, confirmedRoot: installRoot, packages: ['extra'], ...options },
    });
    const lines: string[] = [];
    const output = (line: string) => lines.push(line);
    assert.equal(await app.run(args, { cwd: root, out: output, err: output }), code, lines.join('\n'));
    return lines.join('\n');
  };
  return { home, root, entry, installRoot, metadata, invoke, marker, cli };
}

test('explicit installation enables only declared commands, validators and checks', async (t) => {
  const { cli, marker, root, invoke } = await extensions(t);
  assert.equal(await cli.run(['greet'], { cwd: root, err: () => {} }), 1);
  assert(!existsSync(marker));
  assert.equal(await invoke(['greet', 'Ada'], 0), 'Hello Ada');
  assert.match(await invoke(['doctor'], 1), /Check the extension/);
  put(
    root,
    '.agents/workspace.json',
    '{"distribution":"promptospace","version":1,"tools":["codex"],"greeting":3}',
  );
  assert.match(await invoke(['inventory'], 1), /Invalid greeting/);
});

test('metadata and all reserved command names are checked before any import', async (t) => {
  const { cli, marker, metadata, invoke } = await extensions(t);
  for (const command of cli.reservedCommands) {
    metadata({ commands: [command] });
    assert.match(await invoke(['help'], 1), /Reserved command/);
  }
  for (const invalid of [
    { apiVersion: 2 },
    { entry: '../side.js' },
    { commands: null },
    { entry: '/file.mjs' },
  ]) {
    metadata(invalid);
    await invoke(['help'], 1);
  }
  metadata();
  metadata({ commands: ['greet'] }, 'late');
  assert.match(await invoke(['help'], 1, { packages: ['extra', 'late'] }), /Reserved command/);
  assert(!existsSync(marker));
});

test('unconfirmed roots, symlinks, hardlinks and writable entries cannot opt in', async (t) => {
  const { home, installRoot, entry, marker, invoke } = await extensions(t);
  assert.match(await invoke(['help'], 1, { confirmedRoot: home }), /Unconfirmed/);
  const alias = path.join(home, 'alias');
  symlinkSync(installRoot, alias, 'dir');
  await invoke(['help'], 1, { installRoot: alias });
  const folder = path.join(home, 'outside');
  mkdirSync(folder);
  const second = path.join(folder, 'foreign.mjs');
  linkSync(entry, second);
  await invoke(['help'], 1);
  unlinkSync(entry);
  symlinkSync(second, entry);
  await invoke(['help'], 1);
  unlinkSync(entry);
  linkSync(second, entry);
  unlinkSync(second);
  if (process.getuid) {
    chmodSync(entry, 0o666);
    await invoke(['help'], 1);
  }
  assert(!existsSync(marker));
});
