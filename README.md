# Promptospace

Keep personal instructions, skills, MCP connections and agent definitions in a workspace you control. The CLI installs separately and delivers the selected resources to your coding assistants and Git checkouts.

## Start offline

Use Node.js 26 or newer and a system `tar`. Put `install.sh`, `install.mjs`, `SHA256SUMS` and the standalone archive from the same trusted release in one directory. Verify the installer against the trusted checksums before running it.

```sh
sh install.sh promptospace-0.1.0-standalone.tgz
export PATH="$HOME/.agents/bin:$PATH"
pspace init
pspace sync
pspace status
pspace doctor
```

On Windows run `node install.mjs promptospace-0.1.0-standalone.tgz` and reopen the terminal to pick up the user PATH. The offline installer checks the archive against `SHA256SUMS` and installs the included runtime packages without npm. Set `PSPACE_NODE` to select an existing executable on Unix. With no archive argument, `install.sh` selects Node 26 through fnm when available and fetches the latest stable release from GitHub.

`promptospace` and `pspace` share a launcher under `~/.agents/bin`. Shell setup adds this directory to `.zshenv` and `.bashrc`. The launcher uses `~/.agents/node` and follows the atomic `~/.agents/cli/promptospace/current.json` pointer. Keep the selected Node executable available. Project hooks call the stable launcher, so changing the active version leaves their command strings intact.

- `pspace update` selects a stable release and skips drafts and prereleases.
- `pspace update --version 0.2.0-rc.1` selects an exact version if it exists.
- `pspace rollback` verifies the previous installation and switches back without downloading anything.
- `pspace installation` prints the active package directory.

## Manage a workspace

`pspace init [DIRECTORY] --tools codex,claude` creates the workspace marker and personal directories. Defaults are `~/Promptospace` and `codex`. Commands look for the nearest `.agents/workspace.json`, then fall back to the default directory. Use `pspace --root DIRECTORY COMMAND` to select a workspace explicitly.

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

The optional [voice profile and calibration guide](profiles/my-voice/README.md) requires Python 3.10 or newer. Keep the default profile in `skills.local/my-voice/SKILL.md` and the separate author profile beside it. The bundled parser works offline.

## Navigate and coordinate

Use `pspace clone URL`, `pspace path REPOSITORY` and `pspace fresh [REPOSITORY]` with checkouts in `repos/` and `external/`. The default routing policy places new clones in `external/`. Use `sandbox/` for experiments. Add `--no-fresh` to `path` for lookup only, or `--clone` to allow cloning. `pspace project-root [DIRECTORY]` resolves the Git root. `pspace doctor-zone` inspects the checkout zones.

`pspace promptobus help` shows the commands exposed by the embedded host. Technical tasks exclude personal voice instructions. Author context requires a task with the corresponding purpose.

`sync` and `prepare` install Promptobus guards for Claude Code and Codex. Promptobus 1.0.0 retired Cursor. Providers can still supply Cursor hooks for Cursor and Grok Build through `.cursor/hooks.json`. The pinned delivery engine does not install native Grok Build or Antigravity guards.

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
- A `WorkspaceStateProvider` in `state` can open a workspace without `.agents/workspace.json`. The CLI calls `state.read(root)` with the physical directory and validates the returned `tools` against the adapter registry. An explicit `--root DIRECTORY` before the command takes precedence over `state.resolveRoot(cwd, defaultRoot)`. Omit the resolver to keep the usual workspace search.
- `sync(context, target)` replaces delivery for `sync` and `prepare`. The CLI passes the workspace root or the selected checkout root and prints the result as JSON.
- `diagnose(context, smoke)` replaces the built-in checks for `doctor` (`false`) and `smoke` (`true`). Return an array of issues. A nonempty array sets exit code 1.
- Register additional `HarnessAdapter` entries through `adapters`. Built-in targets use the workspace transaction. Additional adapters publish their own ownership records after that transaction. Machine hooks require an explicit trust policy.
- `WorkspacePolicyHooks` controls host routing, MCP policy (default secret prefix `MCP_SECRET_`), machine hook trust, release discovery and extra doctor and smoke checks.
- Extensions execute trusted code in the CLI process. Enable them only through `extensions: { installRoot, confirmedRoot, packages }`. Both roots must identify the same confirmed absolute physical directory. No workspace search loads extensions. The loader checks every package declaration, path and command conflict before importing any entry.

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

## Build from source

Use Node 26, Python 3.10+, Git and tar. Configure your local Git identity and `git config core.hooksPath .githooks`. The source build needs the public npm registry for third-party tools and libraries. The application packages use exact versions and GitHub release assets.

```sh
node scripts/bootstrap.mjs
npm run build
npm run typecheck
npm test
npm run standalone
npm run smoke
```

Before release assets are available, pass a directory containing both pinned tarballs to `node scripts/bootstrap.mjs DIRECTORY`. The disposable install checks their SHA-512 digests against the committed lock. Build outputs, the three audited archives, installer files and checksums are under `release/`. The smoke test uses a new home, an empty npm cache and a loopback release server.

Use `npm run pin -- --promptobus 1.0.0` to adopt a published package, or add `--sha FULL_COMMIT` when the upstream tag has no package asset. Use `--promptopack VERSION` for the delivery engine. The command regenerates both locks.

For a source pin, the build verifies the tag and commit in `vendor.json` and compiles a temporary copy with lifecycle scripts disabled. For Promptobus 1.0.0 it annotates the RPC unsubscribe callback so the declaration uses the default `EventEmitter` type for the consumer's Node version. This leaves the emitted JavaScript unchanged. The build copies the prompt README, extracts the two static launcher templates without executing the upstream build script, and omits source comments and the contribution reference.

The build recompresses the generated tar streams with a pinned encoder so builds of Node that use different zlib implementations produce identical assets. It never recompresses downloaded release dependencies. The standalone distribution omits the two parser package readmes with references outside the runtime. Licenses remain included.

A stable tag must match the package version and point to a commit on `main`. Release candidates may also come from a maintainer's `rc/*` branch. The release workflow checks history, runtime versions, archive contents and offline installation before publishing.
