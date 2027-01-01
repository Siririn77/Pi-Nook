<p align="center">
  <img src="docs/logo.svg" width="104" alt="Pi Nook logo" />
</p>

<h1 align="center">Pi Nook</h1>

<p align="center">
  <strong>A calmer way to build.</strong><br />
  A quiet, themeable desktop harness for the Pi coding agent — Spotlight & Inbox, routines, focus coach, visual context capture, local-only voice, model routing, themes, languages, plugins, context insight, remote control and an agentic IDE in one calm instrument. No external <code>pi</code> binary required.
</p>

<p align="center">
  <a href="https://github.com/Siririn77/Pi-Nook/releases"><img src="https://img.shields.io/github/v/release/Siririn77/Pi-Nook?style=flat-square&color=6FD3D0&label=release" alt="Latest release" /></a>
  <a href="https://github.com/Siririn77/Pi-Nook/actions/workflows/evals.yml"><img src="https://github.com/Siririn77/Pi-Nook/actions/workflows/evals.yml/badge.svg" alt="Evals status" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-8FB4FF?style=flat-square" alt="MIT License" /></a>
  <a href="https://pi.dev"><img src="https://img.shields.io/badge/built%20on-Pi-C4A7FF?style=flat-square" alt="Built on Pi" /></a>
  <img src="https://img.shields.io/badge/platform-Linux%20%7C%20Windows%20%7C%20macOS-FF96A9?style=flat-square" alt="Linux, Windows, macOS" />
</p>

<p align="center">
  <a href="#highlights">Highlights</a> ·
  <a href="#screenshots">Screenshots</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#modes--delegation">Modes</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#testing--release-status">Testing</a> ·
  <a href="#docs">Docs</a> ·
  <a href="#keyboard-shortcuts">Shortcuts</a>
</p>

<p align="center">
  <img src="docs/screenshots/hero.png" width="920" alt="Pi Nook — empty workspace on the Nocturne stage" />
</p>

## What it is — and what it is not

| | |
| --- | --- |
| **Pi Nook is** | A local-first desktop harness built on the upstream Pi runtime: strict Ask/Plan/Build modes, Sole/Swarm delegation with real-LLM evals, a secret-safe Provider Hub, Doctor, shadow checkpoints, Stage worktrees, Chronicle, browser + Vision QA, background processes, Agent Profiles v2, Settings 3.0, a theme engine + Theme Studio, 12-language UI with RTL, data-only/code plugins, Context Breakdown, Remote Access, Git line stats, an Agentic IDE Mode, a proactive workflow (Spotlight, Quick Capture, Inbox, Routines, Focus Coach), explicit Visual Context Capture, a local Model Router + Cost Guard, a main-process Secrets Vault + encrypted backups, Accessibility & Reading Mode, Help/Onboarding, a local `nook` CLI/API/MCP control surface and **fully local-only speech-to-text** — packaged for Linux, Windows and macOS. |
| **Pi Nook is not** | A hosted service, cloud IDE, or a sandbox that makes autonomous shell access risk-free. It is not a fork of Pi (`vendor/pi` stays upstream), it does not hide unsigned-build warnings, and roadmap items are marked as backlog — not claimed complete. Remote Access is a control surface only (no raw shell/RDP) and never bypasses Pi permissions; code plugins are not OS-sandboxed. |

## Highlights

