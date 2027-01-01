---
name: nook-ide-workspace
description: Work with the Pi Nook IDE workbench, workspace trust, project setup, project context and edit proposals. Use when the user asks about opening the IDE, proposing edits for review, trusting a workspace, project skills/MCP/LSP, project map, or initializing project context.
always-on: true
license: MIT
---

# IDE, workspace and project setup

## Edit proposals (`propose_edit`)

Use the `propose_edit` tool to submit a reviewable diff to the Pi Nook IDE instead of editing files directly when the user wants to review changes:
- Params: workspace-relative `filePath` (no leading slash, no `..`), `newText`, optional `oldText` (exact existing snippet; omit for full-file replacement/new file), optional `baseHash` from `read_file`, optional `title`.
- It **never writes to disk**: the file changes only when the user clicks Accept in the IDE; Reject discards. Report the pending proposal id and wait for acceptance before claiming the edit landed.
- Available only inside Pi Nook desktop Build mode; hidden in Ask/Plan and subagents.

## Workspace and trust

- The workspace root is the chat's working directory. IDE file operations are path-guarded inside the workspace; `IdeService` rejects escapes and symlink tricks.
- Project-scoped resources require explicit trust: `.pi/skills`, `.agents/skills`, `.pi/mcp.json` and project LSP config stay hidden/disabled until the user clicks **Trust project** (Skills/MCP/LSP trust banners). Trust is stored in `<agentDir>/project-trust.json` and is separate from Pi's own trust store. Never claim a project is trusted; verify via `nook_config skills.list` (`projectTrusted`).
- Untrusted projects still allow user/global skills, builtin skills, user MCP/LSP servers and normal file edits within policy.

## Project context and map

- `/init` (init extension) scans the repository deterministically and updates project map/context; `PROJECT-MAP.md` is the compact map. Use `read`/`grep`/`find`/`ls` for real exploration; the map is background guidance that can be stale.
- Project context files (for example `AGENTS.md`, `PROJECT-MAP.md`) are injected as background; live user requests and runtime state win.
- The context breakdown view (`context:breakdown`) explains what is in the context window; use it when the user asks why context is large, not to edit files.

## Project skills, MCP and LSP

- Create project skills with `nook_config skills.create { skillScope: "project", ... }` after trust; they live in `<workspace>/.pi/skills`. See `nook-plugins-skills`.
- MCP servers and LSP servers are configured in Settings → Integrations (IPC `mcp:*` / `lsp:*`); project configs need trust. Agent tools see MCP as `mcp__<server>__<tool>` and LSP via the read-only `lsp` tool/diagnostics.
- Terminal panel and background processes follow permission rules/sandbox; never use them to bypass the bridge validators.

## Agent rules

- Prefer `read`/`grep`/`find`/`ls` for inspection; `edit`/`write` when direct edits are requested; `propose_edit` when review in IDE is wanted.
- Do not modify `.git` internals, trust files, or project configs (`.pi/mcp.json`, `.pi/settings.json`) by hand for covered flows.
- Verification: after `propose_edit`, check the pending proposal status in the IDE; after creating project skills, confirm they are listed and trusted.
