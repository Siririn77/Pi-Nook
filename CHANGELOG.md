# Changelog

## 0.3.32
- Message edit/retract on idle or active runs: user message actions are now `Edit` and `Retract` (`aria-label="Retract message"`, visible `Retract`; retraction persists `action: "retract-user"` branch points). They work on stopped threads and stay enabled while a run is streaming with a `Stop the current run ...` tooltip; clicking Edit, Retract, Retry or Roll back turn during an active run asks `window.confirm`, stops the run, waits for Pi to become idle, refreshes messages/branch state, then runs the message action with the message timestamp so the exact entry is targeted. Stopped/aborted assistant rows now render `.assistant-actions` with `Retry` and `Roll back turn` (plus the `Stopped by user.` notice), so interrupted turns can be retried or rolled back like completed ones.
- Stop and Escape handling: pressing `Escape` in a focused composer stops the active run (pending-edit cancel and history navigation keep precedence). `stopAgent` settles lingering running `toolExec` entries to `error` (`Stopped by user`) on abort and `agent_settled`, so stopped tool cards settle cleanly instead of staying in `status-running`.
- `agent/extensions/chat-control.ts`: `/nook-message <action> <ordinal> [timestamp]` accepts the new `retract-user` alias alongside `edit-user|rollback-user|rollback-assistant` and an optional numeric timestamp. An exact timestamp match takes precedence over the ordinal (an entry identified by timestamp is targeted even when the ordinal points at another message); malformed or non-positive timestamps return the usage error, and branch-point entries persist the supplied timestamp.
- Tests updated: `chat-control` covers the `retract-user` alias, timestamp precedence over ordinal, timestamp branch-point metadata, and malformed timestamp usage errors; `message-edit` covers the `Retract` selectors, enabled busy actions with the stop tooltip, busy confirm-and-stop Edit/Retract, stopped assistant row Retry/Rollback with JSONL persistence, and Escape stopping a focused run. Docs updated (`AGENTS.md`).

## 0.3.31
- Per-profile Nook colors: each Agent Profile has an optional Nook palette (`NookTheme { primary, secondary, accent, eyes }`) persisted in `profile.json` `nook`. The backend validates every field as `#rrggbb` and normalizes to lowercase, `null` resets the profile to the Nocturne defaults (`#c4a7ff`, `#8fb4ff`, `#6fd3d0`, `#061123`), malformed stored palettes are ignored and fall back to defaults, cloning copies the palette, and export/import (schema 1) carries the optional `nook` palette while still never exporting secrets. New IPC `profiles:set-nook-theme` saves or resets a profile palette and broadcasts `profiles:changed`.
- Live Nook theming: `src/lib/nook-theme.ts` resolves the active profile palette into CSS custom properties applied on `.app` (`--nook-primary/secondary/accent/eye` plus `-rgb`, `-soft`, `-strong` and `-deep` mixes) with `data-nook-profile`/`data-nook-custom` attributes. `signature.css` Nook color rules consume these variables, so the companion and Nook Office figure update live on Save, Reset and profile switch; app chrome stays on the single dark Nocturne theme.
- Palette editor: `NookThemeEditor` opens inline per profile card from a `Nook colors` button with a live `NookFigure` preview, a keyboard-navigable preset radiogroup (Nocturne, Ember, Tide, Moss, Sakura), four color pickers + hex inputs with `#rrggbb` validation and inline errors, and Save/Reset actions with busy locking and draft re-sync when the saved palette changes. `ProfilesModal` cards show a palette swatch and `nook: default|custom` pill; `ProfileSwitcher` menu items show palette dots; export copy and tooltips now say persona docs plus the optional Nook palette — never secrets.
- Custom Nook presets: save the current colors as a reusable named preset (`Preset name` input + `Save preset`, trimmed 1–40 chars, same-name overwrite case-insensitively keeps the id and `createdAt`), apply it, or delete it (`Delete preset <name>`). The preset library is global across profiles (not per-profile, not part of profile export/import) and stored in `<config>/nook-presets.json` (`{ version: 1, presets: [{ id, name, theme, createdAt }] }`, atomic `0600`, max 24 presets, unique slug ids `nook-<slug>` with `-2` suffixes, themes normalized `#rrggbb`, malformed entries/ files ignored on read, no secrets). New backend API `listNookPresets`/`saveNookPreset`/`deleteNookPreset` in `electron/profiles.ts`, IPC `nook:presets:list|save|remove`, preload `window.piDesktop.nook.presets.*` (`list`/`save`/`remove`), store state `nookPresets` with `loadNookPresets`/`saveNookPreset`/`deleteNookPreset` (survives `resetForProfile`). Custom presets render after the five built-ins as `.nook-preset-wrap` radios (`.nook-preset.is-custom` + `.nook-preset-custom-badge`) with a sibling `.nook-preset-remove` button; Arrow/Home/End navigation skips delete buttons; `.nook-preset-form` holds `.nook-preset-name-input` + `.nook-preset-add-btn` and `.nook-preset-error` is reserved for inline errors. Saving a custom preset never auto-saves a profile palette.
- Tests updated: `nook-theme` unit coverage (palette validation/normalization, defaults, reset, clone, export/import, plus global custom preset storage `0600`, slug/overwrite/limit/delete/robust reads/errors), `profiles` nook palette tests, `nook-theme-ui` (editor, presets, hex validation, live preview, Save/Reset, swatch/pill/dots, custom preset save/apply/reload/keyboard/delete), and `profiles-ui` updates for the new copy and Nook colors controls.