- **Spotlight, Quick Capture & Inbox** — `Ctrl/Cmd+K` opens a universal accessible Spotlight (actions, commands, sessions, inbox, files, settings, memory facts; `>`/`@`/`#` scopes preserved; `F1` still opens Command Deck). `Ctrl/Cmd+Shift+Space` opens a compact Quick Capture HUD (in-app and global shortcut, URL→link detection, title/tags, `Ctrl/Cmd+Enter` save). A persistent local Inbox keeps notes/tasks/links/ideas/snippets with kind filters, search, done/edit/archive/delete, insert into composer and start chat. → [Architecture](docs/architecture.md)
- **Fully local-only Voice & Speech (STT)** — dictation is processed entirely on this PC: **audio never leaves the machine; there is no cloud/OpenAI-compatible/remote STT provider, no API-key or endpoint field, no telemetry and no audio/transcript logging or storage**. Chain: **Telegram TinyASR (primary, Apache-2.0, on-device)** → **local whisper.cpp (optional fallback, MIT)**. If neither local engine/model is ready, transcription fails with a structured local setup error and never touches the network. No binaries or models are bundled; user-installed local paths (`tinyasr`, `whisper-cli`) and TinyASR `.tzf.gz` model packs from [TelegramMessenger/TinyASR](https://huggingface.co/TelegramMessenger/TinyASR) are configured in **Settings → Voice & Speech** (explicit Download model only, HTTPS allowlist, ≤64 MiB). Composer mic captures 16 kHz mono PCM16 in memory after an explicit click, inserts the transcript at the cursor for review, and auto-send is OFF by default. → [Voice & Speech](#voice--speech--fully-local-dictation)
- **Routines & Automations** — local-first scheduled routines (interval / daily / weekly local time) with restricted actions (`prompt_session` on an existing pooled session, `inbox_note`, `notify`; no shell/exec/network actions). Disabled by default, explicit enable confirmation, 30 s scheduler only while the app is open, overlap lock, bounded redacted history and a `routines` agent tool (Build only, excluded from subagents). → [Architecture](docs/architecture.md)
- **Focus Coach — Next Action + Focus Sessions** — deterministic local suggestions from todos, plans, swarm, inbox, git and tool errors with secret redaction and quiet rules (no network/LLM/shell), plus a timestamp-derived focus timer (15/25/45/60 presets, pause/resume/finish/stop, breaks, stats and bounded history) in the TopBar/Settings HUD and a focus session modal. Active sessions dim chrome without overwriting your focus-mode preference. → [Design](docs/design.md)
- **Visual Context Capture** — explicit user-initiated desktop/window capture, clipboard paste/import, annotation (rectangle, arrow, pen, highlight, text, destructive redaction), Copy image, local temp save and Attach to composer; plus an embedded-browser element picker whose safe overlay never reads form values and blocks password fields. Renderer never passes filesystem paths; nothing is uploaded or captured in the background. → [Security](docs/security.md)
- **Model Router & Usage/Cost Guard** — transparent local rule routing (task/phrase/context/provider/model matching, priority + fallbacks, unknown pricing never fabricated) and a local usage ledger with budget guard (`warn`/`block`/`downgrade`). Both are disabled by default with unlimited budgets; all model switches reuse existing model actions and never bypass Pi permissions. → [Architecture](docs/architecture.md)
- **Secrets & Env Vault + Encrypted Backup** — write-only main-process vault using OS `safeStorage` (ciphertext-only, fail-closed `VAULT_UNAVAILABLE`, no plaintext fallback, no reveal control, main-process clipboard). Opt-in env injection into the embedded Pi runtime with explicit warning. Passphrase-encrypted `.nookbackup` (scrypt + AES-256-GCM) for preferences/themes/locales/inbox/routines/router/focus/IDE comments/data-only plugins and optionally vault secrets, explicitly excluding sessions, auth, provider secrets, remote tokens and agent docs. → [Security](docs/security.md)
- **Accessibility & Reading Mode** — dyslexia-friendly local font stack, comfortable Reading Mode, full-screen Reader overlay, Bionic reading, reading ruler, width/line-height/letter-spacing/font-size controls, persisted in `prefs.json` + `localStorage`. No external fonts or network requests; code stays monospace and LTR in RTL locales. → [Design](docs/design.md)
- **Onboarding, What's New & Help Center** — six-step first-run onboarding, versioned What's New highlights (v0.5.0 + v0.4.0), and a searchable local Help Center with 21 topics, keyboard shortcut reference, quick actions/Settings deep links and safe http(s)-only external links. Headless evals never auto-open modals; `Ctrl/Cmd+Shift+H` opens Help. → [Design](docs/design.md)
- **Local CLI, loopback API & MCP bridge** — a 127.0.0.1-only control-surface API auto-starts with Pi Nook (bearer token in a `0600` connection file, rotated each launch) and powers the `nook` CLI plus an optional opt-in MCP stdio bridge (`nook-mcp`). Manage inbox/focus/routines, inspect sessions/status, preview router decisions and read usage summaries without raw shell, RPC or filesystem access and without bypassing Pi permissions. → [CLI, local API & MCP](#cli-local-api--mcp-bridge)
- **Settings 3.0 + ADHD controls** — 18-category / 62-section Settings with a 240px rail, live search (category + section title/description, keyboard results, deep links), and practical comfort controls: density (`comfortable`/`compact`/`spacious`), high contrast, outline/dim focus mode, launchpad visibility, quiet notifications, Calm defaults, font scale and reduced motion; legacy categories map to their new homes. Planned areas are labeled `Planned` shells without fake controls. → [Testing](docs/testing.md)
- **Themes, Theme Studio & Nook authoring** — 8 immutable built-in themes (Nocturne default, Neon Arcade, Ember Forge, Glacier Bloom, Sakura Dusk, Forest Terminal, Solar Flare, Deep Ocean) and custom themes with strict validated tokens, OKLCH math and a 15-check WCAG contrast audit with Auto-fix (Save blocked until pass). Theme Studio handles library/import/export, live preview, seed/style/Nook palette editing and per-profile active themes; per-profile Nook colors remain an override. An agent `theme` tool can create/apply/preview themes through a bearer-guarded bridge with Keep/Discard preview and a 10s Undo toast. → [Design](docs/design.md)
- **12 languages + RTL** — English plus `zh-CN`, `hi`, `es`, `fr`, `ar` (RTL), `pt-BR`, `ru`, `bn`, `ur` (RTL), `id`, `de` with exact 1923-key parity, live switching, Arabic/Urdu RTL layout with LTR code/hex/ID/path inputs, and strict data-only custom locale packs stored under the Pi Nook config. English default copy and all model-facing prompts stay English. → [Architecture](docs/architecture.md)
- **Plugins & new-chat launchpad** — Data-only plugins bundle reusable skills and slash commands; `extension-tool` plugins can bring local `.ts/.mjs/.js` entry code. Plugins live globally under `<config>/plugins/`, stay disabled by default, never auto-enable on create/import, and enabling code plugins requires an explicit confirmation with a clear warning: they run local code in the Pi runtime and are **not OS-sandboxed**. A launchpad band on empty chats shows real Skills/Plugins/MCP/LSP counts and deep-links to each surface. → [Security](docs/security.md)
- **Context Breakdown** — A Kimi-style breakdown inside the Context modal: stacked usage bar with autocompact buffer/threshold, system/tools/memory/messages/tool outputs/attachments buckets, estimated badges, expandable items, top tools and largest items, reconciled against exact Pi usage when available. Read-only session extraction never exposes raw message content or secrets. → [Architecture](docs/architecture.md)
- **Remote Access (control surface)** — Optional remote control with encrypted vault (`safeStorage`, fail-closed, no plaintext fallback), short-lived hashed pairing codes, device tokens, workspace-restricted sessions/prompts, redacted audit log, and security-first Settings UI (master enable OFF, approvals OFF by default with confirmation, write-only secret fields). Adapters: **Telegram** (official Bot API), **Matrix** (E2EE required for encrypted rooms; `matrix-js-sdk` is an optional lazy import, not bundled), **Mattermost** (REST + WebSocket with bounded polling fallback), and **WeCom / WeChat Official Account official paths only** (self-built app or Official Account webhook; unofficial personal WeChat is rejected with `UNOFFICIAL_WECHAT_UNSUPPORTED`). Remote actions reuse Pi permissions/sandbox and never bypass them; creating remote sessions is not available yet (`HOST_UNSUPPORTED`), and there is no raw shell/RDP. → [Security](docs/security.md)
- **Git diff line stats** — `GitPanel` shows repository totals `+N`/`-N` (hidden when clean or binary-only) and per-file `+N -N` badges from a read-only, bounded diff scan that avoids double-counting staged+unstaged changes and handles untracked text files, binary files (`-`) and renames. → [Architecture](docs/architecture.md)
- **Agentic IDE Mode** — A workspace-guarded editor in a modal overlay or detached window: file tree/filter, tabs/dirty state, line gutter + textarea with Tab indent, `Ctrl/Cmd+S`, atomic save, auto-save, conflict detection, line comments with gutter markers, inline AI Ask/Propose wired to the active session, and proposal cards with unified diff + Accept/Reject. Agent edits arrive only as proposals (`propose_edit`, never writes); stale proposals return a conflict and leave files untouched. Editor/code/diff stay LTR in RTL locales. → [Modes & delegation](docs/modes-and-delegation.md)
- **Modes that stick** — Ask and Plan are strictly read-only for edits: edit, write, bash, background-process and delegation tools are hidden and blocked, while read-only web research stays available and Build restores everything. A compact turn-start `<runtime_state>` snapshot plus the live system block keep the mode authoritative across restarts, compaction and old chat history. → [Modes & delegation](docs/modes-and-delegation.md)
- **Sole or Swarm** — Sole hides and blocks delegation. Build + Swarm turns the lead into an orchestrator: a first-action rule and one-time nudge send substantive work to `subagent`/`swarm` first; worktree agents keep changes for Review / Compare / Apply (conflict check + mandatory safety checkpoint) or Discard. Verified by a live 2-model gate (`npm run eval:modes:real`). → [Architecture](docs/architecture.md)
- **Providers without hand-editing JSON** — 30+ presets, local Ollama/LM Studio/vLLM and custom endpoints; API key or env var; model discovery and **Models** refresh; secrets stay in the main process (`auth.json` `0600`), the renderer only sees masks. **Doctor** runs read-only, redacted health checks with optional live ping. → [Providers & Doctor](docs/providers.md)
- **Rehearse, inspect, rewind** — **Nocturne Stage** gives each rehearsal an isolated git worktree until you Promote it. **Chronicle** renders the session move tree with tool durations, errors, tokens, a timeline scrubber and Branch from here. Shadow checkpoints power Rewind with a mandatory safety snapshot before every restore. → [Design notes](docs/design.md)
- **Browser + Vision QA** — Embedded Chromium with search, tabs, console/network buffers and high-level agent tools over a bearer-protected loopback bridge; `browser_visual_diff` compares screenshot baselines and returns pixel-change stats plus a highlighted diff PNG. → [Security](docs/security.md)
- **Context that stays small** — **Nook Prompt v2** is one canonical English core; dynamic environment, project and memory context travel as change-only user-role snapshots with persisted markers. **Project Map v2** (`/init`) is deterministic, English-only and capped; memory facts live in SQLite/FTS5 with only an `ID — Title` index in the prompt. → [Architecture](docs/architecture.md)
- **Profiles & background work** — Live multi-profile switching with no restart: each profile keeps its own chats, memory, canonical docs (`memory/soul.md`, `memory/01-user.md`, `AGENTS.md`), settings, providers, permissions, themes, checkpoints, plus optional Nook colors (five built-in presets, a custom picker, or your own saved presets in a global library). Clone docs + memory WAL-safe, inherit auth via symlink, export/import persona docs and the optional Nook palette, and delegate a subagent under another profile. `background_process` starts and supervises dev servers, watchers and long builds with guarded `cwd`, ring buffers, soft wait and clean shutdown. → [Architecture](docs/architecture.md)
- **A calm desktop** — Nocturne is the default theme (fully themeable via the theme engine), with a 13-pose Nook companion, Command Deck, Workbench, Flight Recorder, Total Recall, integrated PTY terminal, rich media (images + Mermaid), streaming block reveal and a compact Claude-style composer with prompt history. → [Design](docs/design.md)

## Screenshots

<p align="center">
  <img src="docs/screenshots/chat.png" width="49%" alt="Chat with tool cards, todo strip and Nook companion" />
  <img src="docs/screenshots/command-deck.png" width="49%" alt="Command Deck with actions, chats, files and memory facts" />
  <br /><sub>Chat with the session strip, compact tool rows and Nook companion · Command Deck (<code>Ctrl/Cmd + K</code>)</sub>
</p>

## Quick start

**Download a build** from [GitHub Releases](https://github.com/Siririn77/Pi-Nook/releases) and verify it against `SHA256SUMS.txt`:

| Platform | Artifacts |
| --- | --- |
| Linux | `Pi-Nook-*-x86_64.AppImage`, `Pi-Nook-*-amd64.deb` |
| Windows | `Pi-Nook-*-x64.exe` (NSIS installer), `Pi-Nook-*-x64.zip` (portable) |
| macOS | `Pi-Nook-*-arm64.dmg`/`.zip`, `Pi-Nook-*-x64.dmg`/`.zip` |

Builds are unsigned unless signing secrets are configured; OS warnings are expected. See [Release ops](docs/release-ops.md).

**Or build from source** (Node.js 22.19+ and npm):

```bash
git clone https://github.com/Siririn77/Pi-Nook.git
cd Pi-Nook
npm install
npm run build
npm start
```

The embedded Pi runtime ships inside the app, so a separate `pi` installation is not needed. On Linux, run the AppImage with `--no-sandbox` when unprivileged user namespaces are restricted, or use `--appimage-extract-and-run` when FUSE is unavailable. Pi Nook keeps its own profile under `$XDG_CONFIG_HOME/pi-nook` (`PI_NOOK_AGENT_DIR` overrides the agent dir) and never modifies `~/.pi/agent` outside synced extension mirrors.

## Modes & delegation

| Mode | Edits & shell | Plan tool | Delegation |
| --- | :---: | :---: | --- |
| **Ask** | off | off | unavailable |
| **Plan** | off | on | unavailable |
| **Build** | on | off | Sole or Swarm |

Mode and delegation are independent: switch with the composer dropdowns, `/mode`, `/plan`, `/swarm`, or `F3` / `F6`. In Build + Swarm, delegation is the default for substantive multi-area work; tiny single-step tasks may stay solo. Read-only web research stays available in Ask/Plan; `propose_edit` (IDE), `plugins`, `theme` and other mutating tools are hidden/blocked outside Build.

```mermaid
flowchart LR
  Ask["Ask<br/>read-only"] -->|"switch"| Plan["Plan<br/>read-only + plan"]
  Plan -->|"switch"| Build["Build<br/>full access"]
  Build --> Sole["Sole<br/>work alone"]
  Build --> Swarm["Swarm<br/>delegate first"]
  Swarm --> Worktree["Isolated worktree"] --> Review["Review · Compare"]
  Review -->|"Promote<br/>conflict check + safety snapshot"| Build
```

Real-LLM verification: `npm run eval:modes:real` runs 12 scenarios × 2 models (awareness, blocked writes, switches, compaction, restart persistence, Sole guard, Swarm first-action, tiny negative, fresh-session Ask/Plan/Build × Sole/Swarm matrix, delegation switches, natural-language answers). Latest gate: **76/76 steps**, awareness 56/56, behavior 12/12, zero Sole leaks.

## CLI, local API & MCP bridge

Pi Nook exposes a **local-only control surface** for power users: a loopback HTTP API on `127.0.0.1` (ephemeral port, never exposed to the network or renderer), the `nook` CLI and an optional MCP stdio bridge (`nook-mcp`). It is not a remote shell: there are no raw RPC, shell, exec or filesystem-write endpoints, and every action maps to the same inbox/focus/routines/router services the desktop UI uses (Pi permissions and sandbox rules always apply).

### Connection & security model

- The app starts the API after `app.whenReady()` and stops it on `before-quit`. It binds `127.0.0.1` only and writes `<config>/local-api.json` (`0700` dir / `0600` file, atomic): `{version:1,url,port,token,pid,startedAt}`. `token` is 32 random bytes (base64url) and **rotates on every launch**; the info file is removed on clean quit and replaced on the next start. Corrupt/stale files are ignored/replaced.
- `<config>` is `PI_NOOK_CONFIG_DIR`, else `$XDG_CONFIG_HOME/pi-nook`, else `~/.config/pi-nook`.
- Every `/v1/*` request requires `Authorization: Bearer <token>` (constant-time compare). Missing/wrong tokens get a structured `401`; the token is never echoed, logged or exposed to the renderer.
- No CORS headers; any `Origin` header is rejected and the `Host` header must be `127.0.0.1:<port>` or `localhost:<port>` (DNS-rebinding protection). Only `GET`/`POST` are allowed, paths/methods are allowlisted, JSON bodies are capped at 1 MB with a 10 s timeout, and requests are rate-limited to 120/min (`429` + `Retry-After`). Errors are structured `{ok:false,error:{code,message}}` with no stack traces or secrets. Router preview prompts stay in memory and are never persisted or echoed; routine/session responses are sanitized (no prompt bodies or message previews).

| Method & path | Purpose |
| --- | --- |
| `GET /v1/health` | `ok`, app `version`, uptime |
| `GET /v1/status` | Safe summary: version, sessions/inbox/focus/routines/router counts & status |
| `GET /v1/sessions` | Safe session metadata: `{id,title,workspace,busy,updatedAt}` (no message bodies) |
| `GET /v1/inbox?kind=&archived=&done=&limit=&query=` | List inbox items + counts |
| `POST /v1/inbox` · `/v1/inbox/done` · `/archive` · `/delete` | Add item (`source: "cli"|"api"`), mark done, archive, delete |
| `GET /v1/focus` · `POST /v1/focus/start|pause|resume|finish|stop` | Focus status/stats/history and session control |
| `GET /v1/routines` · `POST /v1/routines/run` | Sanitized routines list and manual run by `{id}` |
| `POST /v1/router/preview` | In-memory router decision for `{prompt,currentProvider?,currentModelId?,thinking?,sessionId?,contextTokens?,hasImages?}` |
| `GET /v1/router/usage?sessionId=` | Local usage/cost rollups + guard status |

### `nook` CLI

Both binaries are declared in `package.json` (`"bin": {"nook":"bin/nook.mjs","nook-mcp":"bin/nook-mcp.mjs"}`) and require no extra dependencies. Run them directly with `node bin/nook.mjs …` or link them with `npm link`.

```bash
nook --help
nook status
nook --json sessions
nook inbox list --kind task --archived all --limit 20
nook inbox add "Follow up with design" --kind task --title "Design" --tags work,design
nook inbox done <id>
nook inbox archive <id>
nook inbox delete <id>
nook focus start 25 --label "Deep work"
nook focus pause   # also: resume | finish | stop | status
nook routines list
nook routines run <id>
nook router preview "Refactor this module" --provider anthropic --model claude-sonnet --thinking high
nook usage --session <id>
nook mcp           # delegate to the MCP stdio bridge
```

- Connection resolution: `PI_NOOK_API_URL` + `PI_NOOK_API_TOKEN` (both set together; loopback `http://127.0.0.1:<port>` or `localhost:<port>`) override the connection file; otherwise the CLI reads `<config>/local-api.json` from `PI_NOOK_CONFIG_DIR` / `$XDG_CONFIG_HOME/pi-nook` / `~/.config/pi-nook`.
- 10 s HTTP timeout; exit codes `0` success, `1` request/connection error, `2` usage error. Missing/corrupt connection info prints `Pi Nook is not running / local API unavailable` (exit 1). `--json` prints the raw API payload (structured errors go to stderr). The token is never printed in help, output, errors or logs.

### Optional MCP stdio bridge

The MCP bridge is **opt-in** and not auto-enabled by the desktop app. Run `nook-mcp` (or `nook mcp`): newline-delimited JSON-RPC 2.0 over stdio, stdout carries protocol responses only (diagnostics go to stderr), graceful EOF exit. Example MCP client config (no token is stored in the client config — the bridge reads the `0600` connection file at call time, so it survives Pi Nook restarts/token rotation):

```json
{
  "mcpServers": {
    "pi-nook": {
      "command": "node",
      "args": ["/absolute/path/to/pi-nook/bin/nook-mcp.mjs"],
      "env": { "PI_NOOK_CONFIG_DIR": "/home/you/.config/pi-nook" }
    }
  }
}
```

Supported MCP methods: `initialize`, `notifications/initialized`, `ping`, `tools/list`, `tools/call`; malformed JSON → `-32700`, unknown method → `-32601`, invalid params/arguments → `-32602`, unknown tool → `isError` result. Tools use strict JSON Schemas (`additionalProperties: false`) and wrap only the safe control surface: `nook_status`, `nook_list_sessions`, `nook_inbox_list`, `nook_inbox_add`, `nook_focus_status`, `nook_focus_start`, `nook_focus_stop`, `nook_routines_list`, `nook_routine_run`, `nook_router_preview`, `nook_usage_summary`. No shell/exec/raw tools exist.

## Voice & Speech — fully local dictation

Dictation is **local-only by design**: audio is processed on this PC and never leaves it. There is no cloud, OpenAI-compatible or remote speech-to-text provider, no API-key or endpoint field, no telemetry, and audio/transcripts are never logged or stored.

- **Recognition chain:** Telegram TinyASR (primary, on-device) → local whisper.cpp (optional fallback). If neither local binary/model is ready, transcription fails with a structured local setup error — it never falls back to the network.
- **No bundled binaries or models, no new npm dependencies:** Pi Nook does not ship `tinyasr`, `whisper.cpp`, or any model weights. Install them yourself:
  1. **TinyASR:** build or install the local `tinyasr` binary from <https://github.com/dkaraush/tinyasr> (Apache-2.0), then set its path in **Settings → Voice & Speech** (or put it on `PATH`, or set `PI_NOOK_TINYASR_BIN`).
  2. **TinyASR model packs:** download an official INT4 Zipformer `.tzf.gz` pack (e.g. `en-int4.tzf.gz`) from <https://huggingface.co/TelegramMessenger/TinyASR> into `<config>/stt/models/` — or paste the pack name in Settings and click **Download model** (the only network call in the voice stack; explicit user action only, HTTPS allowlisted Hugging Face hosts, ≤64 MiB, gzip-checked, atomic `0600`).
  3. **Optional whisper.cpp fallback:** install a local `whisper-cli`/`whisper` binary (or set `PI_NOOK_WHISPER_BIN`) and point at a local ggml `.bin` model path.
- **Composer dictation:** click the mic button (explicit gesture) to capture 16 kHz mono PCM16 WAV in memory via Web Audio, up to 60 s. A compact HUD shows recording time with Stop & transcribe / Cancel (Esc also cancels); tracks and the `AudioContext` are released on stop, cancel, unmount or error. Transcripts are inserted at the composer cursor for review — **auto-send is off by default** and only sends when you explicitly enable it.
- **Local storage & cleanup:** settings live in `<config>/stt/config.json` (`0600`, dir `0700`, atomic; corrupt fallback; validation rejects remote/secret fields). Temporary WAVs are written under `<config>/stt/tmp/` (`0700`/`0600`) for the local subprocess call and deleted in `finally` after every transcription.
- **Attribution:** [Telegram TinyASR](https://github.com/dkaraush/tinyasr) is Apache-2.0 (model packs: [TelegramMessenger/TinyASR](https://huggingface.co/TelegramMessenger/TinyASR)); [whisper.cpp](https://github.com/ggml-org/whisper.cpp) is MIT. Neither is bundled; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Architecture

```mermaid
flowchart LR
  UI["Renderer<br/>React + Vite"] <--> IPC["Preload + typed IPC"]
  IPC <--> MAIN["Main process<br/>Electron"]
  MAIN --> RPC["Embedded Pi RPC<br/>vendor/pi"]
  RPC --> EXT["Bundled extensions<br/>agent/extensions"]
  MAIN --> SVC["Services<br/>providers · doctor · stage · chronicle · profiles<br/>themes · plugins · remote · ide · vision · search<br/>inbox · focus · routines · router · vault/backup<br/>captures · help · local-api · stt"]
  SVC --> STORE["Agent dir · checkpoints · profiles<br/>themes · plugins · remote · ide · locales<br/>inbox · focus · routines · router · vault<br/>captures · stt · local-api"]
```

| Data | Location |
| --- | --- |
| Agent config, sessions, memory | `$XDG_CONFIG_HOME/pi-nook/agent` (or `PI_NOOK_AGENT_DIR`) |
| Agent Profiles | Sibling `profiles/<id>/` dirs (default = base agent dir); canonical docs `memory/soul.md`, `memory/01-user.md`, `AGENTS.md`; active id in `profiles.json` (`0600`); optional `nook` palette in `profile.json` |
| Themes & custom Nook presets | `<config>/themes.json` (`0600`, max 48), `<config>/nook-presets.json` (`0600`); active theme id per profile in `prefs.json` |
| Localization | Built-ins in `src/locales/`; custom data-only packs in `<config>/locales/<id>.json` (`0700` dir / `0600` files) |
| Plugins | `<config>/plugins/<id>/plugin.json` + files (`0700`/`0600`); enabled ids in `<config>/plugins.json` (`0600`); runtime prompt templates in `<config>/plugin-runtime/` |
| Remote Access | `<config>/remote/` (`config.json`, encrypted `secrets.json`, `audit.jsonl` + `.1`; `0700` dir / `0600` files) |
| IDE comments | `<config>/ide/comments.json` (`0600`, dir `0700`) |
| Inbox | `<config>/inbox.json` (`0600`, dir `0700`, atomic, ≤500 items) |
| Focus sessions | `<config>/focus-sessions.json` (`0600`, dir `0700`, atomic, ≤200 history entries) |
| Routines | `<config>/routines.json` + redacted `routines-history.jsonl` (`0600`, dir `0700`, `.1` rotation) |
| Model Router | `<config>/router.json` + `<config>/usage-ledger.json` (`0600`, dir `0700`, atomic, no prompts) |
| Secrets vault & backups | `<config>/vault/{metadata,secrets}.json` (`0600`, dir `0700`, ciphertext-only via OS `safeStorage`); user-chosen `.nookbackup` files (scrypt + AES-256-GCM, `0600`) |
| Visual captures | `<config>/captures/cap-*.png` (`0600`, dir `0700`, atomic, ≤100 files / 50 MB oldest-first prune, no metadata sidecars) |
| Help/onboarding state | `prefs.json` `help` (`onboardingCompletedVersion`, `onboardingCompletedAt`, `whatsNewSeenVersion`; `0600`) |
| Local API connection | `<config>/local-api.json` (`0600`, dir `0700`, atomic; bearer token rotated per launch; removed on quit; never exposed to renderer/logs) |
| Local speech-to-text | `<config>/stt/config.json` (`0600`, dir `0700`, atomic), `<config>/stt/models/` (user-downloaded `.tzf.gz` packs), `<config>/stt/tmp/` (temp WAVs `0600` deleted after each run); audio never leaves the machine |
| File checkpoints | Shadow git refs `refs/pi-nook/checkpoints/...` + sidecar under `checkpoints/` |
| Stage worktrees | `<userData>/stage/<repoKey>/<takeId>` (promote or discard) |
| Verbose logs (opt-in) | `<agentDir>/logs/verbose-YYYYMMDD.jsonl` (`0600`, redacted) |

Full layer boundaries and storage notes: [docs/architecture.md](docs/architecture.md).

## Testing & release status

| Command | What it checks |
| --- | --- |
| `npm run eval:unit` · `eval:runtime` | 76 deterministic unit cases + Swarm subagent runtime execution |
| `npm run eval:ui` | 45 Electron/CDP UI cases on a local mock provider (headless offscreen by default) |
| `npm run smoke:rpc` | Embedded RPC runtime smoke (self-contained clean mode) |
| `npm run perf:smoke` | Idle animation, streaming, typing, scroll and autoscroll regression gate |
| `npm run eval:modes:real` | Opt-in live 2-model Ask/Plan/Build + Sole/Swarm awareness gate |
| `npm run packaged:e2e` | Verifies real release artifacts, writes `SHA256SUMS.txt`, launches the Linux AppImage headless |

**Current status (v0.5.0):** eval manifest has **122 cases** — **76 unit, 1 runtime, 45 UI** (every `evals/cases/*.mjs` registered, no duplicates or missing files). Typecheck, build, `git diff --check`, full unit suite (**76/76**), runtime (**1/1**) and `PI_NOOK_SMOKE_CLEAN=1 npm run smoke:rpc` are verified for this release; the live mode-awareness gate passes 76/76 (`nook --version` → `0.5.0`). Full UI run on `PI_NOOK_EVAL_CDP_PORT=9686`: **44/45 passed** — the only failure is `browser` on the known offscreen Chromium screenshot/compositing limitation (`screenshot returns PNG base64` / undefined payload); `rich-media` and all v0.5.0 UI cases passed. Known headless limits: `browser` may fail on offscreen Chromium screenshot/compositing, and real desktop capture/TinyASR/whisper.cpp/mic flows are validated on a visible desktop with local binaries/models (see [docs/testing.md](docs/testing.md)). 12 built-in locales are at exact 1923-key parity. Reports land in `evals/reports/` (git-ignored).

## Docs

| | |
| --- | --- |
| [Architecture](docs/architecture.md) | Layers, IPC, context model, profiles, v0.4.0 + v0.5.0 services, storage |
| [Modes & delegation](docs/modes-and-delegation.md) | Ask/Plan/Build, Sole/Swarm, worktree review, IDE/plugin/theme tool boundaries |
| [Providers & Doctor](docs/providers.md) | Provider Hub, credentials, model refresh, diagnostics |
| [Testing](docs/testing.md) · [Development](docs/development.md) | Evals, headless mode, live gates, local dev loop |
| [Security](docs/security.md) · [Release ops](docs/release-ops.md) | Secrets, guards, plugins/Remote/IDE/theme security, local-only STT, vault/backup and CLI/API/MCP security, packaging matrix, signing, checksums |
| [Troubleshooting](docs/troubleshooting.md) · [FAQ](docs/faq.md) · [Design](docs/design.md) | Fixes, platform notes, theme and companion rules |
| [Changelog](CHANGELOG.md) · [Roadmap](ROADMAP.md) · [Contributing](CONTRIBUTING.md) · [Security policy](SECURITY.md) · [Support](SUPPORT.md) · [Third-party notices](THIRD_PARTY_NOTICES.md) | History, backlog, reporting, support and licenses |

<details>
<summary><strong>Keyboard shortcuts</strong></summary>

| Shortcut | Action |
| --- | --- |
| `Ctrl/Cmd + N` | New chat |
| `Ctrl/Cmd + B` | Toggle sidebar |
| `Ctrl/Cmd + K` | Spotlight (universal palette; `F1` opens Command Deck) |
| `Ctrl/Cmd + Shift + Space` | Quick Capture HUD |
| `Ctrl/Cmd + Shift + 4` | Visual Context Capture |
| `Ctrl/Cmd + Shift + M` | Reading Mode / Reader |
| `Ctrl/Cmd + Shift + H` | Help Center |
| `Ctrl/Cmd + Shift + F` | Total Recall search |
| `Ctrl/Cmd + Shift + B` | Toggle embedded browser |
| `F1` | Command Deck |
| `Ctrl/Cmd + \`` | Toggle terminal dock |
| `F2` / `F3` / `F4` | Todo modal / toggle Plan–Build / View plan |
| `F6` | Swarm Mission Control |
| `Ctrl/Cmd + 1…7` | Plan / Todo / Memory / Context / Git / Rewind / Flight Recorder |
| `@` | Mention a workspace file or choose an image |
| `↑` / `↓` | Recall previous prompts in the current branch (draft preserved) |
| `Esc` | Close popover/modal, or stop the active run outside inputs |

</details>

## Built on Pi

Pi Nook is an independent desktop harness built on **[Pi](https://pi.dev)** — a minimal, extensible coding-agent harness by Mario Zechner and contributors. The embedded runtime (`@earendil-works/pi-coding-agent` 1.12.0, MIT) is spawned as an official JSONL RPC process; the desktop shell, bundled extensions, Nocturne UI and Nook-specific features live in this repository. License texts: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## License

MIT — see [LICENSE](LICENSE).
