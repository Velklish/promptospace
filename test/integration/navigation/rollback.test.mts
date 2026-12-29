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
import { commit, config, fixture, git, posix, seed, stubGit } from './fixture.mts';

test('SHA clone can retry after Git cannot finish the checkout', (t) => {
  const root = fixture(t);
  const source = seed(path.join(root, 'source'));
  writeFileSync(path.join(source, '.gitattributes'), 'second filter=fixture\n');
  git(source, 'add', '.gitattributes');
  const pinned = commit(source, 'second');
  const existing = path.join(root, 'existing');
  const missing = path.join(root, 'missing');
  mkdirSync(existing, { mode: 0o750 });
  const mtime = new Date('2001-02-03T04:05:06.125Z');
  utimesSync(existing, mtime, mtime);
  const { ino, mode } = statSync(existing, { bigint: true });
  const expectedMtime = BigInt(mtime.getTime()) * 1_000_000n;
  assert.equal(statSync(existing, { bigint: true }).mtimeNs, expectedMtime);
  config([
    ['filter.fixture.smudge', 'false'],
    ['filter.fixture.required', 'true'],
  ]);
  for (const dest of [existing, missing]) {
    const result = gitCloneSha(source, dest, pinned);
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'git');
    assert.match(result.err, /smudge filter fixture failed/);
  }
  assert.partialDeepStrictEqual(statSync(existing, { bigint: true }), { ino, mode });
  assert.equal(
    statSync(existing, { bigint: true }).mtimeNs,
    expectedMtime,
    'a failed checkout must restore the exact set mtime',
  );
  assert.deepEqual(readdirSync(existing), []);
  assert.equal(existsSync(missing), false);

  config([]);
  for (const dest of [existing, missing]) {
    assert.deepEqual(gitCloneSha(source, dest, pinned), { ok: true });
    assert.equal(repoHead(dest), pinned);
  }
});

test('SHA clone removes its partial installation and can retry', (t) => {
  const root = fixture(t);
  const source = seed(path.join(root, 'source'));
  const pinned = repoHead(source);
  assert(pinned);
  stubGit(
    t,
    root,
    `
    if (cmd === 'init' && process.env.GIT_FIXTURE_FAIL_INSTALL) {
      const { mkdirSync, writeFileSync } = await import('node:fs');
      const path = await import('node:path');
      mkdirSync(path.join(cwd, '.git', 'objects'), { recursive: true });
      writeFileSync(path.join(cwd, '.git', 'config'), 'fixture partial install');
      console.error('fixture installation failure');
      process.exit(1);
    }
  `,
  );

  for (const existing of [true, false]) {
    const parent = existing ? root : path.join(root, 'new-parent', 'nested');
    const dest = path.join(parent, 'dest');
    if (existing) mkdirSync(dest, { mode: 0o750 });
    const before = existing ? statSync(dest) : null;
    const auth = { args: [], env: { GIT_FIXTURE_FAIL_INSTALL: '1' } };
    const result = gitCloneSha(source, dest, pinned, { auth });
    assert.equal(result.ok, false, 'an installation error must fail the clone');
    if (before) {
      assert.deepEqual(
        readdirSync(dest),
        [],
        'an ordinary installation failure must leave no checkout entries',
      );
      assert.partialDeepStrictEqual(statSync(dest), { ino: before.ino, mode: before.mode });
    } else assert.equal(existsSync(path.join(root, 'new-parent')), false);
    assert.equal(result.reason, 'git');
    assert.match(result.err, /fixture installation failure/);
    assert.equal(
      readdirSync(root).some((entry) => entry.startsWith('.promptospace-clone-')),
      false,
    );

    assert.deepEqual(gitCloneSha(source, dest, pinned), { ok: true });
    assert.equal(repoHead(dest), pinned);
    assert.deepEqual(readdirSync(dest).sort(), ['.git', 'first']);
  }
});

