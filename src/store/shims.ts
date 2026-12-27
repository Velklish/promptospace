import { execFileSync } from 'node:child_process';
import { existsSync, statSync, realpathSync, renameSync, symlinkSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { atomicWrite, privateDir, readText, validName } from './files.js';

export function shimPath(home: string, name: string) {
  return path.join(home, '.agents', 'bin', validName(name) + (process.platform === 'win32' ? '.cmd' : ''));
}

export function nodePath(home: string) {
  return path.join(home, '.agents', 'node', process.platform === 'win32' ? 'runtime/node.exe' : 'node');
}

function linkRuntime(home: string) {
  privateDir(home, '.agents/node');
  const node = nodePath(home);
  const selected = realpathSync(process.execPath);
  if (existsSync(node) && realpathSync(node) === selected) return;
  if (process.platform === 'win32') {
    // Directory junctions do not require permission to create symbolic links to files.
    const junction = path.dirname(node);
    if (existsSync(junction)) throw Error('A different Windows runtime is already configured');
    symlinkSync(path.dirname(selected), junction, 'junction');
    return;
  }
  const temporary = node + '.' + randomUUID();
  try {
    symlinkSync(selected, temporary, 'file');
    renameSync(temporary, node);
  } finally {
    rmSync(temporary, { force: true });
  }
}

function addPath(home: string, bin: string) {
  if (process.platform === 'win32') {
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `
      $current = [Environment]::GetEnvironmentVariable('Path', 'User')
      if (($current -split ';') -notcontains $env:PSPACE_BIN) {
        [Environment]::SetEnvironmentVariable('Path', "$env:PSPACE_BIN;$current", 'User')
      }`,
      ],
      { env: { ...process.env, PSPACE_BIN: bin } },
    );
    return;
  }
  const line = 'export PATH="$HOME/.agents/bin:$PATH"';
  for (const file of ['.zshenv', '.bashrc']) {
    const prior = readText(home, file) ?? '';
    if (!prior.split('\n').includes(line))
      atomicWrite(
        path.join(home, file),
        prior + (prior && !prior.endsWith('\n') ? '\n' : '') + line + '\n',
        (statSync(path.join(home, file), { throwIfNoEntry: false })?.mode ?? 0o600) & 0o777,
      );
  }
}

export function installShims(home: string, name: string) {
  const bin = privateDir(home, '.agents/bin');
  linkRuntime(home);
  const launcher = `const fs = require('node:fs');
const path = require('node:path');
const store = path.resolve(__dirname, '../cli/${validName(name)}');
const { version } = JSON.parse(fs.readFileSync(path.join(store, 'current.json'), 'utf8'));
if (!/^\\d+\\.\\d+\\.\\d+(-rc\\.\\d+)?$/.test(version)) throw Error('Invalid active version');
const entry = path.join(store, version, 'bin/${name}.js');
process.argv[1] = entry;
import(require('node:url').pathToFileURL(entry).href);
`;
  atomicWrite(path.join(bin, name + '.cjs'), launcher);
  for (const alias of name === 'promptospace' ? [name, 'pspace'] : [name]) {
    const wrapper =
      process.platform === 'win32'
        ? `@echo off\r\n"%~dp0..\\node\\runtime\\node.exe" "%~dp0${name}.cjs" %*\r\n`
        : `#!/bin/sh\nexec "$HOME/.agents/node/node" "$HOME/.agents/bin/${name}.cjs" "$@"\n`;
    atomicWrite(shimPath(home, alias), wrapper, 0o755);
  }
  addPath(home, bin);
}
