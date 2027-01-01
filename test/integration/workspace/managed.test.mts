import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, linkSync, lstatSync, readFileSync, realpathSync, symlinkSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { create } from 'tar';
import manifest from '../../../package.json' with { type: 'json' };
import {
  activeExtensions,
  createWorkspaceCli,
  readExtensionStore,
  removeExtensionFromStore,
  stageExtensionInstall,
  withExtensionStoreLock,
  type ExtensionStoreHost,
  type WorkspaceCliConfig,
} from 'promptospace';
import { put, scratch } from '../../support/fixtures.mts';

const url = 'https://example.test/extension.tgz';
const marker = '.agents/workspace.json';
const read = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
const v2 = { apiVersion: 2, id: 'notes', entry: 'main.mjs', commands: ['show'], doctorChecks: 1 };
const run = `({root, args, out, cliVersion}) => { out(JSON.stringify({root,args,cliVersion})); return 0; }`;
const code = `export default {apiVersion:2,id:'notes',commands:{show:{summary:'Show notes',run:${run}}},
  doctorChecks:[({root})=>[{severity:'warning',message:root ?? 'standalone'}]]};`;
function setup(t: test.TestContext, options: WorkspaceCliConfig = {}) {
  const home = realpathSync(scratch(t));
  const root = path.join(home, 'project');
  const base = path.join(home, '.agents/cli/promptospace');
  const store = path.join(base, 'extension-store');
  const folder = path.join(store, 'notes@1.0.0');
  const registry = path.join(base, 'extension-store.json');
  const cli = createWorkspaceCli({ home, ...options });
  const invoke =
    (cwd: string, expected = 0, app = cli) =>
    async (...args: string[]) => {
      const lines: string[] = [];
      const out = (line: string) => lines.push(line);
      const status = await app.run(args, { cwd, out, err: out });
      assert.equal(status, expected, lines.join('\n'));
      return lines.join('\n');
    };
  let bytes: Buffer;
  let metadata: unknown;
  const requests: string[] = [];
  const registryArchive = 'https://registry.npmjs.org/extension.tgz';
  t.mock.method(globalThis, 'fetch', async (address: string) => {
    requests.push(address);
    if (address === url || address === registryArchive) return new Response(new Uint8Array(bytes));
    if (
      ![
        'https://registry.npmjs.org/%40sample%2Fnotes',
        'https://example.test/registry/%40sample%2Fext-notes',
      ].includes(address)
    )
      return new Response(null, { status: 404 });
    return Response.json(metadata);
  });
  const pack = (
    body = code,
    manifest: object = { promptospace: v2 },
    {
      name = '@sample/notes',
      version = '1.0.0',
      latest = version,
      tarball = registryArchive,
      integrityOverride,
    }: {
      name?: string;
      version?: string;
      latest?: string | null;
      tarball?: string;
      integrityOverride?: string;
    } = {},
  ) => {
    const cwd = scratch(t);
    put(cwd, 'package/package.json', JSON.stringify({ name, version, ...manifest }));
    put(cwd, 'package/main.mjs', body);
    put(cwd, 'package/data/nested.txt', 'text');
    const file = path.join(cwd, 'archive.tgz');
    create({ file, cwd, gzip: true, portable: true, sync: true }, ['package']);
    bytes = readFileSync(file);
    const integrity = 'sha512-' + createHash('sha512').update(bytes).digest('base64');
    metadata = {
      name,
      'dist-tags': latest ? { latest } : {},
      versions: { [version]: { name, version, dist: { integrity: integrityOverride ?? integrity, tarball } } },
    };
    return ['extension', 'add', url, '--integrity', integrity];
  };
  return {
    home,
    root,
    base,
    folder,
    registry,
    store,
    invoke,
    requests,
    reserved: cli.reservedCommands,
    pack,
    inside: invoke(root),
    outside: invoke(home),
    fail: invoke(home, 1),
  };
}