test('SHA clone keeps the Git error and removes an empty destination it cannot traverse', posix, (t) => {
  if (process.getuid?.() === 0) return t.skip('requires an unprivileged user');
  const root = fixture(t);
  const source = seed(path.join(root, 'source'));
  const pinned = repoHead(source);
  assert(pinned);
  const dest = path.join(root, 'dest');
  const stub = stubGit(t, root, '');
  const mask = process.umask(0o111);
  let result;
  try {
    result = gitCloneSha(source, dest, pinned);
  } finally {
    process.umask(mask);
  }

  assert.equal(result.ok, false);
  assert.equal(result.reason, 'git');
  assert.match(result.err, /^fatal:.*Permission denied/m);
  assert.match(result.err, /Could not inspect SHA clone destination: EACCES/);
  assert.deepEqual(
    stub.calls().map(({ cmd }) => cmd),
    ['init'],
  );
  assert.equal(existsSync(dest), false, 'failed clone left its destination');
});

test('SHA clone reports a created parent retained because it contains a foreign file', (t) => {
  const root = fixture(t);
  const source = seed(path.join(root, 'source'));
  const pinned = repoHead(source);
  assert(pinned);
  const parent = path.join(root, 'new-parent');
  const dest = path.join(parent, 'dest');
  const marker = path.join(parent, 'keep');
  stubGit(
    t,
    root,
    `
    if (cmd === 'init') {
      (await import('node:fs')).writeFileSync(${JSON.stringify(marker)}, 'keep', { flag: 'wx' });
      console.error('fixture init failure');
      process.exit(1);
    }
  `,
  );

  const result = gitCloneSha(source, dest, pinned);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'git');
  assert.equal(existsSync(dest), false);
  assert.equal(readFileSync(marker, 'utf8'), 'keep');
  assert.deepEqual(readdirSync(parent), ['keep']);
  assert.equal(result.err, `fixture init failure\nRetained nonempty SHA clone directory: ${parent}`);
});

test('SHA clone reports a created parent retained after its identity changes', posix, (t) => {
  const root = fixture(t);
  const source = seed(path.join(root, 'source'));
  const pinned = repoHead(source);
  assert(pinned);
  const parent = path.join(root, 'new');
  const dest = path.join(root, 'empty');
  mkdirSync(dest);
  stubGit(
    t,
    root,
    `
    if (cmd === 'init') {
      console.error('fixture init failure');
      process.exit(1);
    }
  `,
  );

  const lstat = fs.lstatSync;
  let observed = 0;
  t.mock.method(fs, 'lstatSync', (file: fs.PathLike, options?: fs.StatOptions) => {
    const stat = lstat(file, options);
    if (
      stat &&
      typeof stat.ino === 'bigint' &&
      file === parent &&
      options?.bigint &&
      options.throwIfNoEntry === false
    ) {
      stat.ino += 1n;
      observed++;
    }
    return stat;
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });

  const result = gitCloneSha(source, `${parent}/../empty`, pinned);
  assert.equal(observed, 1);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'git');
  assert.deepEqual(readdirSync(parent), []);
  assert.deepEqual(readdirSync(dest), []);
  assert.equal(result.err, `fixture init failure\nRetained changed SHA clone directory: ${parent}`);
});

