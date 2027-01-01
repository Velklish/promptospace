import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, readlinkSync } from 'node:fs';
import { posix as path } from 'node:path';

type Files = Map<string, string | null>;
type Rule = [string, RegExp | ((name: string, text: string) => boolean)];
type Dependencies = Record<string, string | Dependency>;
interface Dependency {
  version?: string;
  resolved?: string;
  dev?: boolean;
  packages?: Record<string, Dependency>;
  dependencies?: Dependencies;
  optionalDependencies?: Dependencies;
  peerDependencies?: Dependencies;
  requires?: Dependencies;
}

const brand = ['a', 'ti'].join('');
const ORGANIZATION: Rule[] = [
  ['organization name', new RegExp(`(?:^|[^a-z0-9])${brand}(?:[^a-z0-9]|prod|$)`, 'i')],
  ['organization prefix', new RegExp(`\\b${brand}(?=[A-Z])`)],
  ['organization domain', new RegExp(`${brand}\\.(?:su|st|team)\\b|nexus\\.${brand}`, 'i')],
  ['private namespace', /loads[_-]search|cargos-\x61pi|agent-\x77orkspace/i],
  ['private tool', /kai\x74en|tea\x6dly|shm\x69tter|cerb\x65rus/i],
];
export const absoluteOwnerHomePath = (_: string, text: string) => /\/(?:Users|home)\/[^\s/"'<>]+/u.test(text);
const FORBIDDEN: Rule[] = [
  ['private service', /context[-_]store/i],
  ['private issue', /\b(?:BL|LS)-\d+/i],
  ['owner home', absoluteOwnerHomePath],
];
const leaks = (rules: Rule[]) => (name: string, text: string) =>
  rules
    .filter(([, test]) => (typeof test === 'function' ? test(name, text) : test.test(text)))
    .map(([label]) => label);
export const organizationLeaks = leaks(ORGANIZATION);
export const originLeaks = leaks(FORBIDDEN);
const normalizedName = (name: string) => name.replace(/^(?:tarball:)?package\//, '');
const CYRILLIC = /[\u0400-\u04FF]/u;
const CYRILLIC_ALL = /[\u0400-\u04FF]/gu;
const REGION_START = /^\s*(?:\/\/|#|<!--)\s*english-authoring: input\b(.*)$/u;
const REGION_END = /^\s*(?:\/\/|#|<!--)\s*english-authoring: end\b/u;
const AUTHORING_SNAPSHOTS: [string | RegExp, RegExp][] = [];
const namesFile = (file: string | RegExp, name: string) =>
  file instanceof RegExp ? file.test(name) : file === name;
const blank = (span: string) => span.replace(CYRILLIC_ALL, '_');
const regionReason = (line: string) =>
  line
    .match(REGION_START)![1]
    .replace(/-->\s*$/u, '')
    .replace(/^\s*[—:-]?\s*/u, '')
    .trim();
/** Findings for one file: the first line of Cyrillic nothing excuses, and every malformed or empty region. */
const authoringFindings = (name: string, text: string) => {
  const normalized = normalizedName(name);
  const source = normalized;
  const excused = AUTHORING_SNAPSHOTS.filter(([file]) => namesFile(file, source)).reduce(
    (rest, [, span]) => rest.replace(span, blank),
    text,
  );
  const findings: string[] = [];
  const runtime = !/^(?:test|tests|fixtures)\//u.test(normalized);
  let open: { at: string; used: boolean } | null = null;
  const lines = excused.split('\n');
  for (const [index, line] of lines.entries()) {
    const at = `${name}:${index + 1}`;
    if (runtime && (REGION_START.test(line) || REGION_END.test(line))) {
      findings.push(`english-authoring region outside test data: ${at}`);
      continue;
    }
    if (REGION_START.test(line)) {
      if (open) findings.push(`english-authoring region opened inside another: ${at}`);
      if (!regionReason(line)) findings.push(`english-authoring region without a reason: ${at}`);
      open = { at, used: false };
      continue;
    }
    if (REGION_END.test(line)) {
      if (!open) findings.push(`english-authoring end without a region: ${at}`);
      else if (!open.used) findings.push(`english-authoring region excuses nothing: ${open.at}`);
      open = null;
      continue;
    }
    if (!open || !CYRILLIC.test(line)) continue;
    open.used = true;
    lines[index] = blank(line);
  }
  if (open) findings.push(`english-authoring region never closed: ${open.at}`);
  const first = lines.findIndex((line) => CYRILLIC.test(line));
  if (first >= 0) findings.push(`Cyrillic authored text: ${name}:${first + 1}`);
  return findings;
};
/** Snapshot entries that excuse no Cyrillic in the tracked tree: the list only shrinks with what it names. */
const staleAuthoringSnapshots = (texts: Map<string, string>) =>
  AUTHORING_SNAPSHOTS.filter(
    ([file, span]) =>
      ![...texts].some(([name, text]) => namesFile(file, name) && CYRILLIC.test(text.match(span)?.[0] ?? '')),
  ).map(([file]) => String(file));
export { authoringFindings, staleAuthoringSnapshots };

const manifestPath = /(?:^|\/)package\.json$/;
const lockPath = /(?:^|\/)(?:package-lock|production-lock|npm-shrinkwrap)\.json$/;
export function trackerLeaks(name: string, text: string) {
  return /\bbackslop\b|\b(?:PB|PP|PS)-(?:\d+|N)\b|docs\/(?:guides\/contributing\.md|backlog\/|archive\/|ROLES\.md)/i.test(
    text,
  )
    ? [`development tracker in ${name}`]
    : [];
}

// Only the upstream data literal, never a comment or arbitrary code between braces.
const pinnedBus = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).dependencies
  .promptobus;
const table = /\bconst TRANSLIT\s*=\s*\{(?:\s*['"]?[\u0400-\u04ff]['"]?\s*:\s*['"][a-z]*['"]\s*,?)+\s*\};/iu;
function vendorTable(name: string, files: Files, vendorVersion: string | undefined) {
  if (vendorVersion !== pinnedBus) return false;
  const match = /^(node_modules\/promptobus\/)?dist\/protocol(?:\/addresses)?\.js$/.exec(name);
  if (!match) return false;
  const manifest = JSON.parse(files.get((match[1] ?? '') + 'package.json') ?? '{}');
  return manifest.name === 'promptobus' && manifest.version === vendorVersion;
}

function checkLinks(name: string, text: string, paths: Set<string>) {
  if (!/\.(?:mdx?|[cm]?[jt]s)$/.test(name)) return [];
  const prose = (
    /\.mdx?$/.test(name)
      ? text
      : text
          .split('\n')
          .filter((l) => /^\s*(?:\/\/|\*)/.test(l))
          .join('\n')
  )
    .replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?^ {0,3}\1[ \t]*$/gm, '')
    .replace(/`[^`\n]*`/g, '');
  const failures = [];
  for (const match of prose.matchAll(
    /\[[^\]\n]*\]\((?:<([^>]+)>|([^\s)]+))(?:\s+"[^"]*")?\)|^ {0,3}\[[^\]]+\]:\s*(\S+)/gm,
  )) {
    const target = (match[1] ?? match[2] ?? match[3]).split(/[?#]/)[0];
    if (!target || /^[a-z][a-z+.-]*:|^\/\//i.test(target)) continue;
    const file = path.join(path.dirname(name), decodeURIComponent(target)).replace(/\/$/, '');
    if (target.startsWith('/') || !paths.has(file)) failures.push(`broken relative link: ${name} -> ${target}`);
  }
  return failures;
}

function unconditional(name: string, text: string) {
  return [...organizationLeaks(name, text), ...originLeaks(name, text)].map((label) => `${label}: ${name}`);
}

const candidate = (value: unknown) => typeof value === 'string' && /-rc\./i.test(value);
function runtimeCandidate(row: Dependency): boolean {
  if (candidate(row.version) || candidate(row.resolved)) return true;
  return (['dependencies', 'optionalDependencies', 'peerDependencies', 'requires'] as const).some((section) =>
    Object.values(row[section] ?? {}).some((spec) =>
      typeof spec === 'string' ? candidate(spec) : spec && !spec.dev && runtimeCandidate(spec),
    ),
  );
}
function hasCandidate(doc: Dependency) {
  return (
    runtimeCandidate(doc) || Object.values(doc.packages ?? {}).some((row) => !row.dev && runtimeCandidate(row))
  );
}

function decodeText(bytes: Buffer) {
  if (bytes.includes(0)) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch (error) {
    if (!(error instanceof Error && 'code' in error) || error.code !== 'ERR_ENCODING_INVALID_ENCODED_DATA')
      throw error;
    return null;
  }
}

function scan(files: Files, packed = false) {
  const paths = new Set(['.']);
  for (const name of files.keys()) {
    for (let p = name; !paths.has(p); p = path.dirname(p)) paths.add(p);
  }
  const root = JSON.parse(files.get('package.json') ?? '{}');
  const stable = /^\d+\.\d+\.\d+$/.test(root.version);
  if (packed && !/^\d+\.\d+\.\d+(?:-rc\.\d+)?$/.test(root.version))
    throw Error('Missing or invalid package version');
  const vendorVersion = root.name === 'promptobus' ? root.version : root.dependencies?.promptobus;
  const failures = [];
  for (const [name, text] of files) {
    failures.push(...unconditional(name, name));
    if (CYRILLIC.test(name)) failures.push(`Cyrillic path: ${name}`);
    if (packed) failures.push(...trackerLeaks('path', name));
    if (text === null) continue;
    failures.push(...unconditional(name, text));
    const authored = packed && vendorTable(name, files, vendorVersion) ? text.replace(table, blank) : text;
    failures.push(...authoringFindings(name, authored), ...checkLinks(name, text, paths));
    if (packed) failures.push(...trackerLeaks(name, text));
    const graph = name === 'package.json' || lockPath.test(name) || (packed && manifestPath.test(name));
    if (stable && graph && hasCandidate(JSON.parse(text)))
      failures.push(`release candidate in stable graph: ${name}`);
  }
  return failures;
}

async function archive(file: string) {
  const tar = await import('tar');
  const files: Files = new Map();
  let invalid;
  await tar.t({
    file,
    strict: true,
    onReadEntry(entry) {
      const name = normalizedName(entry.path);
      if (entry.type === 'Directory' && entry.path === 'package/') return;
      if (
        !entry.path.startsWith('package/') ||
        !name ||
        name.startsWith('/') ||
        name.includes('\\') ||
        name.split('/').includes('..') ||
        path.normalize(name) !== name ||
        files.has(name) ||
        (entry.type !== 'File' && entry.type !== 'Directory')
      ) {
        invalid = entry.path;
        return;
      }
      files.set(name, null);
      if (entry.type === 'Directory') return;
      const chunks: Buffer[] = [];
      entry.on('data', (chunk) => chunks.push(chunk));
      entry.on('end', () => files.set(name, decodeText(Buffer.concat(chunks))));
    },
  });
  if (invalid !== undefined) throw Error(`Invalid or duplicate archive entry: ${invalid}`);
  return files;
}

const gitBytes = (...args: string[]) => execFileSync('git', args, { maxBuffer: 128 * 1024 * 1024 });
const git = (...args: string[]) => gitBytes(...args).toString('utf8');
function checkout(staged: boolean) {
  const files: Files = new Map();
  for (const file of git('ls-files', '-z').split('\0').filter(Boolean)) {
    const bytes = staged
      ? gitBytes('show', `:${file}`)
      : lstatSync(file).isSymbolicLink()
        ? readlinkSync(file, { encoding: 'buffer' })
        : readFileSync(file);
    files.set(file, decodeText(bytes));
  }
  return files;
}
const owner = 'Velklish';
const email = `51789837+${owner}@users.noreply.github.com`;
function profile() {
  if (
    git('config', '--local', 'user.name').trim() !== owner ||
    git('config', '--local', 'user.email').trim() !== email
  )
    throw Error('Expected the repository owner and GitHub noreply address');
}
function history(range: string) {
  profile();
  if (git('rev-parse', '--is-shallow-repository').trim() !== 'false') throw Error('Full history required');
  const commits = git('rev-list', '--end-of-options', range, '--').split('\n').filter(Boolean);
  const failures = [];
  const blobs = new Map();
  for (const commit of commits) {
    const meta = git('show', '-s', '--format=%an%x00%ae%x00%cn%x00%ce%x00%B', commit);
    const [an, ae, cn, ce, message] = meta.split('\0');
    if (
      an !== owner ||
      cn !== owner ||
      ae !== email ||
      ce !== email ||
      CYRILLIC.test(meta) ||
      trackerLeaks('commit', message.replace(/^PS-[1-9]\d*: /, '')).length ||
      unconditional(commit, meta).length
    )
      failures.push(`forbidden commit metadata: ${commit}`);
    const files: Files = new Map();
    for (const row of git('ls-tree', '-rz', commit).split('\0').filter(Boolean)) {
      const tab = row.indexOf('\t');
      const [, type, id] = row.slice(0, tab).split(' ');
      if (type !== 'blob') throw Error('Unsupported tracked object');
      if (!blobs.has(id)) blobs.set(id, decodeText(gitBytes('cat-file', 'blob', id)));
      files.set(row.slice(tab + 1), blobs.get(id));
    }
    for (const finding of scan(files)) failures.push(`${commit}: ${finding}`);
  }
  console.log(`Checked ${commits.length} commits and trees`);
  return failures;
}
async function main(args: string[]) {
  const [mode, value] = args;
  if (args.length === 2 && mode === '--tarball') return scan(await archive(value), true);
  if (args.length === 2 && mode === '--commits') return history(value);
  if (args.length === 1 && mode === '--history') return history('HEAD');
  if (args.length === 1 && mode === '--staged') {
    profile();
    return scan(checkout(true));
  }
  if (!args.length) return scan(checkout(false));
  throw Error('Expected --staged, --tarball FILE, --history or --commits RANGE');
}
if (import.meta.main) {
  const failures = await main(process.argv.slice(2));
  for (const failure of failures) console.error(failure);
  if (failures.length) process.exitCode = 1;
  else console.log(`Public audit passed: ${process.argv[2] ?? 'tracked'}`);
}