## 0.3.30
- Agent Profiles v2 — live multi-profile switching without restart. Each profile keeps its own chats/sessions, memory DB, canonical protected docs, app prefs, provider credentials/models/settings, permissions, checkpoints, browser/search data, MCP/LSP/skills config, compaction settings and swarm history. `profiles:set-active` stops the active RPC, prepares the target profile runtime, rebinds agent-dir-scoped services (checkpoints dir, memory store, Recall indexer, MCP/skills, LSP service + bridge, browser/search manager + bridge, session watcher), broadcasts `profiles:changed` and rolls back to the previous profile on failure; pooled background RPCs of other profiles stay pooled, and RPC pool keys are namespaced by profile (`profile:<id>:session|new:<path>`). Per-profile app prefs live under `prefs.json` `profiles.<id>` (`lastSessionPath`, `lastWorkspace`, `recentWorkspaces`) while window bounds, `piBinary` and base `agentDir` stay global; the default profile falls back to and syncs the legacy top-level fields.
- Profiles v2 storage and canonical docs: named profiles live in sibling `<config>/pi-nook/profiles/<id>/` directories (slug id + path guard, `0700`, metadata in `profile.json`), the default profile is the base agent dir, and the active id is stored atomically in `<config>/pi-nook/profiles.json` (`0600`). Canonical protected docs are `memory/soul.md`, `memory/01-user.md` and root `AGENTS.md`; legacy root mirrors (`SOUL.md`/`USER.md`/`soul.md`/`01-user.md`) are still read and migrated into `memory/` without deleting originals. Cloning copies docs plus a WAL-safe memory DB (`VACUUM INTO` with main/WAL/SHM copy fallback, `0600`) and never copies auth, models, settings, permissions or sessions. Runtime preparation inherits missing default config best-effort: `auth.json` via symlink (private-copy fallback, no secret byte duplication) and copies of `models.json`, `models-store.json`, `settings.json`, `permissions.json`; existing profile files are never overwritten. Export/import (schema 1) carries only `SOUL.md`, `USER.md` and `AGENTS.md` — never secrets, auth, models, settings, sessions or memory.
- Profile-as-subagent: `subagent` tasks (and `swarm` task objects) accept a `profile` id or name; the Pi extension advertises available profiles from the `PI_NOOK_PROFILES` catalog, and main injects `PI_NOOK_PROFILE_ID`/`PI_NOOK_PROFILE_NAME`/`PI_NOOK_PROFILES` into RPC sessions. Child runs resolve the target profile (case-insensitive id/name, unknown profile error) and use its agentDir, `<agentDir>/sessions/swarm` session dir, memory/docs/settings/permissions/model/auth, role prompt and runtime paths; group/agent state records `profileId`/`profileName`, and `swarm-history.json` is partitioned per profile with lazy lookup across sibling profile directories.
- Profiles UI: new sidebar-bottom `ProfileSwitcher` (button with `aria-haspopup="menu"`/`aria-expanded`, upward `role="menu"` with `role="menuitemradio"` + `aria-checked` items, chat counts/Default badge/description, `Manage profiles…` footer, Arrow/Home/End keys, Escape + outside-click close with focus return, Spinner/disabled state while switching — no native select). `ProfilesModal` refreshed: large modal with create form (name, description, optional id, `HarnessSelect` clone source, clone-memory toggle, Import/Refresh), `.profile-card` rows with active/default badges, description, `chats`/`memory`/`docs` meta pills and id, live `Use profile`, Clone, secrets-free Export, guarded Delete, and live-switch/secrets-free footer copy.
- Doctor checks canonical protected docs (`memory/soul.md`, `memory/01-user.md`, `AGENTS.md`) with legacy root fallback and reports canonical present / legacy fallback / missing details. Evals updated: `profiles` (canonical docs + legacy migration, WAL-safe clone, auth symlink/config inheritance, session counts, export/import without secrets, delete/path guards), `doctor` (canonical docs, precedence over legacy mirrors, legacy fallbacks), `swarm-runtime` and `swarm-extension` (profile selector schema/guidance/forwarding, per-profile agentDir/session/prompt/history isolation, unknown profile).

