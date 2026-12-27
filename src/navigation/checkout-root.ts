import { existsSync, mkdirSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { sameRepositoryUrl, type RouteHost } from './address.js';
import {
  isCloneDir,
  isDirectory,
  nsUnderZone,
  relativeInside,
  underTakenZoneName,
  WORKSPACE_DIRS,
} from './layout.js';
import { gitLaunchFailed } from './fresh.js';
import { runGitProbe, gitError, gitOutput, timedOut, GIT_LOCAL_TIMEOUT_MS } from './process.js';
import type { Candidate } from './fuzzy.js';
export function ensureWorkspaceDirs(root: string) {
  for (const name of WORKSPACE_DIRS) mkdirSync(path.join(root, name), { recursive: true });
}

export type NavigationProblem =
  | { code: 'empty' | 'search-disabled' | 'search-unavailable' | 'invalid-search' | 'not-found' | 'other' }
  | { code: 'ambiguous'; source: 'local' | 'remote' }
  | { code: 'reserved' | 'outside-zones' | 'unsafe-namespace' | 'not-checkout'; abs: string; exists: boolean }
  | { code: 'local-timeout'; abs: string; command: 'rev-parse'; timeoutMs: number }
  | { code: 'git-probe-terminated'; abs: string; signal: NodeJS.Signals }
  | { code: 'git-launch'; abs: string; command: 'rev-parse' | 'config'; detail: string }
  | { code: 'enclosing-repo'; abs: string; top: string; zone: (typeof WORKSPACE_DIRS)[number] };

export class NavigationError extends Error {
  constructor(
    message: string,
    readonly candidates: Candidate[] = [],
    readonly problem: NavigationProblem = { code: 'other' },
  ) {
    super(message);
  }
}

export function checkoutTopLevel(abs: string) {
  const result = runGitProbe(['-C', abs, 'rev-parse', '--show-toplevel'], { timeoutMs: GIT_LOCAL_TIMEOUT_MS });
  if (timedOut(result)) {
    throw new NavigationError(
      `Local Git rev-parse timed out after ${GIT_LOCAL_TIMEOUT_MS / 1000} s: ${abs}`,
      [],
      { code: 'local-timeout', abs, command: 'rev-parse', timeoutMs: GIT_LOCAL_TIMEOUT_MS },
    );
  }
  if (result.signal) {
    throw new NavigationError(`Local Git rev-parse terminated with ${result.signal}: ${abs}`, [], {
      code: 'git-probe-terminated',
      abs,
      signal: result.signal,
    });
  }
  if (gitLaunchFailed(result)) {
    const detail = gitError(result, undefined, false);
    throw new NavigationError(`Cannot start Git rev-parse for ${abs}: ${detail}`, [], {
      code: 'git-launch',
      abs,
      command: 'rev-parse',
      detail,
    });
  }
  const top = gitOutput(result);
  return top ? path.resolve(top) : null;
}

export function probeDisk(root: string, target: string, cwd = process.cwd()) {
  const abs = path.resolve(cwd, target);
  return {
    abs,
    nsPath: nsUnderZone(root, abs),
    exists: isDirectory(abs),
    reserved: underTakenZoneName(root, abs),
  };
}

export function realPath(abs: string) {
  try {
    return realpathSync(abs);
  } catch {
    return null;
  }
}

function workZone(root: string | null, abs: string | null, includeZoneRoot = false) {
  if (!root || !abs) return undefined;
  return WORKSPACE_DIRS.find((zone) => {
    const dir = path.join(root, zone);
    return (includeZoneRoot && dir === abs) || relativeInside(dir, abs) !== null;
  });
}

export function enclosingZone(root: string, abs: string, top: string | null) {
  if (!top) return null;
  const realRoot = realPath(root);
  const zone = workZone(path.resolve(root), path.resolve(abs), true) ?? workZone(realRoot, realPath(abs), true);
  return zone && !workZone(realRoot, realPath(top)) ? zone : null;
}

export class OriginError extends NavigationError {
  constructor(
    readonly reason: 'unreadable' | 'ambiguous' | 'missing' | 'mismatch',
    readonly abs: string,
    problem?: Extract<NavigationProblem, { code: 'git-launch' }>,
  ) {
    super(
      problem
        ? `Cannot start Git config for ${abs}: ${problem.detail}`
        : reason === 'unreadable'
          ? `Cannot read the origin of the existing clone: ${abs}`
          : reason === 'ambiguous'
            ? `The existing clone has more than one origin URL: ${abs}`
            : `Repository destination is already occupied by a different or unknown origin: ${abs}`,
      [],
      problem,
    );
  }
}

export function checkOrigin(abs: string, url: string, routeHost: RouteHost, { allowMissing = false } = {}) {
  if (!isCloneDir(abs)) return;
  const metadata = path.join(abs, '.git');
  const directory = isDirectory(metadata);
  const metadataOnly = directory && !existsSync(path.join(metadata, 'HEAD'));
  const local = directory && !metadataOnly ? ['--git-dir', metadata] : [];
  const scope = metadataOnly ? ['--file', path.join(metadata, 'config')] : [];
  const result = runGitProbe([
    '-C',
    abs,
    ...local,
    'config',
    ...scope,
    '--includes',
    '--null',
    '--get-all',
    'remote.origin.url',
  ]);
  if (gitLaunchFailed(result)) {
    throw new OriginError('unreadable', abs, {
      code: 'git-launch',
      abs,
      command: 'config',
      detail: gitError(result, undefined, false),
    });
  }
  const missing = result.status === 1 && !result.error && !result.signal && !result.stderr && !result.stdout;
  if (missing && allowMissing) return;
  if (missing) throw new OriginError('missing', abs);
  if (result.status !== 0 && !missing) throw new OriginError('unreadable', abs);
  const origins = result.status === 0 ? result.stdout.replace(/\0$/, '').split('\0') : [];
  if (origins.length > 1) throw new OriginError('ambiguous', abs);
  const origin = origins[0];
  if (!origin || !sameRepositoryUrl(origin, url, routeHost)) throw new OriginError('mismatch', abs);
}