test('SHA clone preserves the fetch failure when fallback cleanup fails', (t) => {
  const root = fixture(t);
  const source = seed(path.join(root, 'source'));
  const pinned = repoHead(source);
  assert(pinned);
  const dest = path.join(root, 'dest');
  const gitDir = path.join(dest, '.git');
  mkdirSync(dest);
  const time = new Date('2001-02-03T04:05:06.125Z');
  utimesSync(dest, time, time);
  const before = statSync(dest);
  const stub = stubGit(
    t,
    root,
    `
    if (cmd === 'fetch' && process.env.GIT_FIXTURE_FAIL_FETCH) {
      console.error('fixture fetch failure');
      process.exit(1);
    }
  `,
  );

  const rm = fs.rmSync;
  let attempts = 0;
  fs.rmSync = (file, options) => {
    if (file === gitDir && ++attempts === 1) {
      throw Object.assign(new Error('EACCES: fixture cleanup denied'), { code: 'EACCES' });
    }
    return rm(file, options);
  };
  syncBuiltinESMExports();
  t.after(() => {
    fs.rmSync = rm;
    syncBuiltinESMExports();
  });

  const result = gitCloneSha(source, dest, pinned, {
    auth: { args: [], env: { GIT_FIXTURE_FAIL_FETCH: '1' } },
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'git');
  assert.equal(
    result.err,
    'fixture fetch failure\nCould not remove SHA clone repository before fallback: EACCES: fixture cleanup denied',
  );
  assert.equal(attempts, 2, 'rollback must retry removal of its repository');
  assert.deepEqual(
    stub.calls().map(({ cmd }) => cmd),
    ['init', 'remote', 'fetch'],
  );
  assert.deepEqual(readdirSync(dest), []);
  assert.partialDeepStrictEqual(statSync(dest), {
    ino: before.ino,
    mode: before.mode,
    mtimeMs: before.mtimeMs,
  });

  assert.deepEqual(gitCloneSha(source, dest, pinned), { ok: true });
  assert.equal(repoHead(dest), pinned);
});

const failedFetch = `
      if (cmd === 'fetch') {
        console.error('fixture fetch failure');
        process.exit(1);
      }
    `;

for (const change of ['repository replaced', 'destination replaced', 'repository missing']) {
  test(`SHA clone diagnoses paths during fallback rollback: ${change}`, (t) => {
    const root = fixture(t);
    const source = seed(path.join(root, 'source'));
    const pinned = repoHead(source);
    assert(pinned);
    const dest = path.join(root, 'dest');
    const gitDir = path.join(dest, '.git');
    const affected = change === 'destination replaced' ? dest : gitDir;
    const missing = change === 'repository missing';
    const marker = path.join(affected, 'keep');
    mkdirSync(dest);
    const stub = stubGit(t, root, failedFetch);
    const { lstatSync: lstat, rmSync: rm } = fs;
    let attempts = 0;
    let observed = 0;
    fs.rmSync = (file, options) => {
      if (file !== gitDir || ++attempts !== 1) return rm(file, options);
      if (missing) rm(file, options);
      else writeFileSync(marker, 'keep', { flag: 'wx' });
      throw Object.assign(new Error('EACCES: fixture cleanup denied'), { code: 'EACCES' });
    };
    t.mock.method(fs, 'lstatSync', (file: fs.PathLike, options?: fs.StatOptions) => {
      const stat = lstat(file, options);
      if (attempts && file === affected && options?.bigint) {
        observed++;
        if (stat && typeof stat.ino === 'bigint' && !missing) stat.ino += 1n;
      }
      return stat;
    });
    syncBuiltinESMExports();
    t.after(() => {
      t.mock.restoreAll();
      fs.rmSync = rm;
      syncBuiltinESMExports();
    });

    const result = gitCloneSha(source, dest, pinned);
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'git');
    assert.equal(attempts, 1, 'rollback must not delete an unowned repository');
    assert.equal(observed, 1, 'rollback must inspect the affected path');
    assert.deepEqual(
      stub.calls().map(({ cmd }) => cmd),
      ['init', 'remote', 'fetch'],
    );
    if (missing) assert.equal(existsSync(gitDir), false);
    else assert.equal(readFileSync(marker, 'utf8'), 'keep');
    const details = [
      'fixture fetch failure',
      'Could not remove SHA clone repository before fallback: EACCES: fixture cleanup denied',
    ];
    if (!missing) details.push(`Retained changed SHA clone directory: ${affected}`);
    assert.equal(result.err, details.join('\n'));
  });
}

