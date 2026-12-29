import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { create } from 'tar';
import { createWorkspaceCli } from 'promptospace';
import { unpack, verifyChecksum } from '../../../dist/store/archive.mjs';
import { current, install, rollback } from '../../../dist/store/install.js';
import { put, scratch } from '../../support/fixtures.mts';

const name = 'promptospace';
const digest = (text: string | Buffer) => createHash('sha256').update(text).digest('hex');
function source(home: string, version: string) {
  const root = path.join(home, 'build', version);
  const pkg = { name, version };
  put(root, 'package.json', JSON.stringify(pkg));
  put(root, 'production-lock.json', JSON.stringify({ ...pkg, lockfileVersion: 3, packages: { '': pkg } }));
  put(root, 'bin/promptospace.js', 'console.log("active")');
  return root;
}

test('reinstall preserves the rollback target and refuses changed versions', (t) => {
  const home = realpathSync(scratch(t));
  const select = (v: string) => install(home, name, source(home, v), digest(v));
  select('1.0.0');
  select('1.0.1');
  const before = current(home, name);
  assert.deepEqual(select('1.0.1'), before);
  assert.equal(rollback(home, name).version, '1.0.0');
  const installed = path.join(home, '.agents/cli/promptospace/1.0.1/bin/promptospace.js');
  writeFileSync(installed, 'changed');
  assert.throws(() => rollback(home, name), /changed/);
  assert.throws(() => select('1.0.1'), /Different contents/);
  assert.equal(current(home, name)?.version, '1.0.0');
  assert.equal(readFileSync(installed, 'utf8'), 'changed');
});

test('exclusive publication and physical pointer checks fail closed', (t) => {
  const home = realpathSync(scratch(t));
  const root = path.join(home, '.agents/cli', name);
  mkdirSync(path.join(root, '.installing'), { recursive: true });
  assert.throws(() => install(home, name, source(home, '1.0.0'), digest('test')), /EEXIST/);
  assert(!existsSync(path.join(root, 'current.json')));
  const file = put(home, 'foreign', '{}');
  symlinkSync(file, path.join(root, 'current.json'));
  assert.throws(() => current(home, name), /Unsafe/);
  assert.equal(readFileSync(file, 'utf8'), '{}');
});

test('the installer rejects duplicate checksum entries, changed bytes and links', (t) => {
  const cwd = scratch(t);
  const origin = put(cwd, 'outside', 'private');
  mkdirSync(path.join(cwd, 'package'));
  symlinkSync(origin, path.join(cwd, 'package/link'));
  const file = path.join(cwd, 'example.tgz');
  create({ cwd, file, gzip: true, sync: true }, ['package']);
  const bytes = readFileSync(file);
  const line = digest(bytes) + '  example.tgz\n';
  assert.throws(() => verifyChecksum('example.tgz', bytes, line + line));
  assert.throws(() => verifyChecksum('example.tgz', Buffer.from('bad'), line));
  assert.throws(() => unpack(bytes, digest(bytes), name, '1.0.0', assert.fail), /Links/);
  assert.equal(readFileSync(origin, 'utf8'), 'private');
});

test('the update policy receives an exact candidate only after an explicit selection', async (t) => {
  const home = realpathSync(scratch(t));
  const version = '1.2.0';
  install(home, name, source(home, version), digest(version));
  const requests: [string, string | undefined][] = [];
  const cli = createWorkspaceCli({
    home,
    policy: {
      async updateChannel(dist, requested) {
        requests.push([dist, requested]);
        return [
          { version, prerelease: false, archive: 'unused', checksums: 'unused' },
          { version: '1.2.1', prerelease: true, archive: 'unused', checksums: 'unused' },
        ];
      },
    },
  });
  const io = { out: () => {}, err: () => {} };
  assert.equal(await cli.run(['update'], io), 0);
  assert.equal(await cli.run(['update', '--version', '1.2.1-rc.1'], io), 1);
  assert.equal(await cli.run(['update', '--version', '../bad'], io), 1);
  assert.deepEqual(requests, [
    [name, undefined],
    [name, '1.2.1-rc.1'],
  ]);
  assert.equal(current(home, name)?.version, version);
});
