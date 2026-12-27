import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import path from 'node:path';

export const GIT_NET_TIMEOUT_MS = 30_000;
export const GIT_LOCAL_TIMEOUT_MS = 5_000;
export const GIT_CLONE_TIMEOUT_MS = 300_000;
export const GIT_MAX_OUTPUT = 32 * 1024 * 1024;

export interface GitAuth {
  args: string[];
  env: NodeJS.ProcessEnv;
  secret?: string | null;
}
type ProcessResult = {
  error?: NodeJS.ErrnoException;
  signal?: NodeJS.Signals | null;
  status?: number | null;
  stderr?: string | Buffer | null;
};
export type GitResult =
  | { ok: true }
  | { ok: false; err: string; reason: 'timeout' | 'occupied' | 'git'; previous?: string };
export type GitFailure = Exclude<GitResult, { ok: true }>;
export interface Options {
  auth?: GitAuth;
  timeoutMs?: number;
}

export function gitRun(
  args: string[],
  { auth, timeoutMs = GIT_NET_TIMEOUT_MS, inherit = false }: Options & { inherit?: boolean } = {},
) {
  return spawnSync('git', [...(auth?.args ?? []), ...args], {
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: GIT_MAX_OUTPUT,
    killSignal: 'SIGKILL',
    stdio: ['ignore', inherit ? 'inherit' : 'pipe', 'pipe'],
    env: { ...process.env, ...auth?.env, GIT_TERMINAL_PROMPT: '0' },
  });
}

export const gitOutput = (r: { status: number | null; stdout?: string | null }) =>
  r.status === 0 ? (r.stdout ?? '').trim() : null;
export const timedOut = (r: ProcessResult | null | undefined) => r?.error?.code === 'ETIMEDOUT';

export function gitError(r: ProcessResult, auth?: GitAuth, full = true) {
  const stderr = String(r.stderr ?? '').trim();
  const text =
    (full
      ? stderr
      : stderr
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean)
          .at(-1)) ||
    r.error?.message ||
    `git exited ${r.status}`;
  return auth?.secret ? text.replaceAll(auth.secret, '***') : text;
}

export function gitToplevel(dir: string) {
  const top = gitOutput(gitRun(['-C', dir, 'rev-parse', '--show-toplevel']));
  return top ? path.resolve(top) : null;
}

export function repoHead(dir: string) {
  const top = gitToplevel(dir);
  if (!top || realpathSync(top) !== realpathSync(dir)) return null;
  return gitOutput(gitRun(['-C', dir, 'rev-parse', 'HEAD'])) || null;
}

export function fetchTarget(dir: string) {
  return gitOutput(gitRun(['-C', dir, 'remote', 'get-url', 'origin'])) || 'origin';
}

export function gitLsRemoteTags(url: string, options: Options = {}) {
  const out = gitOutput(
    gitRun(['ls-remote', '--tags', '--refs', '--', url], { timeoutMs: 20_000, ...options }),
  );
  return out === null
    ? null
    : out
        .split('\n')
        .map((line) => /^\S+\trefs\/tags\/(.+)$/.exec(line)?.[1])
        .filter((tag) => tag !== undefined);
}

export function cloneError(r: ProcessResult, auth: GitAuth | undefined, timeoutMs: number): GitFailure {
  return timedOut(r)
    ? { ok: false, reason: 'timeout', err: `Git clone timed out after ${timeoutMs / 1000} s` }
    : { ok: false, reason: 'git', err: gitError(r, auth) };
}

export function gitClone(
  url: string,
  dest: string,
  { auth, branch, depth, timeoutMs = GIT_CLONE_TIMEOUT_MS }: Options & { branch?: string; depth?: number } = {},
): GitResult {
  const args = ['clone', '--quiet'];
  if (depth) args.push('--depth', String(depth));
  if (branch) args.push('--branch', branch);
  const r = gitRun([...args, '--', url, dest], { auth, timeoutMs, inherit: true });
  return r.status === 0 ? { ok: true } : cloneError(r, auth, timeoutMs);
}

export function gitFetch(
  dir: string,
  target: string,
  refs: string[],
  options: Options & { flags?: string[] } = {},
) {
  return gitRun(['-C', dir, 'fetch', '--quiet', ...(options.flags ?? []), '--', target, ...refs], options);
}

export type RefFetchResult =
  | { ok: true }
  | { ok: false; status: number | null; timedOut: boolean; detail: string };

export function fetchRepositoryRef(
  dir: string,
  ref: string,
  { depth = 1, ...options }: Options & { depth?: number } = {},
): RefFetchResult {
  const flags = depth ? ['--depth', String(depth)] : [];
  const r = gitFetch(dir, fetchTarget(dir), [ref], { ...options, flags });
  return r.status === 0
    ? { ok: true }
    : { ok: false, status: r.status, timedOut: timedOut(r), detail: gitError(r, options.auth) };
}

export function childProcessDenied(
  error: unknown,
): error is Error & { code: 'ERR_ACCESS_DENIED'; permission: 'ChildProcess' } {
  return (
    error instanceof Error &&
    'code' in error &&
    error.code === 'ERR_ACCESS_DENIED' &&
    'permission' in error &&
    error.permission === 'ChildProcess'
  );
}

export function runGitProbe(args: string[], options?: Parameters<typeof gitRun>[1]): ReturnType<typeof gitRun> {
  try {
    return gitRun(args, options);
  } catch (error) {
    if (!childProcessDenied(error)) throw error;
    return { status: null, signal: null, pid: 0, stdout: '', stderr: '', output: ['', '', ''], error };
  }
}