test('only explicit or standalone installs run outside; doctor owns checks in all four contexts', async (t) => {
  const { root, home, inside, outside, fail, invoke, pack } = setup(t);
  await outside(...pack());
  assert.match(await fail('show'), /Unknown command/);
  assert.deepEqual(JSON.parse(await outside('--extension', 'notes', 'show', 'now')), {
    root: null,
    args: ['now'],
    cliVersion: manifest.version,
  });
  await outside('extension', 'enable', 'notes', '--standalone');
  await outside('init', root);
  assert.match(await invoke(root, 1)('show'), /Unknown command/);
  await inside('extension', 'enable', 'notes');
  await inside('sync');
  const check = (text: string, message: string, checks = 1) => {
    const doc = JSON.parse(text);
    assert.equal(doc.checks, checks);
    assert.deepEqual(doc.warnings, [message]);
    assert.deepEqual(doc.extensionIssues, [{ severity: 'warning', message, extensionId: 'notes' }]);
  };
  check(await inside('doctor'), root);
  assert.deepEqual(JSON.parse(await inside('smoke')), { root, checks: 0, issues: [], warnings: [] });
  check(await outside('doctor'), 'standalone');
  const host = createWorkspaceCli({ home, diagnose: async () => ['host issue'] });
  const combined = await invoke(root, 1, host)('doctor');
  check(combined, root, 2);
  assert.deepEqual(JSON.parse(combined).issues, ['host issue']);
  put(root, marker, JSON.stringify({ ...read(path.join(root, marker)), tools: [] }));
  check(await inside('doctor'), root);
  await outside('extension', 'disable', 'notes', '--standalone');
  assert.equal(JSON.parse(await outside('doctor')).checks, 0);
  await inside('extension', 'disable', 'notes');
  assert.equal(JSON.parse(await inside('doctor')).checks, 0);
});

test('the store verifies registry and URL integrity, rejects links and checks the full tree before import', async (t) => {
  const { home, store, registry, folder, pack, outside, fail, root, inside } = setup(t, {
    policy: { extensionScope: '@sample' },
  });
  const loaded = path.join(home, 'loaded');
  const body = `import {writeFileSync} from 'node:fs'; writeFileSync(${JSON.stringify(loaded)},'yes'); ${code}`;
  const bad = 'sha512-' + Buffer.alloc(64).toString('base64');
  pack(body, undefined, { integrityOverride: bad });
  const add = ['extension', 'add', 'notes', '--version', '1.0.0', '--standalone'];
  assert.match(await fail('extension', 'add', url), /--integrity/);
  assert.match(await fail('extension', 'add', '@other/notes'), /scope/);
  assert.match(await fail(...add), /integrity mismatch/);
  assert(!existsSync(registry));
  pack(body);
  const orphan = put(store, '.staging-abandoned/partial', 'x');
  await outside(...add);
  assert(!existsSync(orphan));
  const doc = read(registry);
  assert.equal(doc.confirmedRoot, store);
  assert.equal(doc.schemaVersion, 2);
  assert.match(doc.installed.notes.treeSha256, /^[a-f0-9]{64}$/);
  if (process.getuid) assert.equal(lstatSync(folder).mode & 0o777, 0o700);
  const file = path.join(folder, 'data/nested.txt');
  const alias = path.join(home, 'link');
  linkSync(file, alias);
  assert.match(await fail('show'), /Unsafe/);
  unlinkSync(alias);
  const link = path.join(folder, 'extra');
  symlinkSync(file, link);
  assert.match(await fail('show'), /Unsafe/);
  unlinkSync(link);
  await outside('init', root);
  await inside('extension', 'enable', 'notes');
  put(folder, 'data/nested.txt', 'evil');
  await inside('status');
  assert.throws(() => readExtensionStore({ home, cli: 'promptospace', config: {} }), /reinstall/);
  assert.match(await fail('show'), /reinstall/);
  assert(!existsSync(loaded));
  put(folder, 'data/nested.txt', 'text');
  await outside('show');
  assert(existsSync(loaded));
});

