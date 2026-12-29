# ADR-002: Retire the bundled voice profile

**Status:** Accepted
**Deciders:** owner

## Context

A reserved skill name used to change which files became instructions for a participant. This made personal content depend on both the CLI version and the task purpose.

## Decision

Remove the bundled profile, calibration tools and exported path. Select local skills by explicit request. Apply workspace, provider and checkout rules consistently across task purposes.

## Consequences

Owners maintain personal skills in their workspaces. Hosts that need shared instructions supply rules explicitly. Building and testing the CLI no longer requires Python.
