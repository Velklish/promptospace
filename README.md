# Promptospace

Keep personal instructions, skills, MCP connections and agent definitions in a workspace you control. The CLI installs separately and delivers the selected resources to your coding assistants and Git checkouts.

## Start offline

Use Node.js 26 or newer and a system `tar`. Put `install.sh`, `install.mjs`, `SHA256SUMS` and the standalone archive from the same trusted release in one directory. Verify the installer against the trusted checksums before running it.

```sh
sh install.sh promptospace-0.3.0-rc.1-standalone.tgz
export PATH="$HOME/.agents/bin:$PATH"
pspace init
cd "$HOME/Promptospace"
pspace sync
pspace status
pspace doctor
```

On Windows run `node install.mjs promptospace-0.3.0-rc.1-standalone.tgz` and reopen the terminal to pick up the user PATH. The offline installer checks the archive against `SHA256SUMS` and installs the included runtime packages without npm. Set `PSPACE_NODE` to select an existing executable on Unix. With no archive argument, `install.sh` selects Node 26 through fnm when available and fetches the latest stable release from GitHub.

`promptospace` and `pspace` share a launcher under `~/.agents/bin`. Shell setup adds this directory to `.zshenv` and `.bashrc`. The launcher uses `~/.agents/node` and follows the atomic `~/.agents/cli/promptospace/current.json` pointer. Keep the selected Node executable available. Project hooks call the stable launcher, so changing the active version leaves their command strings intact.

- `pspace update` selects a stable release and skips drafts and prereleases.
- `pspace update --version 0.3.0-rc.1` selects an exact version if it exists.
- `pspace rollback` verifies the previous installation and switches back without downloading anything.
- `pspace installation` prints the active package directory.

## Manage a workspace

`pspace init [DIRECTORY] --tools codex,claude` creates the workspace marker and personal directories. Defaults are `~/Promptospace` and `codex`. Other native commands look for the nearest `.agents/workspace.json`. Use `pspace --root DIRECTORY COMMAND` to select a workspace explicitly. Outside a workspace, `doctor`, `modules lint`, `install` and standalone extensions can run without a marker.

New native markers contain `version: 1`, `schemaVersion: 3`, `distribution` and `tools`. Opening a legacy marker or switching versions leaves it intact. Keep at least one tool supported by 0.2.0 if you need to roll back: only v3 and hosts with `policy.allowEmptyTools` accept an empty selection.

You can track your sources and `memories/` in a private Git repository. The generated ignore list keeps machine state, checkouts, generated configurations and `.env` out of Git. Review files before committing, especially MCP settings. The workspace needs no CLI dependencies or package manifest.

| Path | Contents |
| --- | --- |
| `skills.local/<name>/SKILL.md` | Personal skill with YAML front matter containing `name` and `description` |
| `skills.local/disabled.json` and `skills.local/overrides.json` | Arrays of disabled skill names and explicit local overrides |
| `subagents.local/<name>.yaml` | `name`, `description`, `prompt` and optional `model` and `tools` |
| `mcp.local.json` | An `mcpServers` object with `stdio` or `http` definitions |
| `.env` | Values for placeholders such as `${MCP_SECRET_API}` |
| `.agents/disabled-resources.json` | Entries such as `[{"kind":"skill","name":"writer"}]`, also supporting `mcp` |
| `.agents/skill-activation.json` | Skill names mapped to `auto`, `name-only` or `explicit-only` |

For example, put the following in `mcp.local.json` and supply the value separately in `.env`. A missing variable skips the connection and produces a warning.

```json
{
  "mcpServers": {
    "notes": {
      "type": "stdio",
      "command": "notes-server",
      "env": { "API_KEY": "${MCP_SECRET_API}" }
    }
  }
}
```

`pspace inventory` lists selected resources. `pspace rules [CHECKOUT]` lists applicable instruction files. Run `pspace sync` after editing the sources. Use `pspace prepare [CHECKOUT]` to deliver them to a checkout. Only run `pspace trust [CHECKOUT]` for a project you trust. It changes supported assistants' user settings. `pspace doctor` checks delivery state, file contents and hook ownership without applying repairs.

Local skills are available by name. To share instructions with every participant in a checkout, put them in its `AGENTS.md`.

## Select modules and install a project

- `pspace modules list [--json]` shows optional modules and their selection in a v3 workspace. `modules enable NAME` and `modules disable NAME` override recommendations. A base module is mandatory.
- `pspace modules add NAME_OR_URL [--tag REF]` records a source. Bare names use the host resolver or a repository of that name under the release owner on GitHub. The default ref is `latest`. `modules remove NAME` also removes the associated workspace choices. Edit personal entries in `modules.local.json` directly.
- `pspace modules budget [--json]` counts selected skills and their instruction bytes per enabled module in the current catalog.
- `pspace modules lint [DIR] [--require-extensions]` validates `module.json`, including base modules. Without a workspace base, validators receive `baseSelection: null`. Missing validators and skipped legacy validators become errors with `--require-extensions`.
- `pspace install [CHECKOUT] [--harness codex,claude] [--binding copy|symlink] [--dry-run]` reads the **Required modules** table in `AGENTS.md` (columns **Module**, **Version**, **Source**). Use a release tag or exact commit. The default symlink binding points `.agents/modules/NAME` at the resolved snapshot. `copy` delivers files without this link. A dry run resolves sources and reports planned changes without applying them to the checkout.

