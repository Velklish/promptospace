import { randomUUID } from 'node:crypto';
import { lstatSync, realpathSync, mkdirSync, readFileSync, renameSync, writeFileSync, rmSync } from 'node:fs';
import path from 'node:path';

export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function validName(name: string) {
  if (!/^[a-z][a-z0-9-]*$/.test(name)) throw Error(`Invalid command name: ${name}`);
  return name;
}

/** Check every component below the selected trust boundary before using it. */
export function physical(root: string, relative: string, directory = false, trusted = false) {
  let file = realpathSync(root);
  const parts = relative.split('/');
  for (const [index, part] of parts.entries()) {
    if (!part || part === '.' || part === '..' || /[:\\\0]/.test(part)) throw Error('Invalid path component');
    file = path.join(file, part);
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (!stat) continue;
    const expectDir = directory || index < parts.length - 1;
    if (expectDir ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1)
      throw Error(`Unsafe resource path: ${file}`);
    if (trusted && process.getuid && (stat.uid !== process.getuid() || stat.mode & 0o022))
      throw Error(`Untrusted owner or permissions: ${file}`);
  }
  return file;
}

export function privateDir(home: string, dir: string) {
  const file = physical(home, dir, true, true);
  mkdirSync(file, { recursive: true, mode: 0o700 });
  return file;
}

export function readText(root: string, name: string) {
  const file = physical(root, name);
  return lstatSync(file, { throwIfNoEntry: false }) ? readFileSync(file, 'utf8') : null;
}

export function readJson(root: string, name: string): unknown {
  const text = readText(root, name);
  if (text === null) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    throw Error(`Invalid JSON in ${name}`);
  }
}

export function atomicWrite(file: string, text: string, mode = 0o600) {
  const temporary = file + '.' + randomUUID();
  try {
    writeFileSync(temporary, text, { flag: 'wx', mode, flush: true });
    renameSync(temporary, file);
  } finally {
    rmSync(temporary, { force: true });
  }
}

export const json = (value: unknown) => JSON.stringify(value, null, 2) + '\n';
