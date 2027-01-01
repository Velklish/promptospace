import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { create, extract } from 'tar';
import { read, encode } from './production-lock.mts';

const run = promisify(execFile);
const temp = realpathSync(mkdtempSync(path.join(tmpdir(), 'pspace-smoke-')));
const base = read('package.json').version;
const archive = path.resolve(`release/promptospace-${base}-standalone.tgz`);
const home = path.join(temp, 'empty home');
const cache = path.join(temp, 'npm-cache');
const workspace = path.join(home, 'Promptospace');
const bin = path.join(home, '.agents/bin');
const store = path.join(home, '.agents/cli/promptospace');
const active = () => read(path.join(store, 'current.json')).version;
const requests: string[] = [];
const files = new Map<string, Buffer | string>();
const stable = '800.10.0';
const candidate = '801.0.0-rc.3';
const previous = '0.2.0';
let endpoint: string;

async function mockVersion(version: string) {
  const parent = path.join(temp, 'package');
  for (const file of ['package.json', 'production-lock.json']) {
    const target = path.join(parent, file);
    const doc = read(target);
    doc.version = version;
    if (doc.packages) doc.packages[''].version = version;
    writeFileSync(target, encode(doc));
  }
  const filename = `promptospace-${version}-standalone.tgz`;
  const file = path.join(temp, filename);
  await create({ cwd: temp, file, portable: true, gzip: true }, ['package']);
  const bytes = readFileSync(file);
  const sum = createHash('sha256').update(bytes).digest('hex');
  files.set('/' + version + '/' + filename, bytes);
  files.set('/' + version + '/SHA256SUMS', sum + '  ' + filename + '\n');
}

function release(version: string, prerelease: boolean) {
  return {
    tag_name: 'v' + version,
    prerelease,
    draft: false,
    assets: ['SHA256SUMS', `promptospace-${version}-standalone.tgz`].map((name) => ({
      name,
      browser_download_url: endpoint + '/' + version + '/' + name,
    })),
  };
}

const server = createServer((request, response) => {
  const { pathname } = new URL(request.url!, endpoint);
  requests.push(pathname);
  if (pathname === '/releases')
    return response.end(
      encode([
        release('802.0.0', true),
        release(candidate, true),
        release('800.2.0', false),
        release(stable, false),
      ]),
    );
  if (pathname === '/releases/tags/v' + candidate) return response.end(encode(release(candidate, true)));
  if (pathname === '/releases/tags/v' + previous) return response.end(encode(release(previous, false)));
  if (!files.has(pathname)) response.writeHead(404);
  response.end(files.get(pathname));
});

