import {
  createWorkspaceCli,
  type WorkspacePolicyHooks,
  type CliExtension,
  type ContentProvider,
  type DiagnoseHandler,
  type HarnessAdapter,
  type SyncHandler,
  type WorkspaceCliConfig,
  type WorkspaceStateProvider,
} from 'promptospace';
import {
  type Candidate,
  type Contact,
  type FreshWarning,
  type RouteHost,
  type StatusIssue,
  freshenRepo,
  pickProjects,
  scanZone,
} from 'promptospace/navigation';

const navigationHosts: RouteHost = (host) =>
  host === 'code.test' ? { zone: 'repos', gitlab: true } : { zone: 'external' };
const policy: WorkspacePolicyHooks = {
  navigationHosts,
  mcpPolicy: { secretPrefix: 'LOCAL_', approve: (_tool, server) => !server.personal },
  doctorChecks: [({ tools }) => (tools.length ? [] : ['Missing tools'])],
  smokeChecks: [async () => []],
  updateChannel: async () => [],
};
const provider: ContentProvider = {
  name: 'extra',
  collect: ({ root }) => ({ skills: root + '/team/skills', guides: [root + '/guide.md'] }),
};
const extension: CliExtension = { apiVersion: 1, commands: { example: () => 0 } };
const adapters: HarnessAdapter[] = [];
const state: WorkspaceStateProvider = {
  resolveRoot: (_cwd, defaultRoot) => defaultRoot,
  read: () => ({ tools: ['codex'] as const }),
};
const sync: SyncHandler = async ({ tools }, target) => ({ tools, target });
const diagnose: DiagnoseHandler = async ({ root }, smoke) => (smoke && !root ? ['Missing root'] : []);
const config: WorkspaceCliConfig = { policy, adapters, providers: [provider], state, sync, diagnose };
const cli = createWorkspaceCli(config);
const code: Promise<number> = cli.run(['help']);
void code;
void extension;
// @ts-expect-error Extension APIs must be versioned.
const incompatible: CliExtension = { apiVersion: 2, commands: {} };
void incompatible;

export const candidates: Candidate[] = pickProjects('project', []);
export const scan: (root: string) => Promise<{ issue: StatusIssue | null; contact: Contact }[]> = scanZone;
export const fresh: (dir: string) => { warnings: FreshWarning[] } = freshenRepo;
