import assert from 'node:assert/strict';
import fs, { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { gitCloneSha } from 'promptospace/navigation';
import { gitClone, repoHead } from '../../../dist/navigation/process.js';
import { commit, config, fixture, git, posix, seed, stubGit } from './fixture.mts';

test('SHA clone pins an older commit using shallow fetch or full-clone fallback', (t) => {
  const root = fixture(t);
  const source = seed(path.join(root, 'source'));
  const pinned = repoHead(source);
  assert(pinned);
  commit(source, 'second');
  const url = 'https://git.one.test/team/source.git';
  const secret = 'sample-private-value';
  const auth = { args: [], env: { GIT_TEST_SECRET: secret }, secret };
  for (const mode of ['normal', 'shallow', 'fallback', 'shallow-existing', 'fallback-existing']) {
    const dest = path.join(root, mode);
    const existing = mode.endsWith('-existing');
    if (existing) mkdirSync(dest, { mode: 0o750 });
    const before = existing ? statSync(dest) : null;
    const entries = [[`url.${source}.insteadOf`, url]];
    if (mode.startsWith('fallback'))
      entries.push(['remote.origin.uploadpack', path.join(root, 'missing-upload-pack')]);
    config(entries);
    const result: ReturnType<typeof gitClone> =
      mode === 'normal' ? gitClone(url, dest, { auth }) : gitCloneSha(url, dest, pinned, { auth });
    assert.deepEqual(result, { ok: true });
    if (before) assert.partialDeepStrictEqual(statSync(dest), { ino: before.ino, mode: before.mode });
    assert.equal(repoHead(dest), mode === 'normal' ? repoHead(source) : pinned);
    assert.equal(readFileSync(path.join(dest, 'first'), 'utf8'), 'first\n');
    assert.deepEqual(
      readdirSync(dest).sort(),
      mode === 'normal' ? ['.git', 'first', 'second'] : ['.git', 'first'],
    );
    assert.equal(git(dest, 'status', '--porcelain', '--untracked-files=all'), '');
    assert.equal(existsSync(path.join(dest, '.git/shallow')), mode.startsWith('shallow'));
    assert.equal(git(dest, 'config', '--get', 'remote.origin.url'), url);
    assert.equal(readFileSync(path.join(dest, '.git/config'), 'utf8').includes(secret), false);
    if (mode !== 'normal') assert.equal(git(dest, 'rev-parse', '--abbrev-ref', 'HEAD'), 'HEAD');
    if (mode.startsWith('fallback'))
      assert.equal(git(dest, 'symbolic-ref', 'refs/remotes/origin/HEAD'), 'refs/remotes/origin/main');
  }
});

test('SHA clone fallback checks out only the requested commit', (t) => {
  const root = fixture(t);
  const source = seed(path.join(root, 'source'));
  const pinned = repoHead(source);
  assert(pinned);
  writeFileSync(path.join(source, '.gitattributes'), 'second filter=fixture\n');
  git(source, 'add', '.gitattributes');
  commit(source, 'second');
  config([
    ['remote.origin.uploadpack', path.join(root, 'missing-upload-pack')],
    ['filter.fixture.smudge', 'false'],
    ['filter.fixture.required', 'true'],
  ]);
  const dest = path.join(root, 'dest');
  assert.deepEqual(gitCloneSha(source, dest, pinned), { ok: true });
  assert.equal(repoHead(dest), pinned);
  assert.deepEqual(readdirSync(dest).sort(), ['.git', 'first']);
  assert.equal(existsSync(path.join(dest, '.git/shallow')), false);
});

test('SHA clone resolves a relative origin from its destination during shallow fetch', (t) => {
  const root = fixture(t);
  const source = seed(path.join(root, 'source'));
  const pinned = repoHead(source);
  assert(pinned);
  for (const name of ['missing', 'existing']) {
    const dest = path.join(root, name);
    if (name === 'existing') mkdirSync(dest);
    assert.deepEqual(gitCloneSha('../source', dest, pinned), { ok: true });
    assert.equal(repoHead(dest), pinned);
    assert.equal(existsSync(path.join(dest, '.git/shallow')), true);
    assert.equal(git(dest, 'config', '--get', 'remote.origin.url'), '../source');
  }
});

test('SHA clone follows the filesystem when resolving the parent of a missing destination', posix, (t) => {
  const root = fixture(t);
  const source = seed(path.join(root, 'source'));
  const release = path.join(root, 'releases', 'v3');
  mkdirSync(release, { recursive: true });
  const current = path.join(root, 'current');
  fs.symlinkSync(release, current);
  const dest = `${current}/../checkout`;
  const pinned = repoHead(source);
  assert(pinned);
  assert.deepEqual(gitCloneSha(source, dest, pinned), { ok: true });
  assert.equal(
    repoHead(path.join(root, 'releases', 'checkout')),
    pinned,
    'Git must use the parent resolved by the filesystem',
  );
  assert.equal(existsSync(path.join(root, 'checkout')), false);

  const physical = path.join(root, 'releases', 'existing');
  const decoy = path.join(root, 'existing');
  mkdirSync(physical);
  mkdirSync(decoy);
  writeFileSync(path.join(decoy, 'keep'), 'lexical path marker');
  const throughMissing = `${root}/new/../current/../existing`;
  assert.deepEqual(gitCloneSha(source, throughMissing, pinned), { ok: true });
  assert.equal(repoHead(physical), pinned);
  assert.deepEqual(readdirSync(decoy), ['keep']);
  assert.equal(readFileSync(path.join(decoy, 'keep'), 'utf8'), 'lexical path marker');
});

test(
  'SHA clone lets Git inherit setgid from the existing destination',
  { skip: process.platform !== 'linux' },
  (t) => {
    const root = fixture(t);
    const source = seed(path.join(root, 'source'));
    mkdirSync(path.join(source, 'nested'));
    const pinned = commit(source, 'nested/second');
    const dest = path.join(root, 'checkout');
    mkdirSync(dest);
    const { uid, gid } = statSync(dest);
    const projectGroup = process.getgroups!().find((group) => group !== gid);
    if (projectGroup !== undefined) fs.chownSync(dest, uid, projectGroup);
    fs.chmodSync(dest, 0o2750);
    assert.equal(statSync(dest).mode & 0o2000, 0o2000);
    assert.deepEqual(gitCloneSha(source, dest, pinned), { ok: true });
    for (const dir of ['.git', 'nested']) {
      const stat = statSync(path.join(dest, dir));
      assert.equal(stat.mode & 0o2000, 0o2000, `${dir} must inherit setgid from the destination`);
      assert.equal(stat.gid, projectGroup ?? gid);
    }
    assert.equal(statSync(path.join(dest, 'first')).gid, projectGroup ?? gid);
  },
);

test('SHA clone evaluates the final gitdir conditional include during checkout', (t) => {
  const root = fixture(t);
  const source = seed(path.join(root, 'source'));
  writeFileSync(path.join(source, '.gitattributes'), 'second filter=fixture\n');
  git(source, 'add', '.gitattributes');
  const pinned = commit(source, 'second');
  const includes = path.join(root, 'checkout-config');
  for (const name of ['shallow', 'full']) {
    const dest = path.join(root, name);
    mkdirSync(dest);
    const gitdir = `${dest.split(path.sep).join('/')}/.git`;
    const entries = [[`includeIf.gitdir:${gitdir}.path`, includes]];
    if (name === 'full') entries.push(['remote.origin.uploadpack', path.join(root, 'no-upload-pack')]);
    config(entries);
    writeFileSync(includes, '[filter "fixture"]\n\tsmudge = false\n\trequired = true\n');
    const result = gitCloneSha(source, dest, pinned);
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'git', 'checkout must apply the required filter for the final gitdir');
    assert.match(result.err, /smudge filter fixture failed/);
    assert.deepEqual(readdirSync(dest), []);
    writeFileSync(includes, '');
    assert.deepEqual(gitCloneSha(source, dest, pinned), { ok: true });
    assert.equal(repoHead(dest), pinned);
    assert.equal(existsSync(path.join(dest, '.git/shallow')), name === 'shallow');
  }
});

