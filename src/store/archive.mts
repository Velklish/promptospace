// This entry is also distributed as install.mjs. Keep it independent of the installed CLI.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

export const versionPattern = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-rc\.(?:0|[1-9]\d*))?$/;
export const defaultChannel = 'https://api.github.com/repos/Velklish/promptospace/releases';

export async function fetchBytes(source: string): Promise<Buffer> {
  const url = new URL(source);
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) throw Error('Expected HTTPS');
  const response = await fetch(url, { signal: AbortSignal.timeout(60000) });
  if (!response.ok) throw Error(`Release download failed with HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

export function verifyChecksum(filename: string, bytes: Buffer, sums: string): string {
  const checksum = createHash('sha256').update(bytes).digest('hex');
  const matches = sums.split(/\r?\n/).filter((line) => line.slice(66) === filename);
  if (matches.length !== 1 || ![checksum + '  ' + filename, checksum + ' *' + filename].includes(matches[0])) {
    throw Error(`Invalid SHA256SUMS entry for ${filename}`);
  }
  return checksum;
}

export function extract(directory: string, bytes: Buffer) {
  const archive = path.join(directory, 'release.tgz');
  writeFileSync(archive, bytes, { mode: 0o600, flag: 'wx' });
  const tar = (flags: string) =>
    execFileSync('tar', [flags, archive], {
      cwd: directory,
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
      timeout: 60000,
    });
  const files = tar('-tzf').trimEnd().split('\n');
  if (
    new Set(files).size !== files.length ||
    files.some(
      (file) =>
        !file.startsWith('package/') ||
        /[\\:\r\0]/.test(file) ||
        file.split('/').includes('..') ||
        path.posix.normalize(file) !== file,
    )
  )
    throw Error('Invalid release path');
  if (
    tar('-tvzf')
      .trimEnd()
      .split('\n')
      .some((line) => !/^[-d]/.test(line))
  )
    throw Error('Links and special entries are not supported');
  tar('-xzf');
  return path.join(directory, 'package');
}

export function unpack<T>(
  bytes: Buffer,
  checksum: string,
  name: string,
  version: string,
  use: (root: string) => T,
): T {
  if (createHash('sha256').update(bytes).digest('hex') !== checksum) throw Error('Checksum mismatch');
  if (!versionPattern.test(version)) throw Error('Invalid version');
  const directory = mkdtempSync(path.join(tmpdir(), 'pspace-release-'));
  try {
    const root = extract(directory, bytes);
    const manifest = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
    if (manifest.name !== name || manifest.version !== version) throw Error('Release identity mismatch');
    if (!existsSync(path.join(root, 'production-lock.json'))) throw Error('Missing production lock');
    return use(root);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

async function bootstrap(file?: string) {
  if (Number(process.versions.node.split('.')[0]) < 26) throw Error('Node.js 26 or newer is required');
  let bytes: Buffer;
  let sums: string;
  let filename: string;
  if (file) {
    filename = path.basename(file);
    bytes = readFileSync(file);
    sums = readFileSync(path.join(path.dirname(file), 'SHA256SUMS'), 'utf8');
  } else {
    const latest = JSON.parse((await fetchBytes(defaultChannel + '/latest')).toString());
    const version = String(latest.tag_name).slice(1);
    if (latest.prerelease || latest.draft || !versionPattern.test(version) || version.includes('-'))
      throw Error('Expected a stable release');
    filename = `promptospace-${version}-standalone.tgz`;
    const base = `https://github.com/Velklish/promptospace/releases/download/v${version}/`;
    bytes = await fetchBytes(base + filename);
    sums = (await fetchBytes(base + 'SHA256SUMS')).toString();
  }
  const version = /^promptospace-(.+)-standalone\.tgz$/.exec(filename)?.[1];
  if (!version) throw Error('Expected a standalone archive');
  const checksum = verifyChecksum(filename, bytes, sums);
  unpack(bytes, checksum, 'promptospace', version, (root) => {
    execFileSync(process.execPath, [path.join(root, 'dist/store/install.js'), checksum], { stdio: 'inherit' });
  });
}
if (import.meta.main) await bootstrap(process.argv[2]);
