# Architecture

Pi Nook is an Electron desktop harness around the upstream Pi coding agent runtime:

```mermaid
flowchart LR
  UI["Renderer (React + Vite)<br/>src/"] <--> IPC["Preload + typed IPC<br/>electron/preload.ts"]
  IPC <--> MAIN["Main process<br/>electron/main.ts"]
  MAIN --> RPC["Pi RPC pool<br/>embedded vendor/pi"]
  RPC --> EXT["Bundled extensions<br/>agent/extensions/"]
  MAIN --> SVC["Services: providers, doctor,<br/>checkpoints, stage, chronicle,<br/>browser, vision, profiles, swarm"]
  SVC --> FS["Agent dir + profiles<br/>(~/.config/pi-nook)"]
```

## Layers

- **Renderer** (`src/`): single Nocturne dark theme (`tokens.css`/`signature.css`), composer, chat timeline, modals, panels, Nook companion. No direct network access; strict CSP; talks only through `window.piDesktop`.
- **Main** (`electron/`): owns secrets, files, git, LLM provider config, browser views, processes and RPC sessions. IPC handlers are explicit and validate payloads.
- **Pi runtime** (`vendor/pi`): upstream MIT runtime spawned as embedded RPC; never patched.
- **Extensions** (`agent/extensions/`): Nook Prompt v2, mode/plan/swarm policy, tools catalog, memory, project map, browser tools, background processes, debug logging. All model-facing text is English-only.

## Context model

- System prompt is compact; `tools_catalog` is rebuilt from active tools.
- Dynamic context is sent as change-only user-role snapshots (`nook-context`) with persisted `nook-context-marker` entries; compaction/branch summaries reset them.
- Live mode awareness uses request-time reminders appended to the newest user message (`renderLiveModeReminder`) and `<runtime_state>` in the system addendum; reminders are never persisted.
- Ask/Plan are strictly read-only: mutating tools and delegation are hidden and blocked in `tool_call`.

## Profiles v2

Agent Profiles v2 isolate a complete agent directory, not just persona docs. The default profile is the base agent dir; every other profile is a sibling directory under `<config>/pi-nook/profiles/<id>/` (`<config>` = `<XDG_CONFIG_HOME>/pi-nook`). The active profile id is stored atomically in `<config>/profiles.json` (`0600`), and profile metadata (`name`, `description`, `createdAt`, plus an optional normalized `nook` palette) lives in `<profileDir>/profile.json`. Ids must match `^[a-z0-9][a-z0-9-]{0,31}$`, are path-guarded to the profiles root, and profile directories are created `0700`.

| Scope | Default profile | Named profile |
| --- | --- | --- |
| Agent dir | `<config>/agent/` (or `PI_NOOK_AGENT_DIR`) | `<config>/profiles/<id>/` |
| Canonical protected docs | `<agentDir>/memory/soul.md`, `<agentDir>/memory/01-user.md`, `<agentDir>/AGENTS.md` | same relative paths in the profile dir |
| Memory DB | `<agentDir>/memory/memory.db` | `<agentDir>/memory/memory.db` |
| Sessions | `<sessionRoot>/` (default `<agentDir>/sessions/`; swarm children in `sessions/swarm/`) | same |
| Config/secrets | `auth.json`, `models.json`, `models-store.json`, `settings.json`, `permissions.json`, `mcp.json`, `lsp.json`, `browser-settings.json`, etc. | same (profile-owned) |
| Checkpoints | `<config>/checkpoints/` | `<profileDir>/checkpoints/` |
| Swarm history | `<agentDir>/swarm-history.json` | `<agentDir>/swarm-history.json` |
| App prefs | `prefs.json` top-level (legacy fallback) + `profiles.default` overlay | `prefs.json` `profiles.<id>` overlay |
| Nook palette | `profile.json` optional `nook` (default Nocturne) | same |
| Custom Nook presets | `<config>/nook-presets.json` (global library, `0600`, not per-profile) | same global library |