async function smoke() {
  for (const dir of [home, cache]) mkdirSync(dir);
  const guard = path.join(temp, 'offline.mjs');
  const log = path.join(temp, 'blocked');
  writeFileSync(
    guard,
    `
    import net from 'node:net';
    import {appendFileSync} from 'node:fs';
    const connect = net.Socket.prototype.connect;
    net.Socket.prototype.connect = function(...args) {
      const first = Array.isArray(args[0]) ? args[0][0] : args[0];
      if (!first?.path && first?.host !== '127.0.0.1') {
        appendFileSync(process.env.BLOCKED, String(first?.host));
        throw Error('External connection refused');
      }
      return connect.apply(this, args);
    };
  `,
  );
  writeFileSync(path.join(temp, 'npm'), '#!/bin/sh\necho npm >> "$BLOCKED"\nexit 1\n', { mode: 0o755 });
  const env = {
    HOME: home,
    TMPDIR: temp,
    PATH: [bin, temp, path.dirname(process.execPath), '/usr/bin', '/bin'].join(path.delimiter),
    NODE_OPTIONS: '--import=' + pathToFileURL(guard).href,
    BLOCKED: log,
    PSPACE_NODE: process.execPath,
    npm_config_offline: 'true',
    npm_config_registry: 'http://127.0.0.1:9',
    npm_config_cache: cache,
    PSPACE_RELEASES_URL: endpoint + '/releases',
  };
  const exec = async (command: string, ...args: string[]) => {
    const result = await run(command, args, { cwd: home, env, timeout: 30000 });
    console.log(command, ...args, 'exit 0');
    return result.stdout.trim();
  };
  const cli = (...args: string[]) => exec('pspace', '--root', workspace, ...args);
  assert.deepEqual(readdirSync(home), []);
  assert.deepEqual(readdirSync(cache), []);
  await exec(path.resolve('release/install.sh'), archive);
  assert.equal(active(), base);
  assert.equal(await exec('pspace', 'installation'), path.join(store, base));
  assert.equal(await exec('pspace', '--version'), base);
  await exec('pspace', 'update', '--version', previous);
  const old = await exec('pspace', 'init', 'existing');
  const marker = (root: string) => readFileSync(path.join(root, '.agents/workspace.json'), 'utf8');
  const original = marker(old);
  assert.equal(JSON.parse(original).schemaVersion, undefined);
  await exec('pspace', 'rollback');
  assert.equal(await exec('pspace', 'init'), workspace);
  const other = await exec('pspace', 'init', 'other');
  const documents = new Map([
    [old, original],
    [workspace, marker(workspace)],
    [other, marker(other)],
  ]);
  for (const root of [workspace, other]) {
    const doc = JSON.parse(marker(root));
    assert.equal(doc.version, 1);
    assert.equal(doc.schemaVersion, 3);
  }
  for (const version of [base, previous, base]) {
    if ((await cli('--version')) !== version) await cli('rollback');
    assert.equal(await cli('--version'), version);
    for (const [root, document] of documents) {
      assert.equal(JSON.parse(await exec('pspace', '--root', root, 'status')).root, root);
      assert.equal(marker(root), document);
    }
  }
  const save = (relative: string, text: string) => {
    const file = path.join(workspace, relative);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  };
  save('skills.local/sample/SKILL.md', '---\nname: sample\ndescription: Local sample\n---\nSummarize files.\n');
  save('subagents.local/helper.yaml', 'name: helper\ndescription: Read files\nprompt: Summarize the file.\n');
  save(
    'mcp.local.json',
    encode({ mcpServers: { local: { type: 'stdio', command: 'node', env: { KEY: '${MCP_SECRET_TEST}' } } } }),
  );
  save('.env', 'MCP_SECRET_TEST=example-value\n');
  await cli('sync');
  await cli('prepare');
  const inventory: Record<'skills' | 'subagents' | 'mcp', { name: string }[]> = JSON.parse(
    await cli('inventory'),
  );
  assert.ok(inventory.skills.some((item) => item.name === 'sample'));
  assert.ok(inventory.subagents.some((item) => item.name === 'helper'));
  assert.ok(inventory.mcp.some((item) => item.name === 'local'));
  assert.match(readFileSync(path.join(workspace, '.codex/config.toml'), 'utf8'), /promptospace-local/);
  assert.doesNotMatch(await cli('rules'), /skills\.local\/sample/);
  const busVersion = read('package.json').dependencies.promptobus;
  assert.equal(await cli('promptobus', '--version'), `promptospace promptobus ${busVersion}`);
  assert.equal(JSON.parse(await cli('status')).active, base);
  assert.deepEqual(JSON.parse(await cli('doctor')).issues, []);
  for (const name of ['node_modules', 'package.json', 'package-lock.json'])
    assert(!existsSync(path.join(workspace, name)));
  const hooks = () => readFileSync(path.join(workspace, '.codex/hooks.json'), 'utf8');
  const initial = hooks();
  assert(initial.includes(path.join(bin, 'promptospace')));
  assert(!initial.includes('/cli/'));
  await cli('update');
  assert.equal(active(), stable);
  assert.equal(await cli('--version'), stable);
  assert(!requests.some((url) => url.includes('-rc.') || url.includes('802.')));
  await cli('update', '--version', candidate);
  assert.equal(active(), candidate);
  await cli('sync');
  assert.equal(hooks(), initial);
  await cli('rollback');
  assert.equal(await cli('--version'), stable);
  const command = JSON.parse(initial).hooks.Stop[0].hooks[0].command;
  await run('/bin/sh', ['-c', command.replace(/guard$/, '--version')], {
    cwd: workspace,
    env: { ...env, PATH: '' },
    timeout: 10000,
  });
  assert(!existsSync(log), 'Blocked outbound traffic or npm launch');
  assert.deepEqual(readdirSync(cache), []);
  console.log('Cold start passed. Registry requests: 0. Cache entries: 0. Local requests:', requests);
}

try {
  const filename = `promptospace-${previous}-standalone.tgz`;
  const fixture = path.resolve('release/inputs', filename);
  const bytes = readFileSync(fixture);
  const digest = createHash('sha256').update(bytes).digest('hex');
  assert.equal(digest, 'c9c22e454b76f8e01cf113d22fd3d3003d054f3b2983e4e181f929f57d747fb1');
  files.set(`/${previous}/${filename}`, bytes);
  files.set(`/${previous}/SHA256SUMS`, `${digest}  ${filename}\n`);
  await extract({ file: fixture, cwd: temp, strict: true });
  await mockVersion(stable);
  rmSync(path.join(temp, 'package'), { recursive: true });
  await extract({ file: archive, cwd: temp, strict: true });
  await mockVersion(candidate);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert(address && typeof address !== 'string');
  endpoint = 'http://127.0.0.1:' + address.port;
  await smoke();
} finally {
  server.close();
  rmSync(temp, { recursive: true, force: true });
}
