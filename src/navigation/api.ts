/** Git operations for hosts that embed workspace navigation independently of the CLI. */
export { createNavigation, type NavigationOptions, type RepositoryResolution } from './navigation.js';
export {
  WORKSPACE_DIRS,
  ZONES,
  REPOS_ZONE,
  EXTERNAL_ZONE,
  SANDBOX_ZONE,
  zoneRoots,
  zoneRootAt,
  isCloneDir,
  zoneOfNs,
  repoAbsPath,
  nsUnderZone,
  cloneOf,
  listClonedRepos,
} from './layout.js';
export { httpsRepoUrl, parseUrl, isUrl, isDiskPath, urlHost, RouteError, type RouteHost } from './address.js';
export { pickProjects, type Candidate } from './fuzzy.js';
export { NavigationError, OriginError, ensureWorkspaceDirs } from './checkout-root.js';
export { gitLabClient, GitLabError, projectNamespace } from './gitlab.js';
export {
  freshenRepo,
  readDefaultBranch,
  type FreshOptions,
  type FreshResult,
  type FreshWarning,
} from './fresh.js';
export { gitCloneSha } from './checkout.js';
export {
  fetchRepositoryRef,
  gitClone,
  gitLsRemoteTags,
  gitToplevel,
  repoHead,
  type GitAuth,
} from './process.js';
export {
  localStatus,
  scanZone,
  countZone,
  offDefault,
  defaultUnknown,
  aheadUnknown,
  type ZoneState,
  type StatusIssue,
  type Contact,
} from './state.js';