test('SHA clone uses the final gitdir URL rewrite for shallow fetch and fallback', (t) => {
  const root = fixture(t);
  const source = seed(path.join(root, 'source'));
  const pinned = repoHead(source);
  assert(pinned);
  commit(source, 'later');
  const address = 'https://clone.fixture.test/source.git';
  const includes = path.join(root, 'rewrite-config');
  writeFileSync(includes, `[url "${source.split(path.sep).join('/')}"]\n\tinsteadOf = ${address}\n`);
  for (const name of ['shallow', 'fallback']) {
    const dest = path.join(root, name);
    mkdirSync(dest);
    const gitdir = `${dest.split(path.sep).join('/')}/.git`;
    const entries = [[`includeIf.gitdir:${gitdir}.path`, includes]];
    if (name === 'fallback') entries.push(['remote.origin.uploadpack', path.join(root, 'no-upload-pack')]);
    config(entries);
    assert.deepEqual(
      gitCloneSha(address, dest, pinned),
      { ok: true },
      'network commands must use the final gitdir rewrite',
    );
    assert.equal(repoHead(dest), pinned);
    assert.equal(git(dest, 'config', '--get', 'remote.origin.url'), address);
    assert.equal(existsSync(path.join(dest, '.git/shallow')), name === 'shallow');
  }
});

