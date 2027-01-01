---
name: refactoring
description: Improve code structure without changing behavior. Extract functions/modules, deduplicate, rename, simplify, split large files and clean up safely. Use when the user asks to refactor, tidy, modularize or reduce duplication or complexity.
license: MIT
---

# Refactoring

Refactoring changes structure, not observable behavior. Preserve behavior and verify at every step.

## Principles

1. **Pin behavior first:** identify existing tests and run them (plus typecheck) before touching code. If coverage is thin for the area, add a small characterization test or record a before/after check.
2. **Small steps:** one mechanical transformation at a time (rename -> extract -> move -> simplify), verifying between steps. Avoid mixing refactors with feature/bug fixes in one change unless asked.
3. **Use the language/tooling:** TS/JS: `tsc --noEmit`, linter; Python: `pytest`/`ruff`/`mypy` if configured; Go: `go test ./...`, `go vet`; Rust: `cargo test`. Don't invent tools that aren't configured.
4. **Respect boundaries:** don't move validation out of main process, don't add Node imports to renderer code, keep trust/sandbox/permission guards, keep public IPC/RPC contracts unless migration is agreed.
5. **Keep diffs readable:** preserve unrelated formatting/comments; update imports and exports; remove dead code only after confirming no references (`grep`).
6. **Names and modules:** extract when a function has multiple responsibilities or is reused; avoid premature abstraction over one caller. Prefer clear explicit code over clever indirection.
7. **Error handling:** preserve existing error types/codes/messages that callers or tests rely on; don't swallow errors during simplification.

## Process

- Map callers with `grep` before renaming or moving exported symbols.
- Do the mechanical change with `edit` (targeted) or complete rewrite with `write` only when the file truly changes wholesale.
- Run typecheck/tests after each logical step; inspect `git diff --stat` to confirm scope.
- Delete temporary compatibility shims if not needed; don't leave both old and new paths.

## Report

Summarize what structure changed and why, list verification commands/results, and call out any behavior-adjacent decisions. If a refactor is too risky to complete safely, stop at a green intermediate state and explain the remaining plan.
