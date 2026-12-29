# PS-2 · Prepare the native TypeScript suite and clean 0.2.0 archives

- **Order:** 20
- **Scope:** [Workspace and release contracts](../../reference/README.md)
- **Created:** 2026-12-29
- **Dependencies:** promptopack 0.3.0 and promptobus 1.0.1
- **Cost:** medium, covering ten scripts and twenty test files plus fixtures

## Context

Personal instructions belong to the workspace owner. Development metadata in runtime packages also creates exceptions in the public audit.

## Outcome criteria

- The CLI selects local skills through the general context rules.
- Node runs the four test layers directly and TypeScript checks scripts and tests.
- All three archives omit development dependencies and package scripts.

## Work to do

- Remove the bundled profile and update the CLI and context tests.
- Convert scripts and tests, pin the dependencies, and rebuild the runtime lock.
- Check staged manifests, generated archives and offline installation.

## Out of scope

- Publishing assets or changing release tags.

## Verification

- Run `npx --no-install backslop gates` and require exit 0 on all 13 commands.
- Run two source mutation probes with retries disabled and verify recovery.
