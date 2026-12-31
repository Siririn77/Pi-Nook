<p align="center">
  <img src="docs/logo.svg" width="104" alt="Pi Nook logo" />
</p>

<h1 align="center">Pi Nook</h1>

<p align="center">
  <strong>A calmer way to build.</strong><br />
  A quiet, Nocturne-themed desktop harness for the Pi coding agent — plan, code, delegate and verify in one calm instrument. No external <code>pi</code> binary required.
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
| **Pi Nook is** | A local-first desktop harness built on the upstream Pi runtime: strict Ask/Plan/Build modes, Sole/Swarm delegation with real-LLM evals, a secret-safe Provider Hub, Doctor, shadow checkpoints, Stage worktrees, Chronicle, browser + Vision QA, background processes and Agent Profiles — packaged for Linux, Windows and macOS. |
| **Pi Nook is not** | A hosted service, cloud IDE, or a sandbox that makes autonomous shell access risk-free. It is not a fork of Pi (`vendor/pi` stays upstream), it does not hide unsigned-build warnings, and roadmap items are marked as backlog — not claimed complete. |

## Highlights

- **Modes that stick** — Ask and Plan are strictly read-only for edits: edit, write, bash, background-process and delegation tools are hidden and blocked, while read-only web research stays available and Build restores everything. A request-time reminder near the newest user message plus `<runtime_state>` keep the live mode authoritative across restarts, compaction and old chat history. → [Modes & delegation](docs/modes-and-delegation.md)
- **Sole or Swarm** — Sole hides and blocks delegation. Build + Swarm turns the lead into an orchestrator: a first-action rule and one-time nudge send substantive work to `subagent`/`swarm` first; worktree agents keep changes for Review / Compare / Apply (conflict check + mandatory safety checkpoint) or Discard. Verified by a live 2-model gate (`npm run eval:modes:real`). → [Architecture](docs/architecture.md)
- **Providers without hand-editing JSON** — 30+ presets, local Ollama/LM Studio/vLLM and custom endpoints; API key or env var; model discovery and **Models** refresh; secrets stay in the main process (`auth.json` `0600`), the renderer only sees masks. **Doctor** runs read-only, redacted health checks with optional live ping. → [Providers & Doctor](docs/providers.md)
- **Rehearse, inspect, rewind** — **Nocturne Stage** gives each rehearsal an isolated git worktree until you Promote it. **Chronicle** renders the session move tree with tool durations, errors, tokens, a timeline scrubber and Branch from here. Shadow checkpoints power Rewind with a mandatory safety snapshot before every restore. → [Design notes](docs/design.md)
- **Browser + Vision QA** — Embedded Chromium with search, tabs, console/network buffers and high-level agent tools over a bearer-protected loopback bridge; `browser_visual_diff` compares screenshot baselines and returns pixel-change stats plus a highlighted diff PNG. → [Security](docs/security.md)
- **Context that stays small** — **Nook Prompt v2** is one canonical English core; dynamic environment, project and memory context travel as change-only user-role snapshots with persisted markers. **Project Map v2** (`/init`) is deterministic, English-only and capped; memory facts live in SQLite/FTS5 with only an `ID — Title` index in the prompt. → [Architecture](docs/architecture.md)
- **Profiles & background work** — Live multi-profile switching with no restart: each profile keeps its own chats, memory, canonical docs (`memory/soul.md`, `memory/01-user.md`, `AGENTS.md`), settings, providers, permissions and checkpoints, plus optional Nook colors (five built-in presets, a custom picker, or your own saved presets in a global library; palette saved per profile); clone docs + memory WAL-safe, inherit auth via symlink, export/import persona docs and the optional Nook palette, and delegate a subagent under another profile. `background_process` starts and supervises dev servers, watchers and long builds with guarded `cwd`, ring buffers, soft wait and clean shutdown. → [Architecture](docs/architecture.md)
- **A calm desktop** — One dark Nocturne theme with per-profile Nook companion colors, 13-pose Nook companion, Command Deck, Workbench, Flight Recorder, Total Recall, integrated PTY terminal, rich media (images + Mermaid), streaming block reveal and a compact Claude-style composer with prompt history. → [Design](docs/design.md)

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

Mode and delegation are independent: switch with the composer dropdowns, `/mode`, `/plan`, `/swarm`, or `F3` / `F6`. In Build + Swarm, delegation is the default for substantive multi-area work; tiny single-step tasks may stay solo.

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

