import type { TestContext } from 'node:test';
import type { WorkspaceCliConfig } from 'promptospace';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
export function scratch(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'resource-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
export function put(root: string, rel: string, text: string | Buffer) {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}
import assert from 'node:assert/strict';
import { createWorkspaceCli } from 'promptospace';

export function workspaceCli(t: TestContext, config: WorkspaceCliConfig = {}) {
  const home = fs.realpathSync(scratch(t));
  const root = path.join(home, 'Promptospace');
  const cli = createWorkspaceCli({ home, ...config });
  const invoke =
    (expected: number) =>
    async (...args: string[]) => {
      const lines: string[] = [];
      const output = (line: string) => lines.push(line);
      const cwd = fs.existsSync(path.join(root, '.agents/workspace.json')) ? root : home;
      const code = await cli.run(args, { cwd, out: output, err: output });
      assert.equal(code, expected, lines.join('\n'));
      return lines.join('\n');
    };
  return { root, home, run: invoke(0), fail: invoke(1), cli };
}

export async function workspace(t: TestContext, config: WorkspaceCliConfig = {}) {
  const app = workspaceCli(t, config);
  await app.run('init');
  return app;
}
