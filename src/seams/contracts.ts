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
  ModuleHostPolicy,
  ModuleValidationContext,
  ModuleValidationIssue,
  ResolveModuleBundleOptions,
  ResolvedModuleBundle,
  WorkspaceModuleEntry,
} from 'promptopack';
import type { HostParticipantContextRequest, PromptobusHost } from 'promptobus/host';
import type { NavigationOptions } from '../navigation/navigation.js';
import type { UpdateChannel } from '../store/update.js';

export interface WorkspaceContext {
  root: string;
  home: string;
  cli: string;
  tools: readonly string[];
}

export interface WorkspaceDocument {
  tools: readonly string[];
  distribution?: string;
  schemaVersion?: number;
  version?: number;
  extensions?: readonly string[];
  modules?: readonly WorkspaceModuleEntry[];
  overrides?: Readonly<Record<string, boolean>>;
  recommendations?: Readonly<Record<string, boolean>>;
  nodeVersion?: string;
}
export interface WorkspaceStateProvider {
  resolveRoot?(cwd: string, defaultRoot: string): string | null;
  read(root: string): WorkspaceDocument;
  write?(root: string, document: WorkspaceDocument): void;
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

export interface BusPolicy {
  mandatoryReviewSkill?(input: HostParticipantContextRequest): string | undefined;
  excludeRule?(file: string, input: HostParticipantContextRequest): boolean;
  excludeSkill?(skillName: string, input: HostParticipantContextRequest): boolean;
  memorySection?: PromptobusHost['memorySection'];
  requireCompleteReviewerWriteTools?: boolean;
}

export interface WorkspacePolicyHooks extends ModuleHostPolicy {
  allowEmptyTools?: boolean;
  hostWorkspaceExtensionsKey?: string;
  extensionScope?: string;
  extensionRegistryUrl?: string;
  extensionPackagePrefix?: string;
  moduleOptions?: Omit<ResolveModuleBundleOptions, 'policy'>;
  resolveModule?(name: string): WorkspaceModuleEntry;
  bus?: BusPolicy;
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

export interface ExtensionCommandContext extends Omit<CommandContext, 'root'> {
  root: string | null;
  cliVersion: string;
  cwd: string;
  err(text: string): void;
}
export interface WorkspaceValidationContext {
  root: string;
  cli: string;
}
export interface DoctorIssue {
  severity: 'error' | 'warning';
  message: string;
  code?: string;
  extensionId?: string;
}
export interface CliExtensionV2 {
  apiVersion: 2;
  id: string;
  commands?: Record<string, { summary: string; run(ctx: ExtensionCommandContext): number | Promise<number> }>;
  moduleValidators?: Readonly<
    Record<string, (section: unknown, ctx: ModuleValidationContext) => readonly ModuleValidationIssue[]>
  >;
  workspaceValidators?: Readonly<
    Record<
      string,
      (section: unknown, ctx: WorkspaceValidationContext) => readonly ModuleValidationIssue[] | void
    >
  >;
  doctorChecks?: readonly ((
    ctx: ExtensionCommandContext,
  ) => readonly DoctorIssue[] | Promise<readonly DoctorIssue[]>)[];
}

export function requireWorkspaceRoot(ctx: Pick<ExtensionCommandContext, 'root'>): string {
  if (!ctx.root) throw Error('Workspace required. Run init or specify --root.');
  return ctx.root;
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
  workspace?: Partial<WorkspaceDocument> & Record<string, unknown>;
  moduleBundle?(context: WorkspaceContext): ResolvedModuleBundle | Promise<ResolvedModuleBundle>;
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
