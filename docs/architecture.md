# Architecture

Pi Nook is an Electron desktop harness around the upstream Pi coding agent runtime:

```mermaid
flowchart LR
  UI["Renderer (React + Vite)<br/>src/"] <--> IPC["Preload + typed IPC<br/>electron/preload.ts"]
  IPC <--> MAIN["Main process<br/>electron/main.ts"]
  MAIN --> RPC["Pi RPC pool<br/>embedded vendor/pi"]
  RPC --> EXT["Bundled extensions<br/>agent/extensions/"]
  MAIN --> SVC["Services: providers, doctor,<br/>checkpoints, stage, chronicle,<br/>browser, vision, profiles, swarm"]
  SVC --> FS["Agent dir + workspace<br/>(~/.config/pi-nook/agent)"]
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

## Storage

- Agent data: `<XDG_CONFIG_HOME>/pi-nook/agent/` (override with `PI_NOOK_AGENT_DIR`).
- Profiles: sibling `<XDG_CONFIG_HOME>/pi-nook/profiles/<id>/`; active id in `profiles.json` (0600).
- Checkpoints: shadow git refs + sidecar under `<config>/checkpoints/`.
- Stage worktrees: `<userData>/stage/<repoKey>/<takeId>`; promoted only through conflict check + mandatory safety checkpoint.
- Browser/recall SQLite DBs live in the agent dir; verbose logs (opt-in) in `agent/logs/` JSONL 0600.
