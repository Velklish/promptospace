import assert from 'node:assert/strict';
import fs, {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';
import { gitCloneSha } from 'promptospace/navigation';
import { repoHead } from '../../../dist/navigation/process.js';
import { config, fixture, git, posix, seed, stubGit } from './fixture.mts';

test('SHA clone restores the parent timestamp when a later mkdir fails before Git starts', posix, (t) => {
  const root = fixture(t);
  const source = seed(path.join(root, 'source'));
  const pinned = repoHead(source);
  assert(pinned);
  const dest = path.join(root, 'empty');
  const locked = path.join(root, 'locked');
  mkdirSync(dest);
  mkdirSync(locked);
  const time = new Date('2001-02-03T04:05:06.125Z');
  utimesSync(dest, time, time);
  const before = statSync(dest, { bigint: true });
  const stub = stubGit(t, root, '');
  const mkdir = fs.mkdirSync;
  let denied = 0;
  fs.mkdirSync = (dir, options) => {
    if (
      typeof dir === 'string' &&
      path.basename(dir) === 'missing' &&
      fs.realpathSync.native(path.dirname(dir)) === locked
    ) {
      assert.equal(existsSync(path.join(dest, 'new')), true);
      denied++;
      throw Object.assign(new Error('EACCES: fixture mkdir denied'), { code: 'EACCES' });
    }
    return mkdir(dir, options);
  };
  syncBuiltinESMExports();
  t.after(() => {
    fs.mkdirSync = mkdir;
    syncBuiltinESMExports();
  });

  const failure = gitCloneSha(source, `${dest}/new/../../locked/missing/../../empty`, pinned);
  assert.equal(failure.ok, false);
  assert.equal(failure.reason, 'git');
  assert.match(failure.err, /EACCES: fixture mkdir denied/);
  assert.equal(denied, 1);
  assert.deepEqual(stub.calls(), []);
  assert.deepEqual(readdirSync(dest), []);
  const after = statSync(dest, { bigint: true });
  assert.equal(after.ino, before.ino);
  assert.equal(after.mtimeNs, before.mtimeNs, 'mtime changed after a partial mkdir rollback');
});

test('SHA clone reuses an existing empty destination reached through a missing path component', posix, (t) => {
  const root = fixture(t);
  const source = seed(path.join(root, 'source'));
  const pinned = repoHead(source);
  assert(pinned);
  const time = new Date('2001-02-03T04:05:06.125Z');
  for (const name of ['sibling-shallow', 'child-shallow', 'child-fallback', 'git-directory-fallback']) {
    const dir = path.join(root, name);
    const dest = path.join(dir, 'empty');
    const sibling = name.startsWith('sibling');
    const component = name.startsWith('git-directory') ? '.git' : 'new';
    const parent = path.join(sibling ? dir : dest, component);
    const input = sibling ? `${parent}/../empty` : `${parent}/..`;
    mkdirSync(dest, { recursive: true, mode: 0o750 });
    const { ino, mode } = statSync(dest);
    utimesSync(dest, time, time);
    config([]);

    const fail = gitCloneSha(path.join(root, 'missing-origin'), input, pinned);
    assert.equal(fail.ok, false);
    assert.equal(fail.reason, 'git', 'the resolved empty directory must reach Git');
    assert.match(fail.err, /missing-origin/);
    assert.equal(existsSync(parent), false);
    assert.deepEqual(readdirSync(dest), []);
    assert.partialDeepStrictEqual(statSync(dest), { ino, mode, mtimeMs: time.getTime() });

    const fallback = name.endsWith('fallback');
    if (fallback) config([['remote.origin.uploadpack', path.join(root, 'no-upload-pack')]]);
    assert.deepEqual(gitCloneSha(source, input, pinned), { ok: true });
    assert.equal(repoHead(input), pinned);
    assert.equal(existsSync(path.join(dest, '.git', 'shallow')), !fallback);
    assert.partialDeepStrictEqual(statSync(dest), { ino, mode });
  }
});

test('SHA clone refuses an empty destination observed to appear after the initial snapshot', (t) => {
  const root = fixture(t);
  const source = seed(path.join(root, 'source'));
  const pinned = repoHead(source);
  assert(pinned);
  const dest = path.join(root, 'dest');
  const stub = stubGit(t, root, '');
  const lstat = fs.lstatSync;
  let observed: fs.BigIntStats | undefined;
  t.mock.method(fs, 'lstatSync', (file: fs.PathLike, options?: fs.StatOptions) => {
    const result = lstat(file, options);
    if (file === dest && !result && !observed) {
      mkdirSync(dest);
      observed = lstat(dest, { bigint: true });
    }
    return result;
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });

  const result = gitCloneSha(source, dest, pinned);
  assert.ok(observed);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'occupied', 'an initially missing destination must remain operation-owned');
  assert.match(result.err, /SHA clone destination changed/);
  assert.equal(lstat(dest, { bigint: true }).ino, observed.ino);
  assert.deepEqual(readdirSync(dest), []);
  assert.deepEqual(stub.calls(), []);
});