test('a scoped registry serves packuments and only explicit versions can select a candidate', async (t) => {
  const { pack, requests, outside, fail, registry } = setup(t, {
    policy: {
      extensionScope: '@sample',
      extensionRegistryUrl: 'https://example.test/registry///',
      extensionPackagePrefix: 'ext-',
      hostExtensionManifestKey: 'hostPlugin',
    },
  });
  const add = ['extension', 'add'];
  const pkg = { name: '@sample/ext-notes', tarball: url };
  const endpoint = 'https://example.test/registry/%40sample%2Fext-notes';
  assert.match(await fail(...add, '@sample/notes'), /scope/);
  assert.deepEqual(requests, []);
  pack(code, { hostPlugin: v2 }, pkg);
  await outside(...add, 'notes');
  assert.deepEqual(requests, [endpoint, url]);
  assert.equal(read(registry).installed.notes.package, pkg.name);
  assert.equal(JSON.parse(await outside('--extension', 'notes', 'show')).root, null);
  const version = '1.1.0-rc.1';
  pack(code, undefined, { ...pkg, version });
  assert.match(await fail(...add, 'notes'), /stable latest/);
  assert.match(await fail(...add, 'notes', '--version', '1.0.0'), /identity/);
  await outside(...add, pkg.name, '--version', version);
  assert.equal(read(registry).installed.notes.activeVersion, version);
  pack(code, undefined, { ...pkg, latest: null });
  assert.match(await fail(...add, 'notes'), /stable latest/);
  pack(code, undefined, { ...pkg, tarball: 'https://elsewhere.test/notes.tgz' });
  assert.match(await fail(...add, 'notes'), /registry origin/);
  pack(code, undefined, { ...pkg, tarball: 'http://example.test/notes.tgz' });
  assert.match(await fail(...add, 'notes'), /Expected HTTPS/);
  assert.deepEqual(requests.slice(-3), [endpoint, endpoint, endpoint]);
});

test('hosts can install, activate and remove under one lock without writing a workspace', async (t) => {
  const { home, root, base, pack, outside, reserved, store } = setup(t);
  const host: ExtensionStoreHost = { home, cli: 'promptospace', config: {} };
  const confirmedRoot = path.join(base, 'extensions');
  const packages = ['notes', 'older'];
  put(base, 'extensions.json', JSON.stringify({ confirmedRoot, packages }));
  for (const name of packages) {
    put(
      confirmedRoot,
      `${name}/package.json`,
      JSON.stringify({ name, promptospace: { apiVersion: 1, commands: [], entry: 'main.mjs' } }),
    );
    put(confirmedRoot, `${name}/main.mjs`, "throw Error('Legacy code must not run')");
  }
  await outside('init', root);
  const workspace = path.join(root, marker);
  const before = readFileSync(workspace, 'utf8');
  const integrity = pack().at(-1);
  assert.deepEqual(readExtensionStore(host).legacyIds, packages);
  const expired = await withExtensionStoreLock(host, async (lock) => {
    await assert.rejects(
      withExtensionStoreLock(host, () => assert.fail('Second writer admitted')),
      /locked/,
    );
    const installed = await stageExtensionInstall(lock, { spec: url, integrity, reserved });
    const snapshot = readExtensionStore(host);
    assert.equal(snapshot.confirmedRoot, store);
    assert.deepEqual(snapshot.installed.notes, installed);
    assert.deepEqual(snapshot.legacyIds, ['older']);
    const { extensions, missing } = await activeExtensions(host, reserved, false, ['notes']);
    assert.deepEqual(missing, []);
    assert.equal(extensions[0].commands?.show.summary, 'Show notes');
    assert.equal(readFileSync(workspace, 'utf8'), before);
    removeExtensionFromStore(lock, 'notes');
    return lock;
  });
  assert.throws(() => removeExtensionFromStore(expired, 'notes'), /expired/);
  assert.deepEqual(readExtensionStore(host).installed, {});
  assert.deepEqual(readExtensionStore(host).legacyIds, packages);
  assert.equal(readFileSync(workspace, 'utf8'), before);
});

test('workspace and module validators cannot shadow core or forbidden keys', async (t) => {
  const { pack, fail, registry } = setup(t);
  for (const [field, keys] of Object.entries({
    workspaceValidators: ['tools', 'nodeVersion', 'schemaVersion', 'extensions'],
    moduleValidators: [
      'baseContract',
      'machineHooks',
      'externalSkills',
      'installer',
      'ownerNamespace',
      'legacyStableHomeKey',
    ],
  })) {
    for (const key of keys) {
      const archive = pack(code, { promptospace: { ...v2, [field]: [key] } });
      assert.equal(await fail(...archive), `Reserved validator: ${key}`);
    }
  }
  assert(!existsSync(registry));
});

