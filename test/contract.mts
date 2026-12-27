import {
  createWorkspaceCli,
  type WorkspacePolicyHooks,
  type CliExtension,
  type ContentProvider,
  type HarnessAdapter,
  type WorkspaceCliConfig,
} from 'promptospace';

const policy: WorkspacePolicyHooks = {
  navigationHosts: (host) => (host === 'code.test' ? { zone: 'repos', gitlab: true } : { zone: 'external' }),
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
const config: WorkspaceCliConfig = { policy, adapters, providers: [provider] };
const cli = createWorkspaceCli(config);
const code: Promise<number> = cli.run(['help']);
void code;
void extension;
// @ts-expect-error Extension APIs must be versioned.
const incompatible: CliExtension = { apiVersion: 2, commands: {} };
void incompatible;
