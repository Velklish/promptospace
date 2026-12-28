# PS-1 · Pin promptopack 0.2.0 for 0.1.1

- **Order:** 10
- **Scope:** [Release locks and dependencies](../../reference/README.md)
- **Created:** 2026-12-28
- **Dependencies:** `promptopack` `v0.2.0`
- **Cost:** small

## Context

`promptopack@0.2.0` adds native Antigravity command hooks. Downstream consumers using flat production locks need a `promptospace` release whose locked dependency graph pins `promptopack@0.2.0`.

## Outcome criteria

- `package.json`, `package-lock.json`, and `production-lock.json` pin `promptopack` `0.2.0` from the published GitHub Release tarball and bump `promptospace` to `0.1.1`.
- All repository gates pass, including lock verification, public audit checks, packaging audit, and smoke checks.

## Work to do

- Run `node scripts/pin-releases.mjs --promptopack 0.2.0`.
- Bump the root package version to `0.1.1` in `package.json` and `package-lock.json`, then regenerate `production-lock.json`.
- Verify compatibility and run all gates.

## Out of scope

- Code or type changes in `src/`.
- Changes to `promptobus`.

## Verification

- `npm run check:lock` exits `0` with `promptospace@0.1.1` and `promptopack@0.2.0`.
- `npx --no-install backslop gates` exits `0` (`gates 13, green 13`).