## Architecture

```mermaid
flowchart LR
  UI["Renderer<br/>React + Vite"] <--> IPC["Preload + typed IPC"]
  IPC <--> MAIN["Main process<br/>Electron"]
  MAIN --> RPC["Embedded Pi RPC<br/>vendor/pi"]
  RPC --> EXT["Bundled extensions<br/>agent/extensions"]
  MAIN --> SVC["Services<br/>providers · doctor · stage<br/>chronicle · profiles · vision"]
  SVC --> STORE["Agent dir · checkpoints<br/>profiles · stage worktrees"]
```

| Data | Location |
| --- | --- |
| Agent config, sessions, memory | `$XDG_CONFIG_HOME/pi-nook/agent` (or `PI_NOOK_AGENT_DIR`) |
| Agent Profiles | Sibling `profiles/<id>/` dirs (default = base agent dir); canonical docs `memory/soul.md`, `memory/01-user.md`, `AGENTS.md`; active id in `profiles.json` (`0600`); optional `nook` palette in `profile.json` |
| File checkpoints | Shadow git refs `refs/pi-nook/checkpoints/...` + sidecar under `checkpoints/` |
| Stage worktrees | `<userData>/stage/<repoKey>/<takeId>` (promote or discard) |
| Verbose logs (opt-in) | `<agentDir>/logs/verbose-YYYYMMDD.jsonl` (`0600`, redacted) |

Full layer boundaries and storage notes: [docs/architecture.md](docs/architecture.md).

## Testing & release status

| Command | What it checks |
| --- | --- |
| `npm run eval:unit` · `eval:runtime` | 39 deterministic unit cases + Swarm subagent runtime execution |
| `npm run eval:ui` | 25 Electron/CDP UI cases on a local mock provider (headless offscreen by default) |
| `npm run smoke:rpc` | Embedded RPC runtime smoke (self-contained clean mode) |
| `npm run perf:smoke` | Idle animation, streaming, typing, scroll and autoscroll regression gate |
| `npm run eval:modes:real` | Opt-in live 2-model Ask/Plan/Build + Sole/Swarm awareness gate |
| `npm run packaged:e2e` | Verifies real release artifacts, writes `SHA256SUMS.txt`, launches the Linux AppImage headless |

**Current status:** unit 40/40, runtime 1/1 and all three platform builds are green in CI; the live mode-awareness gate passes 76/76; the Linux AppImage launch is verified by packaged E2E. `browser` and `rich-media` UI evals depend on Chromium compositing/lazy media in headless mode and should be verified on a visible display — see [evals/README.md](evals/README.md) and [docs/testing.md](docs/testing.md). Reports land in `evals/reports/` (git-ignored).

## Docs

| | |
| --- | --- |
| [Architecture](docs/architecture.md) | Layers, IPC, context model, profiles, storage |
| [Modes & delegation](docs/modes-and-delegation.md) | Ask/Plan/Build, Sole/Swarm, worktree review, live evals |
| [Providers & Doctor](docs/providers.md) | Provider Hub, credentials, model refresh, diagnostics |
| [Testing](docs/testing.md) · [Development](docs/development.md) | Evals, headless mode, live gates, local dev loop |
| [Security](docs/security.md) · [Release ops](docs/release-ops.md) | Secrets, guards, packaging matrix, signing, checksums |
| [Troubleshooting](docs/troubleshooting.md) · [FAQ](docs/faq.md) · [Design](docs/design.md) | Fixes, platform notes, theme and companion rules |
| [Changelog](CHANGELOG.md) · [Roadmap](ROADMAP.md) · [Contributing](CONTRIBUTING.md) · [Security policy](SECURITY.md) · [Support](SUPPORT.md) · [Third-party notices](THIRD_PARTY_NOTICES.md) | History, backlog, reporting, support and licenses |

<details>
<summary><strong>Keyboard shortcuts</strong></summary>

| Shortcut | Action |
| --- | --- |
| `Ctrl/Cmd + N` | New chat |
| `Ctrl/Cmd + B` | Toggle sidebar |
| `Ctrl/Cmd + K` / `F1` | Command Deck |
| `Ctrl/Cmd + Shift + F` | Total Recall search |
| `Ctrl/Cmd + Shift + B` | Toggle embedded browser |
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
