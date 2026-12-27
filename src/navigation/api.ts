/** Git operations for hosts that embed workspace navigation independently of the CLI. */
export { createNavigation, type NavigationOptions, type RepositoryResolution } from './navigation.js';
export { NavigationError, OriginError, ensureWorkspaceDirs } from './checkout-root.js';
export { gitLabClient, GitLabError, projectNamespace } from './gitlab.js';
export { freshenRepo, readDefaultBranch, type FreshOptions, type FreshResult } from './fresh.js';
export { gitCloneSha } from './checkout.js';
export { fetchRepositoryRef, gitClone, gitToplevel, repoHead, type GitAuth } from './process.js';
export { localStatus, scanZone, countZone, type ZoneState } from './state.js';
