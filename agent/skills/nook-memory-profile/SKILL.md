---
name: nook-memory-profile
description: Use Pi Nook long-term memory, protected persona docs and agent profiles. Use when the user asks to remember something, update soul/user/AGENTS docs, curate facts, switch or clone profiles, export/import a profile, or customize persona without losing identity.
always-on: true
license: MIT
---

# Memory, persona docs and profiles

## Memory tool

Protected docs are full files under `<agentDir>/memory/`: `soul.md` (core personality), `01-user.md` (user preferences), plus root `AGENTS.md`. Legacy root `SOUL.md`/`USER.md`/`soul.md`/`01-user.md` are read and migrated into `memory/` without deleting originals.

All other durable knowledge is atomic facts in SQLite/FTS5 (`<agentDir>/memory/memory.db`). The prompt only receives a compact `ID — Title` index; load bodies on demand.

`memory` tool actions:
- Facts: `list`, `get`, `search`, `add`, `update`, `delete`.
- Protected docs: `read`, `write` (`soul.md`, `01-user.md`, `AGENTS.md`).

Usage rules:
- Store durable, factual, non-secret knowledge. Never store API keys, tokens, passwords, transient task details or guesses.
- `soul.md` is the core of personality: edit gently, never delete or empty it; preserve voice and values. `01-user.md` is for stable preferences. `AGENTS.md` is project-agnostic working agreements for this agent.
- Avoid duplicates; shorten long titles, merge duplicates, delete stale facts. Search before adding.
- If a memory fact conflicts with the live request or verified files, the live request and repo truth win; update the stale fact.

## Profiles

Agent Profiles v2 (sidebar ProfileSwitcher + Settings/ProfilesModal):
- Default profile is the base agent dir; named profiles are sibling dirs `<config>/pi-nook/profiles/<id>/` (id `^[a-z0-9][a-z0-9-]{0,31}$`, 0700) with `profile.json`. The active id is in `<config>/pi-nook/profiles.json` (0600).
- Per-profile state includes persona docs, memory DB, sessions, settings, permissions, models/auth inheritance, custom themeId and optional Nook palette. Global window bounds, base agentDir and plugins are shared.
- UI operations (IPC `profiles:*`): create (optionally clone persona/memory/palette — cloning never copies secrets/config/sessions), switch (live rebind), delete, export/import schema 1 (persona docs + optional Nook palette, never secrets), set Nook palette colors, export/import theme profiles.
- Profile-as-subagent: `subagent`/`swarm` task objects accept `profile` (id or name, case-insensitive); child runs use that profile's agentDir, memory/docs/settings/permissions/model/auth.
- The agent has no bridge to create/switch/delete profiles or edit persona docs outside `memory`; guide the user through the UI for profile management, and use `memory` for docs/facts in the active profile.

## Persona customization flow

1. Read `soul.md` and `01-user.md` with `memory read` before editing.
2. Make minimal, reversible edits that preserve the user's stated voice/values; do not replace the persona wholesale unless explicitly asked.
3. For project-specific conventions use project `AGENTS.md` (or project context), not global persona docs.
4. Verify by re-reading the doc (`memory read`) and confirming the file is non-empty.

## Boundaries

- Never write memory files directly with `edit`/`write` when the `memory` tool is available; `memory` enforces docs/protected names and DB migrations.
- Never export secrets; profile export is persona + palette only.
- Memory is per profile; switching profiles changes the active docs/facts.