- **Canonical docs and legacy migration.** Protected docs live canonically at `memory/soul.md`, `memory/01-user.md` and root `AGENTS.md`. Legacy root mirrors (`SOUL.md`, `USER.md`, `soul.md`, `01-user.md`) are still read and `prepareProfileRuntime` migrates them into `memory/` without deleting originals (existing canonical content wins, then clone source, then defaults); `soul.md` cannot be emptied.
- **Create, clone, export, import.** `createProfile` builds canonical docs from a clone source when `cloneFrom` is set and, unless `cloneMemory: false`, clones `<source>/memory/memory.db` with SQLite `VACUUM INTO` (includes uncheckpointed WAL rows; falls back to copying `.db` + `-wal`/`-shm`, `0600`). Cloning copies the source's optional `nook` palette along with docs/memory, and never copies `auth.json`, `models.json`, settings, permissions or sessions. Export/import (schema 1) carries only `SOUL.md`, `USER.md` and `AGENTS.md` plus profile name/description and the optional normalized `nook` palette — never secrets, memory, settings or sessions; import allocates a unique id suffix on collision and validates/normalizes `nook` when present.
- **Nook palette.** `profile.json` may carry `nook: { primary, secondary, accent, eyes }`; every field must be `#rrggbb` (normalized lowercase) and the default palette is Nocturne (`#c4a7ff`, `#8fb4ff`, `#6fd3d0`, `#061123`). `profiles:set-nook-theme` (`{ id, theme }`; `theme: null` resets to defaults) validates the palette in main, writes `profile.json` atomically and broadcasts `profiles:changed`. Malformed stored palettes are ignored on read and fall back to Nocturne. In the renderer, `src/lib/nook-theme.ts` resolves the active profile palette into CSS custom properties on `.app` (`--nook-primary/secondary/accent/eye` and derived `-rgb`, `-soft`, `-strong`, `-deep` values) plus `data-nook-profile`/`data-nook-custom`; `signature.css` consumes `--nook-*` for the Nook companion and Nook Office figure so colors update live on Save, Reset and profile switch, while app chrome remains the single Nocturne theme.
- **Custom Nook presets.** A global, reusable preset library lives in `<config>/nook-presets.json` (`{ version: 1, presets: [{ id, name, theme, createdAt }] }`, atomic `0600`) and is shared across all profiles — it is never stored in `profile.json`, cloned, or included in export/import. `electron/profiles.ts` exposes `listNookPresets(baseAgentDir)`, `saveNookPreset(baseAgentDir, { name, theme })` and `deleteNookPreset(baseAgentDir, id)`: names are trimmed to 1–40 chars, themes pass `normalizeNookTheme` (`#rrggbb` lowercase), saves are capped at 24 presets (`Preset limit reached (24)`), an existing name matches case-insensitively and keeps its id/`createdAt` while updating name casing + theme, new ids are unique `nook-<slug>` with `-2` suffixes, and reads ignore missing/corrupt files, invalid entries, duplicate/unsafe ids. Main exposes IPC `nook:presets:list` (returns `NookPreset[]`), `nook:presets:save` (`{ name, theme }` → `{ preset, presets }`) and `nook:presets:remove` (`id` → `{ presets }`); preload exposes `window.piDesktop.nook.presets.{list,save,remove}`; the store keeps `nookPresets` (not cleared by `resetForProfile`) with `loadNookPresets`/`saveNookPreset`/`deleteNookPreset`. No secrets are stored in the preset file.
- **Runtime preparation and inheritance.** `prepareProfileRuntime` runs on app ready, live switch and profile-as-subagent resolution. It ensures canonical docs, `memory/` and session dirs, and for named profiles best-effort inherits missing default config: `auth.json` is symlinked from the default profile (private-copy fallback when symlinking fails) so secret bytes are not duplicated, while missing `models.json`, `models-store.json`, `settings.json` and `permissions.json` are copied (`auth.json`/`permissions.json` `0600`). Existing profile files are never overwritten. Saving providers through Provider Hub writes atomically into the active profile's `auth.json` (replacing an inherited symlink with a profile-local file), `models.json` and `settings.json`.
- **Live switching.** IPC surface: `profiles:list`, `profiles:create`, `profiles:set-active`, `profiles:delete`, `profiles:export`, `profiles:import`, `profiles:set-nook-theme`; main broadcasts `profiles:changed` (`{ activeId, profiles }`). `profiles:set-active` persists the new id, stops the active RPC and removes its pool key (pooled background RPCs of other profiles stay pooled), prepares the target runtime, then `rebindProfileServices`: checkpoints base dir, close previous memory store + initialize the new one, restart Recall indexing, recreate MCP/skills services, shut down and restart LSP service + bridge, stop and recreate browser/search manager + bridge and reattach the window, restart the session watcher. It then broadcasts `profiles:changed`, `sessions:changed` and a swarm state preview. On failure it restores the previous profile, prepares and rebinds it, and rethrows. `profiles:delete` stops pooled RPCs of the deleted profile, closes its memory store, removes its directory (default is protected), resets active to default when needed and rebinds. The renderer `switchProfile`/`deleteProfile` guards busy/compacting with a confirm, sets `profileSwitching`, calls IPC, applies the payload, runs `resetForProfile()` + `boot()` and toasts; failure reloads the profile list. `setNookTheme` calls `profiles:set-nook-theme` and applies the returned profiles payload (live palette update for the active profile).
- **RPC pool and runtime env.** Pool keys are `profile:<profileId>:session:<abs-session-path>` or `profile:<profileId>:new:<abs-cwd>`; `rpc:rekey` and busy-session reporting stay scoped to the active profile. Each spawned Pi process receives `PI_CODING_AGENT_DIR=<active agentDir>`, `PI_NOOK_PROFILE_ID`, `PI_NOOK_PROFILE_NAME` and `PI_NOOK_PROFILES` (JSON catalog of `{ id, name, description }`). Agent-dir-scoped IPC (sessions, memory, permissions, providers, compaction, browser/search, MCP/LSP/skills, migration, doctor, attachments, checkpoints) resolves `getAgentDir()` dynamically or is rebound as above; the permissions bridge also resolves the active agent dir dynamically.
- **Per-profile app prefs.** `prefs.json` keeps global fields (`windowBounds`, `piBinary`, `agentDir`) and a `profiles` map with per-profile `lastSessionPath`, `lastWorkspace` and `recentWorkspaces` (max 12). `prefs:get`/`prefs:update` split profile fields into `updateProfilePrefs` and global fields into `updatePrefs`; named profiles do not inherit the default's legacy top-level session/workspace fields, while the default profile falls back to them and keeps them in sync.
- **Profile-as-subagent.** `subagent` and `swarm` task objects accept `profile` (id or display name resolved case-insensitively by `resolveProfile`; unknown profiles fail validation). The swarm runtime resolves and prepares the target profile, stores `profileId`/`profileName`/`agentDir` on the task, agent and group, and spawns the child with the profile's agentDir, session dir `<agentDir>/sessions/swarm`, role prompt `<agentDir>/swarm/runtime/<groupId>/<agentId>/role.md`, runtime/model/auth/settings/permissions and memory/docs; the role system prompt includes `Profile: <name> (<id>)`. `swarm-history.json` is stored per owning profile dir (last 30 groups); `findGroup` lazily scans sibling profile dirs so a group stays openable after switching, while `listGroups`/`listGroupsPreview` filter to the active profile dir.

## Storage

- Agent data: `<XDG_CONFIG_HOME>/pi-nook/agent/` (override with `PI_NOOK_AGENT_DIR`); this is also the default profile dir.
- Profiles: sibling `<XDG_CONFIG_HOME>/pi-nook/profiles/<id>/`; active id in `profiles.json` (0600); global custom Nook presets in `<config>/nook-presets.json` (0600); per-profile docs, memory, sessions, settings, providers, permissions, checkpoints, logs and DBs (see Profiles v2).
- Checkpoints: default `<config>/checkpoints/`; named profiles `<profileDir>/checkpoints/` (shadow git refs + sidecar).
- Stage worktrees: `<userData>/stage/<repoKey>/<takeId>`; promoted only through conflict check + mandatory safety checkpoint.
- Browser/recall SQLite DBs live in the agent dir; verbose logs (opt-in) in `agent/logs/` JSONL 0600.