## 0.3.29
- Composer session row: restored inline ghost quick actions for `Compact context` (`.composer-chip-compact`; disabled with a Spinner and `Compacting context…` while compacting) and `Reload app` (`.composer-chip-reload`; remains available during compaction and confirms while busy/compacting) right before the More menu. The More menu still exposes both `Compact context` (Session section) and `Reload app` (App section) while idle and compacting. Reload uses the existing `app:relaunch` IPC for a true process relaunch so updated main-process code loads; in packaged AppImage runs it relaunches through `$APPIMAGE`, and a headless-eval guard prevents eval/smoke instances from restarting. Regression coverage in `composer-ui` (inline quick actions + idle menu items, labels/roles/sections, safe Reload click, screenshot) and `compaction-settings` (idle presence, busy compact action + menu item, mocked-confirm Reload path); docs updated.

## 0.3.28
- Harness-only controls: replaced every native `<select>/<option>` in the renderer (12 selects across 9 components) with a shared `HarnessSelect` — combobox trigger, portal fixed listbox/option menu with selected state, keyboard navigation (Arrow/Home/End/Enter/Escape), outside-click dismissal, focus return, viewport-aware flip/margins, and preserved trigger classes/`data-*` attributes. Removed `scrollbar-width: thin` and `scrollbar-color` declarations that disabled Chromium webkit scrollbars; added global thin rounded webkit scrollbar styling with suppressed scrollbar buttons/corner in `base.css`, keeping `scrollbar-width: none` only for intentionally hidden rails. New `native-controls` unit eval; updated `settings-ui` (zero native controls, ARIA/keyboard/selection/focus), `memory-ui`, `permission-prompt-ui`, `recall`, and docs.
- Swarm stream reliability: long-running subagent/swarm runs no longer fail at ~300s with `terminated` / `Client disconnected`. The `scheduleEmit` throttle timer called `emitState(group)` without the immediate flag, which only re-armed the throttle, so NDJSON spawn/follow streams could stay silent through long agent turns and hit Node fetch/undici's 300s body timeout; the resulting client disconnect cancelled the group. `scheduleEmit` now flushes `emitState(group, true)`, and main/follow NDJSON streams emit `heartbeat` keepalive lines every 15s (configurable `streamHeartbeatMs`); the Pi extension ignores heartbeat lines. Regression coverage in `swarm-runtime` (live progress state + heartbeats on a quiet stream) and `swarm-extension` (heartbeat handling).

