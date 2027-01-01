import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { realpathSync, rmSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { create } from 'tar';
import manifest from '../../../package.json' with { type: 'json' };
const busVersion = manifest.dependencies.promptobus;
import { put, scratch } from '../../support/fixtures.mts';
import {
  authoringFindings,
  originLeaks,
  organizationLeaks,
  trackerLeaks,
} from '../../../scripts/audit-public.mts';

const auditPath = path.resolve('scripts/audit-public.mts');
const glyph = '\u0411';
const secret = ['con', 'text', '-store'].join('');
const brand = ['a', 'ti'].join('');
const data = `// english-authoring: input parser fixture\n'${glyph}'\n// english-authoring: end`;
function fixture(t: test.TestContext) {
  const cwd = realpathSync(scratch(t));
  const env = { ...process.env };
  for (const key of Object.keys(env))
    if (key.startsWith('GIT_') || key === 'PROMPTOBUS_VERSION') delete env[key];
  env.GIT_CONFIG_NOSYSTEM = '1';
  env.GIT_CONFIG_GLOBAL = '/dev/null';
  const git = (...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
  git('init', '-q');
  git('config', 'user.name', 'Velklish');
  git('config', 'user.email', '51789837+Velklish@users.noreply.github.com');
  const check = (expected: RegExp | null, ...args: string[]) => {
    const result = spawnSync(process.execPath, [auditPath, ...args], { cwd, env, encoding: 'utf8' });
    assert.equal(result.status, expected ? 1 : 0, result.stdout + result.stderr);
    if (expected) assert.match(result.stderr, expected);
  };
  const commit = (text: string, message = 'English subject', ...options: string[]) => {
    put(cwd, 'test/input.mts', text);
    git('add', '.');
    git('commit', '-qm', message, ...options);
    return git('rev-parse', 'HEAD');
  };
  return { cwd, git, check, commit, env };
}

test('index blobs and links are checked independently of unstaged edits', (t) => {
  const { cwd, git, check } = fixture(t);
  put(cwd, 'a.md', secret);
  git('add', '.');
  put(cwd, 'a.md', 'clean');
  check(null);
  check(/private service/, '--staged');
  put(cwd, 'a.md', '[missing](other.md)');
  git('add', '.');
  put(cwd, 'other.md', 'ok');
  check(/broken relative link/, '--staged');
  git('add', '.');
  check(null, '--staged');
});
test('checkout, index and history audit binary paths without interpreting wheel contents', (t) => {
  const { cwd, git, check, commit } = fixture(t);
  for (const byte of [0, 0xff])
    put(cwd, `wheel-${byte}.whl`, Buffer.concat([Buffer.of(byte), Buffer.from(glyph + secret)]));
  commit('clean');
  for (const args of [[], ['--staged'], ['--history']]) check(null, ...args);
  git('mv', 'wheel-0.whl', `${glyph}.whl`);
  check(/Cyrillic path/);
  check(/Cyrillic path/, '--staged');
  commit('renamed');
  git('mv', `${glyph}.whl`, 'wheel-0.whl');
  commit('restored');
  check(/Cyrillic path/, '--history');
});
test('history accepts closed test input but detects a removed intermediate leak', (t) => {
  const { check, commit } = fixture(t);
  const root = commit('start');
  commit(data);
  check(null, '--history');
  const leak = commit(data.replace(glyph, glyph + secret));
  commit('clean');
  check(new RegExp(leak), '--history');
  check(/private service/, '--commits', `${root}..HEAD`);
  check(null, '--commits', `${leak}..HEAD`);
});
test('commit messages, author and local identity have no fixture exceptions', (t) => {
  const { commit, check, git } = fixture(t);
  commit('start', 'PS-1: Start a change');
  check(null, '--history');
  commit('more', 'PS-2: See PS-1');
  check(/metadata/, '--commits', 'HEAD~..HEAD');
  commit('a', data);
  check(/metadata/, '--history');
  commit('b', 'English', '--author', `Velklish <user@${brand}.su>`);
  check(/metadata/, '--commits', 'HEAD~..HEAD');
  commit('c', ['LS', '-123'].join(''));
  check(/metadata/, '--commits', 'HEAD~..HEAD');
  commit('d', ['back', 'slop'].join(''));
  check(/metadata/, '--commits', 'HEAD~..HEAD');
  git('config', 'user.email', 'user@example.org');
  check(/noreply/, '--history');
});
test('regions cannot hide runtime text or be empty, nested or left open', () => {
  assert.deepEqual(authoringFindings('test/input.mts', data), []);
  for (const dir of ['bin', 'lib', 'src', 'schemas', 'templates', 'dist', 'docs']) {
    assert.ok(authoringFindings(`${dir}/a.ts`, data).length);
    assert.ok(authoringFindings(`${dir}/a.ts`, glyph).length);
  }
  for (const text of [
    data.replace(glyph, ''),
    data.slice(0, -5),
    data.replace(glyph, data),
    data.replace('parser fixture', ''),
  ])
    assert.ok(authoringFindings('test/a.js', text).length);
});
test('private vocabulary is forbidden even in fixture inputs and packed manifests', () => {
  const terms = [
    brand,
    brand + 'prod',
    brand + 'Example',
    brand + '.team',
    brand + '.su',
    brand + '.st',
    'nexus.' + brand,
    brand + '_KEY',
    secret,
    'kai' + 'ten',
    'team' + 'ly',
    'shm' + 'itter',
    'loads' + '_search',
    'cargos' + '-api',
    'cer' + 'berus',
    'agent' + '-workspace',
    'BL' + '-42',
    'LS' + '-24',
    '/Users' + '/person',
    ['', 'home', 'person'].join('/'),
  ];
  for (const term of terms)
    assert.ok([...organizationLeaks('test/a', term), ...originLeaks('test/a', term)].length, term);
  const dev = JSON.stringify({ devDependencies: { backslop: '1' } });
  assert.ok(trackerLeaks('package/node_modules/a/package.json', dev).length);
  assert.ok(trackerLeaks('package.json', dev).length);
  assert.ok(trackerLeaks('other-package.json', dev).length);
  assert.ok(trackerLeaks('package.json', JSON.stringify({ scripts: { lint: 'backslop' } })).length);
});
function packer(t: test.TestContext) {
  const { cwd, check } = fixture(t);
  return (entries: Record<string, unknown>, expected: RegExp | null, filename = 'sample.tgz') => {
    rmSync(path.join(cwd, 'package'), { force: true, recursive: true });
    for (const [file, body] of Object.entries(entries))
      put(
        cwd,
        `package/${file}`,
        typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body),
      );
    const file = path.join(cwd, filename);
    create({ file, cwd, gzip: true, sync: true, portable: true }, ['package']);
    check(expected, '--tarball', file);
  };
}
test('binary wheel bytes are opaque but their paths and adjacent text are audited', (t) => {
  const pack = packer(t);
  const manifest = { 'package.json': { name: 'sample', version: '1.2.3' } };
  for (const byte of [0, 0xff]) {
    const bytes = Buffer.concat([Buffer.of(byte), Buffer.from(glyph + secret)]);
    pack({ ...manifest, 'runtime/fixture.whl': bytes }, null);
    pack({ ...manifest, [`runtime/${glyph}.whl`]: bytes }, /Cyrillic path/);
    pack({ ...manifest, [`runtime/${secret}.whl`]: bytes }, /private service/);
    pack({ ...manifest, 'runtime/fixture.whl': bytes, 'runtime/notes.txt': glyph }, /Cyrillic authored text/);
  }
  pack({ ...manifest, 'runtime/text.whl': secret }, /private service/);
});
test('stable graph checks runtime fields only, including production lock rows', (t) => {
  const { cwd, git, check } = fixture(t);
  const version = '1.0.0-rc.3';
  const stable = {
    name: 'sample',
    version: '1.0.0',
    scripts: { example: `echo ${version}` },
    devDependencies: { tool: version },
  };
  const pack = packer(t);
  const root = { 'package.json': stable };
  pack({ ...root, 'package-lock.json': { packages: { 'node_modules/tool': { version, dev: true } } } }, null);
  for (const field of ['peerDependencies', 'optionalDependencies'])
    pack({ 'package.json': { ...stable, [field]: { child: version } } }, /release candidate/);
  const lock = { packages: { 'node_modules/child': { resolved: `https://example.org/child-${version}.tgz` } } };
  pack({ ...root, 'production-lock.json': lock }, /release candidate/);
  put(cwd, 'package.json', JSON.stringify(stable));
  put(cwd, 'package-lock.json', JSON.stringify(lock));
  git('add', '.');
  check(/release candidate/, '--staged');
  put(cwd, 'production-lock.json', JSON.stringify(lock));
  git('add', '.');
  check(/release candidate/, '--staged');
});
test('stable archives exclude release candidates in manifests, nested packages and locks', (t) => {
  const pack = packer(t);
  const stable = { name: 'sample', version: '1.2.3' };
  const candidate = { ...stable, dependencies: { child: '1.0.0-rc.2' } };
  pack({ 'package.json': candidate }, /release candidate/);
  pack({ 'package.json': { ...candidate, version: '1.2.3-rc.1' } }, null);
  for (const file of ['production-lock.json', 'package-lock.json', 'node_modules/child/package.json'])
    pack({ 'package.json': stable, [file]: { version: '1.2.3-rc.2' } }, /release candidate/);
  pack(
    {
      'package.json': stable,
      'node_modules/promptopack/node_modules/child/package.json': { name: 'child', version: '1.0.0-rc.2' },
    },
    /release candidate/,
    'promptospace-0.1.0-standalone.tgz',
  );
  pack({ 'package.json': stable, 'dist/index.js': glyph }, /Cyrillic/);
  pack({ 'package.json': stable, 'README.md': '[missing](other.md)' }, /relative link/);
});
test('only the pinned upstream protocol data is allowed, at either package depth', (t) => {
  const pack = packer(t);
  const table = `const TRANSLIT = {\n  '${glyph}': 'b',\n};`;
  for (const prefix of ['', 'node_modules/promptobus/']) {
    const filename = prefix ? 'sample-1.0.0-standalone.tgz' : 'promptobus-1.0.0.tgz';
    const manifest = { name: 'promptobus', version: busVersion };
    const key = prefix + 'package.json';
    const code = prefix + 'dist/protocol/addresses.js';
    const host = { name: 'sample', version: '1.0.0', dependencies: { promptobus: manifest.version } };
    const manifests = { 'package.json': host, [key]: manifest };
    const files = { ...manifests, [code]: table };
    pack(files, null, filename);
    pack(
      { ...files, [key]: { ...manifest, devDependencies: { backslop: '1' } } },
      /development tracker/,
      filename,
    );
    pack({ ...manifests, [prefix + 'dist/protocol.js']: table }, null, filename);
    pack({ ...manifests, [prefix + 'dist/protocol/other.js']: table }, /Cyrillic/, filename);
    pack({ ...files, [key]: { ...manifest, name: 'other' } }, /Cyrillic/, filename);
    pack({ ...files, [key]: { ...manifest, version: '97.0.0' } }, /Cyrillic/, filename);
    if (prefix) {
      pack({ ...files, [key]: { ...manifest, version: '0.40.2' } }, /Cyrillic/, filename);
      pack({ ...files, 'package.json': { ...host, dependencies: {} } }, /Cyrillic/, filename);
    }
    pack({ ...files, [code]: table + glyph }, /Cyrillic/, filename);
    pack({ ...files, [code]: table + secret }, /private service/, filename);
    pack({ ...files, [code]: table + brand }, /organization name/, filename);
    pack(
      { ...files, [key]: { ...manifest, devDependencies: { backslop: secret } } },
      /private service/,
      filename,
    );
  }
});
