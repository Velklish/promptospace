#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { enterEntrypoint, supportsNode } from '../dist/runtime.js';
import { nodePath } from '../dist/store/shims.js';

const args = process.argv.slice(2);
const managed = nodePath(homedir());
const target = {
  node: existsSync(managed) ? managed : process.execPath,
  entrypoint: fileURLToPath(import.meta.url),
};
if (await enterEntrypoint(target, args, { replaceProcess: true })) {
  if (!supportsNode(process.versions.node, 26)) throw Error('Node.js 26 or newer is required');
  const { createWorkspaceCli } = await import('../dist/index.js');
  const standalone = path.resolve(import.meta.dirname, '..');
  process.env.PROMPTOSPACE_ROOT = standalone;
  process.exitCode = await createWorkspaceCli().run(args);
}
