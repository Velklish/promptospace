import type {
  LayoutAdapterRegistration,
  LayoutInput,
  MachineHooksTrustPolicy,
  McpPolicy,
  NormalizedMcpInput,
  WorkspaceHook,
  LayoutTarget,
  MachineHook,
  TransactionParticipant,
} from 'promptopack';
import type { NavigationOptions } from '../navigation/navigation.js';
import type { UpdateChannel } from '../store/update.js';

export interface WorkspaceContext {
  root: string;
  home: string;
  cli: string;
  tools: readonly string[];
}

export interface WorkspaceStateProvider {
  resolveRoot?(cwd: string, defaultRoot: string): string;
  read(root: string): { tools: readonly string[] };
}

export type SyncHandler = (context: WorkspaceContext, target: string) => Promise<unknown>;
export type DiagnoseHandler = (context: WorkspaceContext, smoke: boolean) => Promise<readonly string[]>;
export type Check = (context: WorkspaceContext) => readonly string[] | Promise<readonly string[]>;
export type HarnessAdapter = LayoutAdapterRegistration<string>;
export type HookIntent = Omit<WorkspaceHook, 'command'> & { args: readonly string[] };
export type MachineIntent = HookIntent & Pick<MachineHook, 'agent'>;

export interface Content {
  rules?: readonly string[];
  skills?: string;
  requiredSkills?: readonly string[];
  subagents?: string;
  mcp?: readonly NormalizedMcpInput[];
  writeTools?: Readonly<Record<string, readonly string[]>>;
  templates?: readonly string[];
  guides?: readonly string[];
  hooks?: Partial<Record<LayoutTarget, readonly HookIntent[]>>;
  machineHooks?: readonly MachineIntent[];
}

export interface ContentProvider {
  name: string;
  collect(context: WorkspaceContext): Content | Promise<Content>;
}

export interface WorkspacePolicyHooks {
  navigationHosts?: NavigationOptions['routeHost'];
  mcpPolicy?: McpPolicy & {
    reservedNames?: readonly string[];
    validateWriteTools?: (tools: NonNullable<LayoutInput['writeTools']>) => void;
  };
  machineHooksTrustPolicy?: MachineHooksTrustPolicy;
  updateChannel?: UpdateChannel;
  doctorChecks?: readonly Check[];
  smokeChecks?: readonly Check[];
}

export interface CommandContext extends WorkspaceContext {
  args: readonly string[];
  out(text: string): void;
}
export interface CliExtension {
  apiVersion: 1;
  commands: Record<string, (context: CommandContext) => number | Promise<number>>;
  validators?: Record<string, (section: unknown) => void>;
  doctorChecks?: readonly Check[];
}

export interface ExtensionInstall {
  installRoot: string;
  confirmedRoot: string;
  packages: readonly string[];
}

export interface WorkspaceCliConfig {
  name?: string;
  home?: string;
  defaultRoot?: string;
  entrypoint?: string;
  tools?: readonly string[];
  state?: WorkspaceStateProvider;
  sync?: SyncHandler;
  diagnose?: DiagnoseHandler;
  providers?: readonly ContentProvider[];
  adapters?: readonly HarnessAdapter[];
  policy?: WorkspacePolicyHooks;
  extensions?: ExtensionInstall;
  participant?: (target: string) => TransactionParticipant;
}

export interface Invocation {
  cwd?: string;
  out?: (text: string) => void;
  err?: (text: string) => void;
}