test('SHA clone keeps symlink capability from a fresh init in the destination', posix, (t) => {
  const root = fixture(t);
  const source = seed(path.join(root, 'source'));
  fs.symlinkSync('first', path.join(source, 'reference'));
  git(source, 'add', 'reference');
  git(source, 'commit', '-qm', 'reference');
  const sha = repoHead(source);
  assert(sha);
  const dest = path.join(root, 'dest');
  mkdirSync(dest);
  const realEnv = { PATH: process.env.PATH };
  const stub = stubGit(
    t,
    root,
    `
    if (cmd === 'init' && cwd === ${JSON.stringify(dest)} && !args.includes('--template')) {
      const env = { ...process.env, ...${JSON.stringify(realEnv)} };
      const init = spawnSync('git', argv, { env, stdio: 'inherit' });
      if (init.status !== 0) process.exit(init.status ?? 128);
      // Model Git's fresh-init probe on a filesystem without symlink support.
      const capability = spawnSync('git', ['-C', cwd, 'config', 'core.symlinks', 'false'], { env, stdio: 'inherit' });
      process.exit(capability.status ?? 128);
    }
  `,
  );
  assert.deepEqual(gitCloneSha(source, dest, sha), { ok: true });
  const link = path.join(dest, 'reference');
  assert.equal(
    fs.lstatSync(link).isFile(),
    true,
    'checkout must use the symlink capability of the final filesystem',
  );
  assert.equal(readFileSync(link, 'utf8'), 'first');
  assert.ok(stub.calls().some(({ cmd, cwd }) => cmd === 'init' && cwd === dest));
});

test('SHA clone keeps loose Git objects read-only', posix, (t) => {
  const root = fixture(t);
  const previous = process.umask(0o022);
  t.after(() => process.umask(previous));
  const source = seed(path.join(root, 'source'));
  const pinned = repoHead(source);
  assert(pinned);
  const dest = path.join(root, 'dest');
  config([['fetch.unpackLimit', '100']]);
  assert.deepEqual(gitCloneSha(source, dest, pinned), { ok: true });
  const object = path.join(dest, '.git', 'objects', pinned.slice(0, 2), pinned.slice(2));
  assert.equal(statSync(object).mode & 0o777, 0o444, 'Git objects must keep their native read-only mode');
});

test('SHA clone accepts a missing destination ending in dot', (t) => {
  const root = fixture(t);
  const source = seed(path.join(root, 'source'));
  const pinned = repoHead(source);
  assert(pinned);
  const dest = path.join(root, 'new');
  const input = `${dest}${path.sep}.`;
  assert.deepEqual(gitCloneSha(source, input, pinned), { ok: true });
  assert.equal(repoHead(dest), pinned);
});

test('SHA clone follows a parent link that becomes reachable after creating a component', posix, (t) => {
  const root = fixture(t);
  const source = seed(path.join(root, 'source'));
  const pinned = repoHead(source);
  assert(pinned);
  const alias = path.join(root, 'alias');
  fs.symlinkSync('new', alias);
  const dest = `${root}/new/../alias/dest`;

  assert.deepEqual(gitCloneSha(source, dest, pinned), { ok: true });
  assert.equal(git(dest, 'rev-parse', 'HEAD'), pinned);
  assert.equal(repoHead(path.join(root, 'new', 'dest')), pinned);
  assert.equal(fs.readlinkSync(alias), 'new');
});

test(
  'SHA clone reuses a component reached with different case on a case-insensitive filesystem',
  posix,
  (t) => {
    const root = fixture(t);
    mkdirSync(path.join(root, 'CaseProbe'));
    if (!existsSync(path.join(root, 'caseprobe'))) return t.skip('requires a case-insensitive filesystem');
    const source = seed(path.join(root, 'source'));
    const pinned = repoHead(source);
    assert(pinned);
    const dest = path.join(root, 'empty');
    mkdirSync(dest);
    const ino = statSync(dest).ino;
    const input = `${dest}/new/../NEW/..`;

    assert.deepEqual(gitCloneSha(source, input, pinned), { ok: true });
    assert.equal(git(input, 'rev-parse', 'HEAD'), pinned);
    assert.equal(statSync(dest).ino, ino);
    assert.deepEqual(readdirSync(dest).sort(), ['.git', 'first', 'new']);
  },
);

test('SHA clone recognizes the repository identity under a case-insensitive spelling', posix, (t) => {
  const root = fixture(t);
  mkdirSync(path.join(root, 'CaseProbe'));
  if (!existsSync(path.join(root, 'caseprobe'))) return t.skip('requires a case-insensitive filesystem');
  const source = seed(path.join(root, 'source'));
  const pinned = repoHead(source);
  assert(pinned);
  for (const mode of ['shallow', 'fallback']) {
    const dest = path.join(root, mode);
    mkdirSync(dest);
    const input = `${dest}/.GIT/..`;
    config(mode === 'shallow' ? [] : [['remote.origin.uploadpack', path.join(root, 'no-upload-pack')]]);

    assert.deepEqual(gitCloneSha(source, input, pinned), { ok: true });
    assert.equal(git(input, 'rev-parse', 'HEAD'), pinned);
    assert.equal(existsSync(path.join(dest, '.git', 'shallow')), mode === 'shallow');
    assert.equal(readdirSync(dest).length, 2);
  }
});
