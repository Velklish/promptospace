# ADR-003: Native TypeScript suite and sanitized manifests

**Status:** Accepted
**Deciders:** owner

## Context

The release tools and tests ran outside the compiler checks. Packing with lifecycle scripts disabled also bypasses upstream preparation and can ship development metadata.

## Decision

Run erasable TypeScript directly on Node 26 and check scripts and tests together. Strip development dependencies and package scripts from staged manifests before creating release archives. Audit every archive without an exception for tracker dependencies.

## Consequences

Contributors need Node 26 for the four test layers. The CLI shim and offline installer keep their existing filenames. Packaging leaves the source manifest intact and verifies the production lock before adding runtime dependencies.
