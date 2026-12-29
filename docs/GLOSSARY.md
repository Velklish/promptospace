# Glossary

The workspace owns personal content. The CLI assembles and delivers the selected content.

## Terms

| Term | Code | Definition | Evidence |
|---|---|---|---|
| Workspace | `WorkspaceContext` | A directory containing personal resources and settings for the selected tools. The CLI installation has a separate location. | `src/seams/contracts.ts` |
| Local skill | `skills.local` | A skill supplied by the workspace owner. Its name identifies it in the inventory and in task requests. | `src/inventory/catalog.ts` |
| Content provider | `ContentProvider` | A host extension that supplies content such as rules, skills, guides and tool definitions to a workspace. | `src/seams/contracts.ts` |
| Catalog | `Catalog` | The content available after collection, conflict checks and local selection. | `src/inventory/catalog.ts` |
| Rule | `rulesFor` | An instruction file applicable to a checkout. Rules come from the workspace, its providers and the checkout’s own instructions. | `pspace rules` |
| Participant context | `participantContext` | The rules, requested skills and approved resources selected for a task participant, including checks on their declared dependencies. | `src/bus/context.ts` |
| Production lock | `production-lock.json` | The verified runtime dependency graph with exact package versions, archive locations and integrity values. | `scripts/production-lock.mts` |
| Source pin | `vendor.json` | A tag and exact commit used to build a dependency when its release has no package archive. | `scripts/vendor.mts` |
| Canonical archive | `canonical` | The CLI package and its production lock, without installed dependencies. | `scripts/build-standalone.mts` |
| Standalone archive | `standalone` | The CLI package with its locked runtime dependencies, ready for offline installation. | `scripts/build-standalone.mts` |
| Runtime manifest | `package.json` | Package metadata shipped in a release archive. It retains runtime dependencies and entry points and omits development dependencies and package scripts. | `sanitizeManifest` in `scripts/vendor.mts` |

## Retired terms

| Do not use | Use | Why |
|---|---|---|
| Voice calibration | Local skill | Personal instructions belong to the workspace owner. |
| `profiles/my-voice` | `skills.local/<name>` | The CLI no longer ships a personal profile. |
| `voiceCalibration` | Content provider | The package no longer exports a profile path. |
| `MANIFEST_REMAINDER` | Runtime manifest | The archive audit rejects tracker references in every manifest. |