test('SHA clone refuses an occupied destination reached through a missing path component', posix, (t) => {
  const root = fixture(t);
  const source = seed(path.join(root, 'source'));
  const pinned = repoHead(source);
  assert(pinned);
  const dest = path.join(root, 'occupied');
  const parent = path.join(root, 'new');
  mkdirSync(dest);
  writeFileSync(path.join(dest, 'keep'), 'existing entry');

  const result = gitCloneSha(source, `${parent}/../occupied`, pinned);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'occupied');
  assert.match(result.err, /is not empty/);
  assert.equal(existsSync(parent), false);
  assert.deepEqual(readdirSync(dest), ['keep']);
  assert.equal(readFileSync(path.join(dest, 'keep'), 'utf8'), 'existing entry');

  const empty = path.join(root, 'empty');
  mkdirSync(empty);
  fs.symlinkSync(empty, path.join(root, 'link'));
  assert.partialDeepStrictEqual(gitCloneSha(source, `${parent}/../link`, pinned), {
    ok: false,
    reason: 'occupied',
  });
  assert.equal(existsSync(parent), false);
  assert.deepEqual(readdirSync(empty), []);
});

test(
  'SHA clone reports denied timestamp restoration after rolling back the checkout and path components',
  posix,
  (t) => {
    const root = fixture(t);
    const source = seed(path.join(root, 'source'));
    const pinned = repoHead(source);
    assert(pinned);
    const dest = path.join(root, 'empty');
    const parent = path.join(root, 'new');
    mkdirSync(dest);
    const time = new Date('2001-02-03T04:05:06.125Z');
    utimesSync(dest, time, time);
    const { ino, mode } = statSync(dest);

    const utimes = fs.utimesSync;
    let attempts = 0;
    fs.utimesSync = (file, atime, mtime) => {
      if (file !== dest) return utimes(file, atime, mtime);
      attempts++;
      throw Object.assign(new Error('EPERM: fixture timestamp restoration denied'), { code: 'EPERM' });
    };
    syncBuiltinESMExports();
    t.after(() => {
      fs.utimesSync = utimes;
      syncBuiltinESMExports();
    });

    const failure = gitCloneSha(path.join(root, 'missing-origin'), `${parent}/../empty`, pinned);
    assert.equal(failure.ok, false);
    assert.equal(failure.reason, 'git');
    assert.match(failure.err, /^fatal:.*missing-origin/m);
    assert.match(failure.err, /Could not restore SHA clone destination timestamps: EPERM/);
    assert.ok(failure.previous?.includes('missing-origin'));
    assert.equal(attempts, 1);
    assert.equal(existsSync(parent), false);
    assert.deepEqual(readdirSync(dest), []);
    assert.partialDeepStrictEqual(statSync(dest), { ino, mode });
  },
);

test('SHA clone keeps the destination when birthtime reports the mutable ctime', (t) => {
  const root = fixture(t);
  const source = seed(path.join(root, 'source'));
  const dest = path.join(root, 'dest');
  const sha = repoHead(source);
  assert(sha);
  mkdirSync(dest);
  const { lstatSync: lstat } = fs;
  let samples = 0;
  t.mock.method(fs, 'lstatSync', (file: fs.PathLike, options?: fs.StatOptions) => {
    const stat = lstat(file, options);
    if (stat && 'ctimeNs' in stat && file === dest) stat.ctimeNs = stat.birthtimeNs = BigInt(++samples);
    return stat;
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });

  assert.partialDeepStrictEqual(gitCloneSha(source, dest, '0'.repeat(39) + '1'), { ok: false, reason: 'git' });
  assert.deepEqual(readdirSync(dest), [], 'mutable timestamps must not prevent rollback');
  assert.deepEqual(gitCloneSha(source, dest, sha), { ok: true });
  assert.equal(repoHead(dest), sha);
  assert.ok(samples > 1);
});

