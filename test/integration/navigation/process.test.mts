import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { gitCloneSha, gitLsRemoteTags } from 'promptospace/navigation';
import {
  fetchTarget,
  GIT_CLONE_TIMEOUT_MS,
  GIT_NET_TIMEOUT_MS,
  gitClone,
  gitError,
  gitFetch,
  repoHead,
  timedOut,
} from '../../../dist/navigation/process.js';
import { checkout, commit, config, fixture, git, posix, seed, stubGit } from './fixture.mts';

test('temporary repositories set a local test identity without global Git configuration', (t) => {
  const root = fixture(t);
  const dir = seed(path.join(root, 'source'));
  assert.equal(git(dir, 'show', '-s', '--format=%an <%ae>'), 'Test Fixture <fixture@example.test>');
});

test('fetch uses an explicit origin address, updates FETCH_HEAD and refuses a missing ref', (t) => {
  const root = fixture(t);
  const source = seed(path.join(root, 'source'));
  const work = checkout(source, path.join(root, 'work'));
  const original = repoHead(work);
  assert.equal(fetchTarget(source), 'origin');
  assert.equal(fetchTarget(work), source);
  const next = commit(source, 'second');
  assert.equal(gitFetch(work, fetchTarget(work), ['main']).status, 0);
  assert.equal(git(work, 'rev-parse', 'FETCH_HEAD'), next);
  assert.equal(repoHead(work), original);
  git(work, 'merge', '--ff-only', 'FETCH_HEAD');
  assert.equal(repoHead(work), next);
  assert.equal(readFileSync(path.join(work, 'second'), 'utf8'), 'second\n');
  const missing = gitFetch(work, fetchTarget(work), ['no-such-branch']);
  assert.notEqual(missing.status, 0);
  assert.match(gitError(missing), /couldn't find remote ref no-such-branch/);
  assert.equal(repoHead(work), next);
});

test('ls-remote returns tag refs only and distinguishes an unreachable source', (t) => {
  const root = fixture(t);
  const source = seed(path.join(root, 'source'));
  git(source, 'tag', 'v1.0.0');
  git(source, 'tag', '-am', 'release', 'v2.0.0');
  assert.deepEqual(gitLsRemoteTags(source), ['v1.0.0', 'v2.0.0']);
  assert.equal(gitLsRemoteTags(path.join(root, 'missing')), null);
  assert.deepEqual(gitLsRemoteTags(seed(path.join(root, 'untagged'))), []);
});

test('clone retains the address passed by the caller and redacts authentication errors', (t) => {
  const root = fixture(t);
  const source = seed(path.join(root, 'source'));
  const url = 'https://code.one.test/group/repo.git';
  config([[`url.${source}.insteadOf`, url]]);
  const dir = path.join(root, 'clone');
  assert.deepEqual(gitClone(url, dir), { ok: true });
  assert.equal(git(dir, 'config', '--get', 'remote.origin.url'), url);
  const secret = 'sample-private-value';
  config([[`url.${root}/${secret}.insteadOf`, url]]);
  const refused = gitClone(url, path.join(root, 'failure'), { auth: { args: [], env: {}, secret } });
  assert.equal(refused.ok, false);
  assert.match(refused.err, /\*\*\*/);
  assert.equal(refused.err.includes(secret), false);
  assert.equal(gitError({ status: 128, stderr: 'fatal: ordinary failure\n' }), 'fatal: ordinary failure');
});

test('ordinary and pinned clone report a timeout and clean up after an unfinished Git process', (t) => {
  const root = fixture(t);
  assert.ok(GIT_CLONE_TIMEOUT_MS > GIT_NET_TIMEOUT_MS);
  const stub = stubGit(t, root, `await new Promise((resolve) => setTimeout(resolve, 60_000));`);
  const dest = path.join(root, 'clone');
  const start = Date.now();
  const timeoutMs = 1500;
  for (const result of [
    gitClone('source', dest, { timeoutMs }),
    gitCloneSha('source', dest, '1'.repeat(40), { timeoutMs }),
  ]) {
    assert.deepEqual(result, { ok: false, reason: 'timeout', err: 'Git clone timed out after 1.5 s' });
  }
  assert.deepEqual(
    stub.calls().map(({ cmd }) => cmd),
    ['clone', 'init'],
  );
  assert.equal(existsSync(dest), false);
  assert.ok(Date.now() - start < 10_000);
  assert.equal(timedOut({ status: null, error: Object.assign(new Error(), { code: 'ETIMEDOUT' }) }), true);
  assert.equal(timedOut({ status: 128 }), false);
});

test('the requested Git launcher is witnessed inside the actual child', (t) => {
  const root = fixture(t);
  const expected =
    process.platform === 'win32' || process.env.FIXTURE_NODE_GIT_LAUNCHER === '1' ? 'node' : 'path';
  const stub = stubGit(t, root, `if (cmd === '--version') { console.log('fixture'); process.exit(0); }`);
  assert.equal(git(root, '--version'), 'fixture');
  assert.deepEqual(
    stub.calls().map(({ launcher }) => launcher),
    [expected],
  );
});

test('clone kills a Git process that ignores SIGTERM', posix, (t) => {
  const root = fixture(t);
  const handlerReady = path.join(root, 'handler-ready');
  stubGit(
    t,
    root,
    `
    const { writeFileSync } = await import('node:fs');
    process.on('SIGTERM', () => {});
    writeFileSync(${JSON.stringify(handlerReady)}, 'ready');
    await new Promise((resolve) => setTimeout(resolve, 60_000));
  `,
  );
  assert.partialDeepStrictEqual(gitClone('source', path.join(root, 'clone'), { timeoutMs: 1500 }), {
    ok: false,
    reason: 'timeout',
  });
  assert.equal(existsSync(handlerReady), true);
});
