---
name: security-review
description: Audit code, configuration and agent-facing tools for security and privacy risks including auth gaps, path traversal, injection, secret leakage, permission weakening, untrusted input and unsafe defaults. Use for security-focused reviews, bridge/tool changes, or before exposing new surfaces.
license: MIT
---

# Security review

Treat all external input (renderer, HTTP bodies/headers, query params, files, env, web pages, MCP/LSP output, attachments) as untrusted.

## Checklist

1. **Trust boundaries and auth**
   - Every loopback bridge checks bearer token with constant-time compare, binds `127.0.0.1`, validates the active profile/workspace header, rejects stale callers.
   - New IPC handlers are registered deliberately; renderer only uses `window.piDesktop`; `ALLOWED_COMMANDS` in main is updated for new RPC commands.
   - No raw shell/filesystem/Electron exposure to the renderer or agent tools; subagents don't receive write/config bridges.
2. **Path safety**
   - Reject absolute/`..`/NUL where relative expected; canonicalize (`realpath`) and verify `isInside` allowed root; reject symlink escapes; validate managed roots; avoid TOCTOU where feasible.
   - Don't write outside user/project/config dirs; use temp + rename for atomic writes; set 0600/0700 for config/secrets.
3. **Secrets**
   - API keys/tokens/passwords are write-only: never returned, logged, echoed in errors, copied into memory/skills/routines/files/args.
   - Error messages must not include credentials or full request bodies; logs redact auth headers/keys.
   - Vault encryption fails closed; no plaintext fallback.
4. **Injection**
   - No `eval`, `new Function`, unvalidated RegExp from user input without length/compile checks, no SQL/shell/HTML injection; render markdown/HTML with sanitization; escape dynamic text.
   - Shell commands use fixed argv or explicit quoting; sandbox/permission rules still enforced.
   - SSRF guards for fetch/media/model downloads: allowed schemes/hosts, no private networks unless explicitly configured, size/time limits.
5. **Authorization and policy**
   - Permission rules/policy cannot be bypassed by new tools; ask/plan/read-only blocks and sandbox remain authoritative; new tools are catalogued with correct risk (write/ask) and excluded where needed.
   - Project-scoped skills/MCP/LSP remain gated by trust; don't auto-trust.
6. **Resource limits**
   - Bounded body sizes, file sizes, counts, timeouts; cleanup temp files/processes; no unbounded recursion/memory/CPU.
7. **Dependencies/config**
   - No new deps without justification; check install scripts/unpinned versions; CSP unchanged or stricter; `contextIsolation`/`sandbox` on.

## Reporting

List findings ordered by severity with `file:line`, exploit/precondition, impact and concrete fix. Note what you verified by reading vs dynamic test. Never publish secrets found; report location only and suggest rotation. If you fix issues, re-run relevant tests and confirm guards still reject bad input.