test('SHA clone preserves a checked-out symbolic link', posix, (t) => {
  const root = fixture(t);
  const source = seed(path.join(root, 'source'));
  fs.symlinkSync('first', path.join(source, 'reference'));
  git(source, 'add', 'reference');
  git(source, 'commit', '-qm', 'reference');
  const dest = path.join(root, 'dest');
  assert.deepEqual(gitCloneSha(source, dest, repoHead(source)!), { ok: true });
  assert.equal(fs.readlinkSync(path.join(dest, 'reference')), 'first');
});

test('invalid and missing SHA refuse without leaving a clone or touching an occupied directory', (t) => {
  const root = fixture(t);
  const source = seed(path.join(root, 'source'));
  const pinned = repoHead(source);
  assert(pinned);
  const dest = path.join(root, 'dest');
  assert.deepEqual(gitCloneSha(source, dest, 'abc123'), {
    ok: false,
    reason: 'git',
    err: 'Expected a full Git SHA',
  });
  assert.equal(existsSync(dest), false);
  const missing = gitCloneSha(source, dest, '0'.repeat(39) + '1');
  assert.equal(missing.ok, false);
  assert.equal(missing.reason, 'git');
  assert.ok(missing.err);
  assert.equal(existsSync(dest), false);
  const noSource = gitCloneSha(path.join(root, 'missing-origin'), dest, pinned);
  assert.equal(noSource.ok, false);
  assert.ok(noSource.previous);
  assert.equal(existsSync(dest), false);
  const nested = path.join(root, 'absent-parent', 'nested', 'dest');
  assert.partialDeepStrictEqual(gitCloneSha(source, nested, '0'.repeat(39) + '1'), {
    ok: false,
    reason: 'git',
  });
  assert.equal(existsSync(path.join(root, 'absent-parent')), false);
  mkdirSync(dest);
  writeFileSync(path.join(dest, 'keep'), 'unrelated content');
  const occupied = gitCloneSha(source, dest, pinned);
  assert.equal(occupied.ok, false);
  assert.equal(occupied.reason, 'occupied');
  assert.match(occupied.err, /is not empty/);
  assert.equal(readFileSync(path.join(dest, 'keep'), 'utf8'), 'unrelated content');
  assert.equal(existsSync(path.join(dest, '.git')), false);
  const file = path.join(dest, 'keep');
  assert.partialDeepStrictEqual(gitCloneSha(source, file, pinned), { ok: false, reason: 'occupied' });
  assert.equal(readFileSync(file, 'utf8'), 'unrelated content');
});

test('a failed SHA clone preserves the existing empty directory', (t) => {
  const root = fixture(t);
  const source = seed(path.join(root, 'source'));
  const dest = path.join(root, 'dest');
  mkdirSync(dest, { mode: 0o750 });
  utimesSync(dest, 1_600_000_000, 1_600_000_000);
  const { dev, ino, mode, uid, gid, mtimeNs } = statSync(dest, { bigint: true });

  const missingSource = gitCloneSha(path.join(root, 'missing-origin'), dest, repoHead(source)!);
  assert.equal(missingSource.ok, false);
  assert.equal(missingSource.reason, 'git');
  assert.ok(missingSource.previous);
  assert.equal(existsSync(dest), true, 'the directory must survive a failed full clone');
  assert.partialDeepStrictEqual(statSync(dest, { bigint: true }), { dev, ino, mode, uid, gid, mtimeNs });
  assert.deepEqual(readdirSync(dest), []);

  const missingCommit = gitCloneSha(source, dest, '0'.repeat(39) + '1');
  assert.equal(missingCommit.ok, false);
  assert.equal(missingCommit.reason, 'git');
  assert.equal(missingCommit.previous, undefined);
  assert.equal(existsSync(dest), true, 'the directory must survive a failed checkout');
  assert.partialDeepStrictEqual(statSync(dest, { bigint: true }), { dev, ino, mode, uid, gid, mtimeNs });
  assert.deepEqual(readdirSync(dest), []);
});
