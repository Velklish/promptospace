# Reference

## Workspace and participant context

`pspace inventory` lists the selected skills, subagents, connections and provider content. Add local skills under `skills.local/<name>/SKILL.md`. A skill name never adds a rule. Run `pspace rules [CHECKOUT]` to see workspace and provider rules plus the checkout’s `AGENTS.md`, if present.

The [host](../../src/bus/context.ts) resolves requested skills from the catalog. A resource must be a provider guide or template. The host checks file paths and rejects unselected skill, rule and resource dependencies for every task purpose.

## Release locks and dependencies

Version 0.2.0 pins promptopack 0.3.0 and promptobus 1.0.1. The [pin command](../../scripts/pin-releases.mts) checks release checksums. For a source pin, the [vendor build](../../scripts/vendor.mts) verifies the upstream tag against the commit in `vendor.json` and extracts both launchers without executing the upstream build script.

Run `node scripts/bootstrap.mts` to install the locked dependencies and `npm run build` to compile the CLI. Run `npm run lock` after changing dependencies. The [archive builder](../../scripts/build-standalone.mts) checks the packed production lock against the computed graph, then writes a canonical archive and a standalone archive. It stages runtime manifests in temporary directories. The public audit checks both archives and the promptobus archive. Run `npm run audit:pack` before `npm run smoke` to exercise the offline installer and rollback.

## Tests

`npm run typecheck` checks the CLI, scripts, public API contract and tests. `npm test` runs native TypeScript files under `test/<layer>/<domain>/` on Node 26.

| Layer | Coverage |
|---|---|
| `unit` | Isolated logic with controlled inputs and responses |
| `contract` | API types, release formats, process limits and [suite conventions](../../test/contract/validation/test-hygiene.test.mts) |
| `integration` | Workspace delivery, Git processes, runtime launching, archives and the embedded host |
| `e2e` | CLI commands against a disposable workspace and task store |