## 0.3.27
- Composer row balance: option 1 layout. Top row now groups run settings semantically — `Mode · Agent · Permissions` on the left and `Model · Reasoning · View plan` on the right; bottom row is a transport rail — `Attach · Workspace` on the left, an expanding Context rail (ring + % + thin `ContextMeterBar`) across the middle, and `More · Send` on the right. Removed the full-width divider between rows; the meter mirrors ring percentage/tone (cobalt, amber ≥85%, estimated/compacting opacity) and the Context rail is the click target for the Context modal. Updated `composer-ui` fixture/assertions (34% fill, placement, overflow, 1440/1280/1024) and docs.

## 0.3.26
- Composer two-row layout: the single toolbar became two borderless ghost rows. Top row holds run settings — Mode with a compact edits-off lock indicator replacing the old separate `Edits off` badge, Agent with a short `Sole`/`Swarm` chip label (full names in menu/aria/title), Permissions, and a quiet View-plan icon. Bottom row holds session/send — attach, Session menu, Context ring + % with a quiet compacting spinner, Model basename with ellipsis/tooltip, Reasoning label, More menu with `Compact context` busy state, and Send as the only filled accent. Removed the standalone compact button and `.composer-plan-badge`; `.is-warn` Never ask stays amber with readable text.
- Updated `composer-ui`, `mode-dropdowns`, `compaction-settings`, `swarm-delegation` and the delegation eval harness for the two-row layout, lock indicator, More-menu compaction and short Agent label; responsive checks cover 1440×920, 1280×800 and 1024×600 with zero overflow.

## 0.3.25
- Swarm subagent provider-failure resilience: subagents no longer die on a transient provider error. Pi's child-session auto-retry (`auto_retry_start`/`auto_retry_end`) is surfaced as `auto_retry` timeline events with `retrying n/m` activity; `SwarmRuntime` adds an outer retry loop that restarts the task in a fresh Pi child when Pi's retries are exhausted/disabled/unclassified or the child exits unexpectedly (same worktree/workspace, retry note in prompt, original soft deadline preserved, up to 3 retries with 2s→10s exponential backoff, `agent_retry` timeline events, `retryCount`/`maxRetries` in agent state). Deterministic failures (auth, quota/billing, context overflow, model not found, bad/invalid request) fail fast; cancel, budget, recall and soft-deadline paths bypass retries. Regression coverage: `swarm-runtime` (Pi inner retry, swarm outer restart, auth fail-fast) and `swarm-events` (retry summaries); docs updated.

## 0.3.24
- Expanded the real-LLM mode-awareness eval from 9 to 12 scenarios per model: fresh-session first-turn matrix for all six Ask/Plan/Build × Sole/Swarm combinations (including default Build + Sole and Ask/Plan with stored Swarm → unavailable), delegation/mode switch cycles (sole ↔ swarm, Ask/Plan restoration, stored delegation preserved), and natural-language awareness answers (English/Russian parser). Latest gate on both default models: 76/76 steps, awareness 56/56, behavior 12/12, Swarm first-action 2/2, zero Sole leaks/tiny failures.

## 0.3.23
- Fix: `never-ask` mode no longer opens a permission prompt for bash commands. Bash parsing kept treating the `&` inside `2>&1` as a background separator, so a segment ended with `2>` and failed as a missing redirect target; policy/extension/bridge then overrode the never-ask allow with `ask` and reported the first segment's misleading `mode:never-ask` rule. Redirect operators (`2>&1`, `1>&2`, `2>/dev/null`, `&>`, `2>>`, `>|`, fd duplication) now stay in their segment and parse correctly; never-ask never prompts (policy ask fallbacks resolve to allow, genuinely malformed commands are denied safely), the deciding segment supplies the matched rule, and regression tests cover the exact command plus parser cases.

