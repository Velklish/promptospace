# PS-4 · Pin promptopack 0.4.1 for promptospace 0.3.1

- **Order:** 40
- **Scope:** [Production lock](../../GLOSSARY.md)
- **Created:** 2027-01-01
- **Dependencies:** none
- **Cost:** One dependency pin and a patch version bump.

## Context

The 0.3.1 release must use the same verified module library in development and offline installations.

## Outcome criteria

- Both locks resolve the 0.4.1 release archive with the expected SHA-512. The runtime graph contains no prereleases.

## Work to do

- Update the package version and regenerate both locks with the release tools.

## Out of scope

- Publishing and tagging.

## Verification

- Compare the archive digest with both locks and run `npx --no-install backslop gates` including the archive audit and offline smoke test.