test('validator exports must be functions keyed exactly as declared', async (t) => {
  const { pack, outside, fail } = setup(t);
  const invalid = ["[{key:'notes', validate(){return []}}]", '{other(){return []}}', '{notes:true}'];
  for (const [index, validators] of invalid.entries()) {
    const body = `export default {apiVersion:2,id:'notes',moduleValidators:${validators}}`;
    const promptospace = { apiVersion: 2, id: 'notes', entry: 'main.mjs', moduleValidators: ['notes'] };
    await outside(...pack(body, { promptospace }, { version: `1.0.${index}` }), '--standalone');
    assert.match(await fail('help'), /contract mismatch/);
  }
});

test('declarations are checked as a batch and export mismatches stop dispatch', async (t) => {
  const { pack, outside, fail } = setup(t);
  await outside(...pack(code, { promptospace: { ...v2, commands: ['other'] } }), '--standalone');
  assert.match(await fail('other'), /contract mismatch/);
  assert.match(
    await fail(...pack(code, { promptospace: { ...v2, id: 'another', commands: ['other'] } })),
    /Reserved command/,
  );
  assert.match(
    await fail(...pack(code, { promptospace: { ...v2, id: 'another', commands: ['sync'] } })),
    /Reserved command/,
  );
});

test('workspace consent survives forced removal and missing extensions do not block status', async (t) => {
  const { root, home, outside, pack, invoke, inside, fail } = setup(t);
  await outside(...pack());
  const other = path.join(home, 'other');
  for (const dir of [root, other]) {
    await outside('init', dir);
    await invoke(dir)('extension', 'enable', 'notes');
  }
  const blocked = await fail('extension', 'remove', 'notes');
  for (const dir of [root, other]) assert(blocked.includes(dir));
  await outside('extension', 'remove', 'notes', '--force');
  assert.deepEqual(JSON.parse(await outside('extension', 'list', '--json')), []);
  assert.equal(JSON.parse(await inside('status')).root, root);
  put(
    root,
    'module.json',
    JSON.stringify({ name: 'demo', schemaVersion: 3, version: '1.0.0', minCli: '0.1.0' }),
  );
  for (const args of [['sync'], ['doctor'], ['modules', 'lint']])
    assert.match(await invoke(root, 1)(...args), /extension-not-installed: notes/);
  await inside('extension', 'disable', 'notes');
  put(root, marker, JSON.stringify({ ...read(path.join(root, marker)), extensions: [url] }));
  assert.match(await invoke(root, 1)('status'), /extension id/);
});

test('standalone base lint provides a null selection and requires declared validators on demand', async (t) => {
  const { root, outside, fail, pack, inside, invoke } = setup(t, {
    workspace: { teamName: 'example' },
    policy: { passthroughWorkspaceKeys: ['teamName'], hostExtensionManifestKey: 'hostPlugin' },
  });
  const manifest = {
    schemaVersion: 3,
    role: 'base',
    name: 'core',
    version: '1.0.0',
    minCli: '0.1.0',
    declaredExtensions: ['notes'],
    notes: 'ok',
  };
  await outside('init', root);
  put(root, 'module.json', JSON.stringify(manifest));
  const lint = ['modules', 'lint', root];
  assert.match(await outside(...lint), /Extension not loaded/);
  assert.match(await fail(...lint, '--require-extensions'), /Extension not loaded/);
  const body = `export default {apiVersion:2,id:'notes',
    moduleValidators:{notes(value,ctx){return value==='ok' && ctx.baseSelection===null?[]:[{message:'Unexpected selection'}]}},
    workspaceValidators:{teamName(value,ctx){return value==='example' && ctx.cli==='promptospace'?[]:[{message:'Invalid team'}]}}}`;
  await outside(
    ...pack(body, {
      hostPlugin: {
        apiVersion: 2,
        id: 'notes',
        entry: 'main.mjs',
        moduleValidators: ['notes'],
        workspaceValidators: ['teamName'],
      },
    }),
    '--standalone',
  );
  assert.equal(await outside(...lint, '--require-extensions'), '');
  await outside('help');
  await inside('extension', 'enable', 'notes');
  await inside('inventory');
  const doc = read(path.join(root, marker));
  assert.equal(doc.teamName, 'example');
  put(root, marker, JSON.stringify({ ...doc, teamName: 0 }));
  assert.match(await invoke(root, 1)('inventory'), /Invalid team/);
});

