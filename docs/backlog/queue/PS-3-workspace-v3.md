# PS-3 · Support reversible workspace upgrades, managed extensions and module hosts

- **Order:** 30
- **Scope:** [Workspace and host contracts](../../../README.md)
- **Created:** 2027-01-01
- **Dependencies:** none
- **Cost:** One release candidate, one dependency pin and integration coverage across the CLI, store and bus.

## Context

Hosts need standalone validation and shared participant selection without losing access to existing workspaces on rollback.

## Outcome criteria

- Both CLI versions open the same native markers without rewriting them.
- Extension imports require owner consent and verified declarations. Doctor runs each active check once.
- Hosts can select module bundles and restrict reviewer context.

## Work to do

- Pin the module API, split discovery from initialization and add managed extensions, module commands and bus policies.

## Out of scope

- Publishing, editing legacy installations and automatic workspace migrations.

## Verification

- Run `npx --no-install backslop gates`, including the public audits, integration tests and offline rollback smoke test.
