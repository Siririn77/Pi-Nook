---
name: testing
description: Choose, write and run effective tests for code changes. Use when adding tests, fixing failing tests, deciding what to verify, or setting up unit, integration and UI smoke checks for a change.
license: MIT
---

# Testing

## Start from the real commands

Read the manifest/scripts first (`package.json` scripts, `Makefile`, `pyproject.toml`, `go.mod`, etc.). Run the smallest relevant command before and after changes. Never invent script names; quote the exact command in your report.

## Test selection

- **Pure logic** (validators, parsers, stores, state machines): fast unit tests, no network/Electron/UI. Prefer deterministic inputs and injected clocks/paths.
- **Integration** (IPC handlers, bridges, filesystem stores, CLI): real temp directories, loopback HTTP on port 0, mock external providers, cleanup in `finally`.
- **UI** (renderer components/flows): run only when a real build/Electron harness exists; keep tests isolated with temp config/user-data and mock providers.
- **Regression tests:** assert the specific bug behavior and edge case, not just the happy path.
- **Contract tests:** verify validation errors, path guards, auth/401, profile mismatch/409, secret non-disclosure and side-effect absence on rejected input.

## Writing good tests

1. One behavior per assertion group; names say the expected behavior ("rejects missing auth", "writes 0600 atomically").
2. Arrange explicit fixtures in temp dirs (mkdtemp), restore env vars in `finally`, close servers/processes/sockets.
3. Assert both result and persisted side effects (file exists, mode, no temp leftovers, unchanged unrelated keys).
4. Assert negatives: invalid input leaves state untouched; traversal/symlink escape rejected; secrets never in output/logs.
5. Avoid time sleeps when polling is possible; if needed, bound loops with a timeout.
6. Keep tests independent and rerunnable in any order.
7. Don't add new dependencies just for tests; use the project's existing runner/tooling.

## Running and reporting

- Run targeted tests first, then the full relevant suite (unit before heavy UI/build), and typecheck when types changed.
- Report exact commands with pass/fail and counts where available.
- If a test is blocked by environment (missing Electron/display/GUI, stale build), say so and run the closest pure check; don't fake a pass.
- Never leave debugging artifacts, skipped tests or temporary files in the repo.
