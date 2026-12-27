<!-- backslop:start -->
## Tasks and decisions — backslop

Read `cli`, `docs`, and `prefix` in `backslop.json`.

**Startup.** Use the configured CLI and read `docs/GLOSSARY.md`. Keep authored
files and state unknown results instead of guessing.

**Procedure.**

1. Take the first queued task with `npx --no-install backslop status`, or create one with `npx --no-install backslop new`.
2. Name scope, cost, criteria, and evidence.
3. Make the smallest reversible change in the assigned files.
4. Keep public contracts, glossary terms, and adjacent links consistent.
5. Update docs and an ADR when the contract or behavior requires it.
6. Run `npx --no-install backslop gates`; report exit codes and `gates N, green M`.
7. Commit as `PS-N: ...` and report files, checks, and remaining gaps.

Worker boundaries: change only the assigned worktree; do not edit or archive
existing task files, `docs/archive/`, or another worker's files. Do not push,
release, or remove the worktree.
<!-- backslop:end -->