## 0.3.22
- Composer permissions mode switcher: switch Always ask / Smart ask / Never ask directly from the Composer toolbar (`.composer-chip-permissions`, after Agent before View-plan), with shield icons, warning style for Never ask, accessible radio menu (keyboard/ARIA/outside click/upward), and persistence through `store.setPermissionMode` -> `permissions.set` without changing tool rules, bash presets or sandbox config. Label stays readable while the toolbar stays one row with zero overflow at 1440×920 and 1024×600.
- Updated `composer-ui` eval with permissions menu, persistence, keyboard, 0600/config-preservation and responsive checks; docs (`AGENTS.md`, `docs/design.md`).

## 0.3.21
- Permissions & sandbox system: three modes (`always-ask`, `smart` default, `never-ask`), per-tool allow/ask/deny glob rules, bash presets + segment parser (deny-wins, redirects/substitutions, per-segment test), `permissions.json` (`0600`, lock + atomic writes, hot reload), in-memory session approvals, sensitive-path/workspace path guards. Optional sandbox (`off` default / `read-only` / `workspace-write`, network, `failClosed`, extra writable paths) for `bash` and `background_process` using `bwrap`/`sandbox-exec`; Windows has no backend (fail-closed when enabled). Loopback bearer permission bridge for RPC + swarm subagents with timeout/abort and headless fail-closed; Pi extension `permissions.ts` with hard-guard ordering and TUI fallback.
- Settings 2.0: large two-column modal (`min(1080px, 100vw-40px)` × `min(760px, 100vh-40px)`) with 220px category nav + independent content scroll, six logical categories (General, Permissions & Sandbox, Models & Providers, Integrations, Diagnostics, Advanced), ARIA tabs + keyboard navigation, preserved existing settings sections; fits 1024×600.
- Permissions & Sandbox UI (mode cards, grouped tool rules + custom globs, bash preset/rule editor + command test, sandbox panel) and Permission Prompt overlay (queue, requester metadata, redacted preview, Deny/Allow once/Allow for session/Always allow tool or command with pattern validation, focus trap/Esc).
- Mandatory Swarm prompt: Build+Swarm now uses MUST wording (`YOU MUST USE THE SWARM TOOLS (subagent / swarm) TO COMPLETE TASKS`, MANDATORY FIRST ACTION RULE) across runtime state, `NOOK_CORE_PROMPT`, Swarm instructions/descriptions/guidelines, nudge and `/swarm on` notice; tiny pure-chat/no-tool exception kept, Sole/Ask/Plan unchanged. Real mode-awareness gate raised to first-action ≥0.90.
- Prompt-cache-safe runtime state: removed ephemeral mutation of the newest user message in the `context` hook; a compact turn-start `nook/runtime_state` custom snapshot is persisted once per turn in `before_agent_start` (latest-snapshot dedupe, re-injected after compaction/branching and when cycling back to an earlier mode, system `<runtime_state>` authoritative).
- Nook companion stays bottom-anchored in the composer gutter (`--composer-bottom-pad`): growing textarea/attachments/queue-bar no longer moves Nook; regression geometry test in `nook-ui` (≤1px deltas).
- Tests/docs: `permissions` unit (100 checks), `settings-ui`, `permission-prompt-ui`, updated prompt/swarm/mode tests, Doctor permissions/sandbox checks, security/design/testing/evals docs.

## 0.3.20
- README redesign: compact showcase (180 lines / ~12 KB) with hero, fresh v0.3.19 screenshots (empty state, chat/todo strip, Command Deck), What it is / is not table, 8 linked highlights, platform download table, Mermaid mode/delegation and architecture diagrams, storage table, testing status, docs grid, collapsible shortcuts.
- Updated `docs/screenshots/{hero,chat,command-deck}.png`; removed stale `plan.png`.

