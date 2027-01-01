---
name: codebase-exploration
description: Systematically explore an unfamiliar repository or subsystem before changing it. Use when starting in a new codebase, locating where a feature or bug lives, or mapping architecture, entry points, tests and conventions.
license: MIT
---

# Codebase exploration

Goal: build a verified mental model fast, without reading the whole repo or trusting stale summaries.

## Sequence

1. **Orient at the root:** `ls` + read `README*`, `AGENTS.md`/`CONTRIBUTING*`, and any project map (`PROJECT-MAP.md`, `docs/`). Read manifests (`package.json`, `pyproject.toml`, `go.mod`, `Cargo.toml`) to get languages, scripts, workspaces and deps.
2. **Find real entry points:** `find` for `main.*`, `index.*`, `bin/`, `electron/`, `src/main*`, CLI scripts; `grep` for route/handler registration, command names, config loading.
3. **Locate the target feature:** use `grep` for unique user-visible strings, exported symbol names, IPC channel names, config keys. Prefer several narrow greps over broad reads.
4. **Trace one vertical slice:** request/command -> handler/controller -> service/store -> external boundary (FS, DB, network, Electron IPC) -> tests. Read only the files along that path.
5. **Map conventions:** error handling style, logging, async patterns, typing strictness, test framework and naming, formatting/lint config, build/typecheck commands.
6. **Check working tree state:** `git status --short`, `git log --oneline -5` (and branch) to avoid stepping on dirty files or missing recent related changes.
7. **Verify assumptions with commands:** run the smallest typecheck/test/lint for the area (read script definitions first; never guess scripts).
8. **Record a short map** (mentally or in todo): key files with paths and line refs, data flow, risk areas, open questions.

## Rules

- Treat docs and generated maps as background: verify against source before relying on them.
- Prefer `read` with offsets over dumping huge files; use `grep` context lines to follow references.
- Do not edit during exploration unless asked; keep the working tree untouched.
- If two areas look similar (duplicate implementations), find which one is wired/live (imports, IPC registration, tests) before editing.
- Report findings as concise paths + line refs + what was verified; list what you could not verify.
