# ADR-004: Reversible workspaces, extension consent and bus policy

**Status:** Accepted
**Deciders:** owner

## Context

One launcher can switch versions while several workspaces share a home. A checkout can supply a module declaration but cannot grant consent to install code. Hosts also need to restrict what an isolated reviewer receives.

## Decision

Keep `version: 1` and `distribution` alongside `schemaVersion: 3` in new native markers. Discover the nearest workspace without using the initialization default. Leave older markers untouched on open.

Keep versioned packages and their integrity records separate from legacy installations. Validate the selected batch before importing code, then check exports against declarations. Adapt both legacy APIs to the same command and diagnostic interface. The CLI aggregates doctor checks once.

Use the module library for selection, validation, resolution and project installation. Apply host policy to the resulting catalog before sending context to the bus.

## Consequences

Rollback changes the launcher pointer, not workspace files. Older versions still require their own supported tools. Checking the complete extension tree costs a read of every selected package file. Standalone commands need separate consent and cannot assume a workspace or base selection.