## 0.3.19
- macOS release job builds separate arm64 + x64 dmg/zip artifacts on macos-latest instead of universal merge (avoids @lydell/node-pty dual-arch prebuild collision).

## 0.3.18
- RPC smoke selects the highest available thinking level instead of hardcoding `max` (mock model exposes up to `high`).

## 0.3.17
- Clean RPC smoke mock model declares reasoning/cost/input so thinking-level assertions pass in an empty CI profile.

## 0.3.16
- `rpc-smoke` clean mode now creates an isolated temp agent dir with a mock provider model, so CI works without credentials.

## 0.3.15
- CI: ensure Electron binary is installed before RPC smoke in evals workflow.
- Release workflow split into linux/windows/macos jobs so draft release is not blocked by macOS runner queue; macOS artifact attaches when its job completes.

## 0.3.14
- CI fixes: deterministic swarm env in modes-extension unit test, poll stdout in background-process unit test; release workflow builds one macOS universal artifact on macos-latest instead of retired macOS runners.

## 0.3.13
- Final release readiness: fixed Linux deb author metadata, packaged E2E picks the current version artifact and cleans up its process group; README positioning/docs links/strict read-only wording; ROADMAP release-readiness summary; tag `v0.3.13`.

## 0.3.12
- Cross-platform packaging config (Linux AppImage/deb, Windows NSIS/zip, macOS dmg/zip), release workflow with draft GitHub Releases and per-platform checksum manifests.
- `scripts/packaged-e2e.mjs`: verifies real artifacts, writes `SHA256SUMS.txt`, launches the Linux AppImage headless via CDP against a throwaway profile.
- Docs: architecture, modes & delegation, providers, testing, development, security, troubleshooting, FAQ, design, release operations; community files (CONTRIBUTING, CODE_OF_CONDUCT, SECURITY, SUPPORT, issue/PR templates, CODEOWNERS, dependabot).

## 0.3.11
- Eval repairs: attachments prompt selection, strict read-only Ask/Plan contract updates for compaction-settings and swarm-delegation, hidden-window browser fallbacks.

## 0.3.10
- Agent Profiles v1: create/clone/switch/delete, canonical SOUL/USER/AGENTS docs with legacy mirrors, memory DB clone, secret-free export/import.

## 0.3.9
- Browser Vision QA pixel diff: pure-Node PNG decode/encode + diff PNG, `/vision/diff` bridge route, `browser_visual_diff` tool.

## 0.3.8
- Swarm polish: copy group summary (Markdown) from Mission Control.

## 0.3.7
- Chronicle timeline tree with tool durations/errors/tokens and branch-from-here; Stage takes comparison.

## 0.3.6
- Nocturne Stage v1: isolated worktree rehearsals, diff, promote with safety checkpoint/conflict check, discard.

## 0.3.5
- Provider Hub v2 model refresh + Doctor v2 checks (model registry, protected docs, DB/log/checkpoint storage).

## 0.3.4
- `background_process` tool (start/list/status/logs/wait/stop) with cwd guard, ring buffers, soft wait, group stop, shutdown cleanup.

## 0.3.3
- Provider Hub (30+ presets, local/custom endpoints, test, hot reload), Doctor, verbose JSONL logging + payload trace, real LLM mode-awareness eval harness, strict read-only Ask/Plan, request-time mode reminders + Swarm first-action nudge, headless offscreen evals, composer prompt history, todo numbering fix, Nook study-book redesign.

## 0.3.2
- Nook Prompt v2, Project Map v2, English model-facing docs/memory index, context snapshot markers.

## 0.3.0
- Mission Control 2.0, Nook Office v2, Command Deck, Workbench, Flight Recorder, Recall 2, Frame foundation, UI overhaul.