test('SHA clone reports an unexpected entry found only during rollback', (t) => {
  const root = fixture(t);
  const source = seed(path.join(root, 'source'));
  const pinned = repoHead(source);
  assert(pinned);
  const dest = path.join(root, 'dest');
  const gitDir = path.join(dest, '.git');
  const marker = path.join(dest, 'keep');
  mkdirSync(dest);
  const { ino, mode } = statSync(dest);
  const before = new Date('2001-02-03T04:05:06.125Z');
  const changed = new Date('2002-03-04T05:06:07.250Z');
  utimesSync(dest, before, before);
  const stub = stubGit(
    t,
    root,
    `
    if (cmd === 'remote') {
      console.error('fixture remote add failure');
      process.exit(1);
    }
  `,
  );

  const rm = fs.rmSync;
  fs.rmSync = (file, options) => {
    rm(file, options);
    if (file === gitDir) {
      writeFileSync(marker, 'keep', { flag: 'wx' });
      utimesSync(dest, changed, changed);
    }
  };
  syncBuiltinESMExports();
  t.after(() => {
    fs.rmSync = rm;
    syncBuiltinESMExports();
  });

  const result = gitCloneSha(source, dest, pinned);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'git');
  assert.deepEqual(
    stub.calls().map(({ cmd }) => cmd),
    ['init', 'remote'],
  );
  assert.deepEqual(readdirSync(dest), ['keep']);
  assert.equal(readFileSync(marker, 'utf8'), 'keep');
  assert.partialDeepStrictEqual(statSync(dest), { ino, mode, mtimeMs: changed.getTime() });
  assert.equal(
    result.err,
    `fixture remote add failure\nUnexpected entry found during SHA clone rollback: ${marker}`,
  );
});

test('SHA clone preserves foreign entries found after fetching and skips fallback', (t) => {
  const root = fixture(t);
  const source = seed(path.join(root, 'source'));
  const pinned = repoHead(source);
  assert(pinned);
  const saved = path.join(root, 'saved-git-directory');
  const stub = stubGit(
    t,
    root,
    `
    if (cmd === 'fetch') {
      const { mkdirSync, renameSync, writeFileSync } = await import('node:fs');
      const path = await import('node:path');
      if (process.env.GIT_FIXTURE_REPLACE_REPOSITORY) {
        const gitDir = path.join(cwd, '.git');
        renameSync(gitDir, ${JSON.stringify(saved)});
        mkdirSync(gitDir);
        writeFileSync(path.join(gitDir, 'marker'), 'replacement repository');
      } else {
        const marker = process.env.GIT_FIXTURE_NESTED_MARKER ? path.join('new', 'marker') : 'first';
        writeFileSync(path.join(cwd, marker), 'foreign marker', { flag: 'wx' });
      }
      console.error('fixture fetch failure');
      process.exit(1);
    }
  `,
  );

  for (const name of ['existing', 'missing', 'replacement', 'scaffold']) {
    const dest = path.join(root, name);
    if (name !== 'missing') mkdirSync(dest);
    const replaced = name === 'replacement';
    const scaffold = name === 'scaffold';
    const env = {
      GIT_FIXTURE_REPLACE_REPOSITORY: replaced ? '1' : '',
      GIT_FIXTURE_NESTED_MARKER: scaffold ? '1' : '',
    };
    const input = scaffold ? `${dest}${path.sep}new${path.sep}..` : dest;
    stub.reset();
    const result = gitCloneSha(source, input, pinned, { auth: { args: [], env } });
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'occupied', 'an observed foreign entry must stop the clone');
    assert.match(result.err, /SHA clone destination changed during the operation/);
    assert.deepEqual(readdirSync(dest), [replaced ? '.git' : scaffold ? 'new' : 'first']);
    const marker = path.join(dest, replaced ? '.git/marker' : scaffold ? 'new/marker' : 'first');
    assert.equal(readFileSync(marker, 'utf8'), replaced ? 'replacement repository' : 'foreign marker');
    assert.deepEqual(
      stub.calls().map(({ cmd }) => cmd),
      ['init', 'remote', 'fetch'],
    );
  }
});

test('SHA clone fills an existing writable directory under a read-only parent', posix, (t) => {
  const root = fixture(t);
  const source = seed(path.join(root, 'source'));
  const parent = path.join(root, 'parent');
  mkdirSync(parent);
  const dest = fs.mkdtempSync(path.join(parent, '.source-'));
  const { ino, mode } = statSync(dest);
  fs.chmodSync(parent, 0o555);
  try {
    const pinned = repoHead(source);
    assert(pinned);
    assert.deepEqual(gitCloneSha(source, dest, pinned), { ok: true });
    assert.equal(repoHead(dest), pinned);
    assert.partialDeepStrictEqual(statSync(dest), { ino, mode });
    assert.deepEqual(readdirSync(parent), [path.basename(dest)]);
  } finally {
    fs.chmodSync(parent, 0o755);
  }
});
