/// <reference types="node" preserve="true" />
export {
  createNavigation,
  freshenRepo,
  gitCloneSha,
  gitLabClient,
  type NavigationOptions,
} from './navigation/api.js';
export { enterEntrypoint, type RuntimeTarget } from './runtime.js';
export { createWorkspaceCli } from './seams/builder.js';
export {
  activeExtensions,
  readExtensionStore,
  withExtensionStoreLock,
  stageExtensionInstall,
  removeExtensionFromStore,
  type ExtensionStoreHost,
  type ExtensionStoreLock,
  type ExtensionStoreSnapshot,
  type ExtensionInstallOptions,
  type InstalledExtension,
} from './extensions/manager.js';
export { requireWorkspaceRoot } from './seams/contracts.js';
export type { ModuleValidationContext, ModuleValidationIssue } from 'promptopack';
export { discoverWorkspaceRoot, defaultInitRoot } from './workspace/state.js';
export { createBusHost, runBus } from './bus/host.js';
export { collect, type Catalog } from './inventory/catalog.js';
export type {
  WorkspaceCliConfig,
  WorkspaceStateProvider,
  SyncHandler,
  DiagnoseHandler,
  WorkspacePolicyHooks,
  ContentProvider,
  Content,
  HarnessAdapter,
  ExtensionInstall,
  CliExtension,
  CliExtensionV2,
  ExtensionCommandContext,
  WorkspaceValidationContext,
  WorkspaceDocument,
  DoctorIssue,
  BusPolicy,
  Check,
  CommandContext,
  HookIntent,
  MachineIntent,
  Invocation,
  WorkspaceContext,
} from './seams/contracts.js';
export type { UpdateChannel, Release } from './store/update.js';