test('legacy package names normalize before import and legacy checks produce errors', async (t) => {
  const { root, home, invoke, outside } = setup(t);
  await outside('init', root);
  const installRoot = path.join(home, 'legacy');
  const packages = ['@sample/simple_notes', 'simple-notes'];
  const loaded = path.join(home, 'loaded');
  for (const name of packages) {
    put(
      installRoot,
      `${name}/package.json`,
      JSON.stringify({ name, promptospace: { apiVersion: 1, commands: [], entry: 'main.mjs' } }),
    );
    put(
      installRoot,
      `${name}/main.mjs`,
      `import {writeFileSync} from 'node:fs'; writeFileSync(${JSON.stringify(loaded)},'yes'); export default {apiVersion:1,commands:{},doctorChecks:[()=>['legacy issue']]}`,
    );
  }
  const app = createWorkspaceCli({ home, extensions: { installRoot, confirmedRoot: installRoot, packages } });
  assert.match(await invoke(root, 1, app)('help'), /Duplicate extension id/);
  assert(!existsSync(loaded));
  packages.pop();
  const result = JSON.parse(await invoke(root, 1, app)('doctor'));
  assert.deepEqual(result.extensionIssues, [
    { severity: 'error', extensionId: 'simple-notes', message: 'legacy issue' },
  ]);
});

test('legacy workspace consent, host commands and module validators coexist with a separate store', async (t) => {
  const { base, root, inside, outside, pack, invoke } = setup(t, {
    policy: {
      hostExtensionManifestKey: 'hostPlugin',
      hostWorkspaceExtensionsKey: 'plugins',
      passthroughWorkspaceKeys: ['plugins'],
    },
  });
  const meta = { apiVersion: 1, id: 'notes', command: 'note', moduleSchema: 'notes', entry: 'main.mjs' };
  const manifest = { hostPlugin: meta };
  const body = `export default {apiVersion:1,id:'notes',command:{name:'note',summary:'Note',run(args,ctx){ctx.out(args[0]+ctx.root);return 0}},
    moduleSchema:{key:'notes',validate(value,ctx){if(!ctx.baseSelection)throw Error('Missing base');return [{message:'legacy called'}]}}}`;
  const legacy = path.join(base, 'extensions');
  const original = JSON.stringify({ confirmedRoot: legacy, packages: ['notes'] });
  const consent = put(base, 'extensions.json', original);
  put(legacy, 'notes/package.json', JSON.stringify(manifest));
  const source = put(legacy, 'notes/main.mjs', body);
  await outside('init', root);
  assert.equal(await inside('note', 'a'), 'a' + root);
  const doc = read(path.join(root, marker));
  put(root, marker, JSON.stringify({ ...doc, plugins: [] }));
  assert.doesNotMatch(await inside('help'), /\n  note\b/);
  put(root, marker, JSON.stringify({ ...doc, plugins: ['notes'], extensions: [] }));
  assert.doesNotMatch(await inside('help'), /\n  note\b/);
  await outside(...pack(body, manifest), '--standalone');
  put(root, marker, JSON.stringify(doc));
  assert.doesNotMatch(await inside('help'), /\n  note\b/);
  await inside('extension', 'enable', 'notes');
  assert.equal(await inside('note', 'b'), 'b' + root);
  assert.match(await invoke(path.dirname(root), 1)('note'), /Workspace required/);
  const module = {
    schemaVersion: 3,
    role: 'base',
    name: 'core',
    version: '1.0.0',
    minCli: '0.1.0',
    declaredExtensions: ['notes'],
    notes: {},
  };
  put(root, 'module.json', JSON.stringify(module));
  assert.match(await outside('modules', 'lint', root), /legacy-validator-requires-workspace: notes/);
  put(root, '.agents/base/module.json', JSON.stringify(module));
  put(
    root,
    marker,
    JSON.stringify({
      ...doc,
      extensions: ['notes'],
      modules: [{ role: 'base', name: 'core', repo: 'https://example.test/core', tag: '1.0.0' }],
    }),
  );
  assert.match(await invoke(root, 1)('modules', 'lint', '--require-extensions'), /legacy called/);
  assert.equal(readFileSync(consent, 'utf8'), original);
  assert.equal(readFileSync(source, 'utf8'), body);
});