## Manage trusted extensions

Extensions execute in the CLI process. `pspace extension add SPEC [--version VERSION] [--integrity SHA512] [--standalone]` installs a package from the host's registry scope (default `@promptospace`). The registry must serve npm package metadata and HTTPS archives from the same origin. Without `--version`, the `latest` tag must point to a stable version. A direct HTTPS archive requires an explicit `sha512-` integrity value. Archives contain a `package/` tree with a self-contained JavaScript entry. Installation verifies bytes and declarations without running package scripts.

Use `extension list [--json]`, `extension enable ID` and `extension disable ID`. An explicit workspace `extensions` array, even `[]`, takes precedence over the host key and legacy defaults. Only bare IDs are accepted. Without either key, legacy packages are active unless a managed package has the same ID. Outside a workspace, use `--standalone` on add, enable or disable, or `pspace --extension ID COMMAND` for one invocation.

`extension remove ID` reports known workspaces that still enable the package. `--force` leaves their references intact. `sync`, `doctor` and `modules lint` report `extension-not-installed: ID` until you disable or reinstall it. The CLI checks ownership, permissions, links and the full package tree against `~/.agents/cli/<cli>/extension-store.json` before loading managed code. A changed tree requires removal and reinstallation. Legacy `extensions.json` and `extensions/` remain separate.

A v2 package declares its command names, validator keys and optional check count in `package.json`:

```json
{
  "name": "@promptospace/greeting",
  "version": "1.0.0",
  "promptospace": { "apiVersion": 2, "id": "greeting", "entry": "main.mjs", "commands": ["greet"] }
}
```

```js
export default {
  apiVersion: 2,
  id: 'greeting',
  commands: { greet: { summary: 'Print a greeting', run(ctx) { ctx.out(`Hello from ${ctx.root ?? ctx.cwd}`); return 0; } } },
};
```

For `moduleValidators` and `workspaceValidators`, declare arrays of keys in the manifest and export maps of functions, for example `moduleValidators: { notes(section, ctx) { return []; } }`. Validators cannot replace core fields. Export `doctorChecks` as an array of functions returning issues with `severity` and `message`. Doctor runs them; smoke skips them. Use `requireWorkspaceRoot(ctx)` when a command needs a workspace.

## Navigate and coordinate

Use `pspace clone URL`, `pspace path REPOSITORY` and `pspace fresh [REPOSITORY]` with checkouts in `repos/` and `external/`. The default routing policy places new clones in `external/`. Use `sandbox/` for experiments. Add `--no-fresh` to `path` for lookup only, or `--clone` to allow cloning. `pspace project-root [DIRECTORY]` resolves the Git root. `pspace doctor-zone` inspects the checkout zones.

`pspace promptobus help` shows the commands exposed by the embedded host. The host supplies workspace and checkout rules. Tasks can request selected skills and resources with their dependencies.

`sync` and `prepare` install Promptobus guards for Claude Code and Codex. Promptobus 1.0.0 retired Cursor. Providers can still supply Cursor hooks for Cursor and Grok Build through `.cursor/hooks.json`. The workspace host only requests native guards for Claude Code and Codex.

## Embed the CLI

```js
import { createWorkspaceCli } from 'promptospace';

const cli = createWorkspaceCli({
  providers: [{ name: 'personal', collect: ({ root }) => ({ guides: [root + '/guide.md'] }) }],
  policy: { doctorChecks: [({ tools }) => (tools.length ? [] : ['Select a tool'])] },
});
process.exitCode = await cli.run(process.argv.slice(2));
```

- A `ContentProvider` supplies rules, skill and subagent directories, MCP definitions, write tools, guides, templates and hook intents.
- A `WorkspaceStateProvider` in `state` can open a workspace without `.agents/workspace.json`. The CLI calls `state.read(root)` with the physical directory and validates the returned `tools` against the adapter registry. Host v3 state may omit `version`. An explicit `--root DIRECTORY` takes precedence over `state.resolveRoot(cwd, defaultRoot)`. Return `null` for standalone operation. Without a resolver, legacy hosts can still use an existing default directory. Supply `state.write` to persist host extension choices.
- `workspace` supplies initial `modules`, `overrides`, `recommendations`, `extensions`, `nodeVersion` and values named by `policy.passthroughWorkspaceKeys`. `policy` accepts module host policy fields such as `allowedRepoOrigins`. Set `policy.moduleOptions` to resolve enabled modules, or supply `moduleBundle(context)` to use an already resolved bundle. Rules, shared directories and external skills join provider content in the catalog.
- `sync(context, target)` replaces delivery for `sync` and `prepare`. The CLI passes the workspace root or the selected checkout root and prints the result as JSON.
- `diagnose(context, smoke)` replaces built-in checks for `doctor` (`false`) and `smoke` (`true`). Return an array of issues. A nonempty array sets exit code 1. Doctor also runs each active extension check once and separates warnings from errors.
- Register additional `HarnessAdapter` entries through `adapters`. Built-in targets use the workspace transaction. Additional adapters publish their own ownership records after that transaction. Machine hooks require an explicit trust policy.
- `WorkspacePolicyHooks` controls host routing, MCP policy (default secret prefix `MCP_SECRET_`), machine hook trust, release discovery and extra doctor and smoke checks.
- `createBusHost`, `collect` and `runBus` are reusable independently. `policy.bus` can require a review skill, exclude rules and skills by task purpose, supply the memory section, or refuse reviewers with incomplete write-tool declarations.
- `policy.extensionRegistryUrl` defaults to `https://registry.npmjs.org`. With `extensionScope: '@sample'` and `extensionPackagePrefix: 'ext-'`, `notes` resolves to `@sample/ext-notes`. Explicit package names must match both the scope and prefix.
- Set `policy.hostExtensionManifestKey` to read v1 or v2 metadata under a host key and `policy.hostWorkspaceExtensionsKey` for the workspace selection key. The legacy `extensions: { installRoot, confirmedRoot, packages }` option accepts only v1 packages. Both roots must identify the same confirmed absolute physical directory. Package names normalize to unscoped lowercase IDs with dots and underscores replaced by dashes.

For a package named `greeting`, place the following manifest and `main.mjs` in the `greeting` directory inside that root.

```json
{
  "name": "greeting",
  "promptospace": { "apiVersion": 1, "commands": ["greet"], "entry": "main.mjs" }
}
```

```js
export default {
  apiVersion: 1,
  commands: {
    greet({ out }) {
      out('Hello');
      return 0;
    },
  },
};
```

The upstream bus CLI may terminate the current process on invalid input. Use a child process when embedding that command in a long-running application.

The dispatcher provides `cli.reservedCommands`. An extension may also expose section validators and doctor checks. Import workspace zones, checkout paths, URL parsing, project matching, Git operations and status checks from `promptospace/navigation`. Runtime entry helpers live in `promptospace/runtime`.

### Manage the store from a host

Import the store helpers from `promptospace`. `readExtensionStore(host)` verifies the store without executing code and returns `confirmedRoot`, `installed`, `schemaVersion` and non-overridden `legacyIds`. For a host with its own workspace transaction:

```js
const host = { home, cli: 'promptospace', config: { policy } };
await withExtensionStoreLock(host, async (lock) => {
  const { installed, legacyIds } = readExtensionStore(host);
  if (!Object.hasOwn(installed, 'notes') && !legacyIds.includes('notes')) {
    await stageExtensionInstall(lock, { spec: 'notes', reserved: cli.reservedCommands });
  }
  const { extensions, missing } = await activeExtensions(host, cli.reservedCommands, false, ['notes']);
  if (missing.length) throw Error(missing.join('\n'));
  await commitWorkspace(extensions);
});
```

`stageExtensionInstall` and `removeExtensionFromStore(lock, id, { root, force })` publish store changes immediately. Neither writes the workspace marker. The host owns the workspace commit and any compensation if it fails. The lock expires when the callback returns.

## Build from source

Use Node 26, Git and tar. Configure your local Git identity and `git config core.hooksPath .githooks`. The source build needs the public npm registry for third-party tools and libraries. The application packages use exact versions and GitHub release assets.

```sh
node scripts/bootstrap.mts
npm run build
npm run typecheck
npm test
npm run standalone
npm run smoke
```

Before release assets are available, pass a directory containing both pinned tarballs to `node scripts/bootstrap.mts DIRECTORY`. The disposable install checks their SHA-512 digests against the committed lock. Build outputs, the three audited archives, installer files and checksums are under `release/`. The smoke test uses a new home, an empty npm cache and a loopback release server.

Run `npm run pin -- --promptopack 0.4.0-rc.1 --promptobus 1.0.1 --sha f1bda8dd7d27a403adac7843129c586cbb5287e8` to reproduce the current pins and regenerate both locks. Omit `--sha` when the upstream tag includes a package asset. The build caches the verified 0.2.0 standalone archive in `release/inputs` for offline rollback tests.

For a source pin, the build verifies the tag and commit in `vendor.json` and compiles a temporary copy with lifecycle scripts disabled. For Promptobus 1.0.1 it annotates the RPC unsubscribe callback so the declaration uses the default `EventEmitter` type for the consumer's Node version. The annotation has no runtime effect. The build encodes transliteration keys as JavaScript Unicode escapes, copies the prompt README, extracts the two static launcher templates without executing the upstream build script, and omits source comments and the contribution reference.

The build recompresses the generated tar streams with a pinned encoder so builds of Node that use different zlib implementations produce identical assets. The canonical and standalone archives omit development dependencies and package scripts. Downloaded release archives retain their original checksums. The standalone distribution omits the two parser package readmes with references outside the runtime. Licenses remain included.

A stable tag must match the package version and point to a commit on `main`. Release candidates may also come from a maintainer's `rc/*` branch. The release workflow checks history, runtime versions, archive contents and offline installation before publishing.
