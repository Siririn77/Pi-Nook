<p align="center">
  <img src="docs/logo.svg" width="116" alt="Pi Nook logo" />
</p>

<h1 align="center">Pi Nook</h1>

<p align="center">
  <strong>A quiet, Nocturne-themed standalone desktop harness built on Pi.</strong><br />
  Plan, code, and verify with an embedded coding agent in one calm instrument — no external <code>pi</code> binary required.
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-8FB4FF?style=flat-square" alt="MIT License" /></a>
  <a href="https://pi.dev"><img src="https://img.shields.io/badge/built%20on-Pi-C4A7FF?style=flat-square" alt="Built on Pi" /></a>
  <img src="https://img.shields.io/badge/version-0.2.0-6FD3D0?style=flat-square" alt="Version 0.2.0" />
  <img src="https://img.shields.io/badge/Electron-45-8FB4FF?style=flat-square" alt="Electron 45" />
  <img src="https://img.shields.io/badge/React-19-C4A7FF?style=flat-square" alt="React 19" />
  <img src="https://img.shields.io/badge/platform-Linux-FF96A9?style=flat-square" alt="Linux" />
</p>

<p align="center">
  <a href="#highlights">Highlights</a> ·
  <a href="#screenshots">Screenshots</a> ·
  <a href="#built-on-pi">Built on Pi</a> ·
  <a href="#install">Install</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#keyboard-shortcuts">Shortcuts</a>
</p>

---

## Highlights

- **Standalone harness** — Pi Agent (`@earendil-works/pi-coding-agent` 1.12.0) is embedded inside the app. Pi Nook starts the official RPC entry through Electron's Node runtime; no `pi` CLI or global Node installation is needed at runtime.
- **Native desktop shell** — frameless Wayland-friendly window with a custom titlebar, soft glass surfaces and the Nocturne palette: deep stage `#08152E`, cobalt `#8FB4FF`, lavender `#C4A7FF`, teal `#6FD3D0`, rose only for errors.
- **Pi-compatible data** — uses the standard `~/.pi/agent` directory (`PI_CODING_AGENT_DIR` override): sessions, memory, settings, credentials, models and extensions keep working and can be shared with the Pi CLI.
- **Bundled harness features** — `plan`, `todo` and `memory` extensions plus the `pi-ollama-cloud` provider ship with the app and are enabled automatically when your agent directory doesn't already provide them.
- **Conversation-first** — markdown/GFM, syntax highlighting, collapsible thinking, streaming responses, queued steering/follow-ups, copy actions and a calm empty state.
- **Tools that read well** — streaming bash terminals, edit diffs, write previews, read/grep/find/ls output, image attachments and lightboxes, todo checklists and plan cards.
- **Plan · Todo · Memory · Context** — a right rail that follows the agent live: saved plans, task progress with completion reports, a validated memory editor (`soul.md` protected), token/cost usage and changed files.
- **Keyboard + mouse** — command palette, slash commands, model and reasoning pickers, plan-mode toggle, extension dialogs, native notifications.

## Screenshots

<p align="center">
  <img src="docs/screenshots/hero.png" width="900" alt="Pi Nook — empty state" />
</p>

| Chat & tools | Plan & todo |
| --- | --- |
| ![Chat with tool cards and todo rail](docs/screenshots/chat.png) | ![Saved plan panel](docs/screenshots/plan.png) |

## Built on Pi

Pi Nook is an independent desktop harness built on **[Pi](https://pi.dev)** — a minimal, extensible coding-agent harness created by Mario Zechner and contributors.

- Embedded runtime: `@earendil-works/pi-coding-agent` **1.12.0** (MIT)
- Source: <https://github.com/earendil-works/pi>
- Bundled provider package: `pi-ollama-cloud` 0.13.1 (MIT, <https://github.com/fgrehm/pi-ollama-cloud>)
- Full license texts: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)

Pi Nook talks to the embedded Pi Agent over the official JSONL RPC protocol. The desktop shell, bundled extensions, Nocturne interface and Pi Nook-specific additions are maintained separately in this repository.

## Install

Requirements: Linux, Node.js 22.19+ and npm **only for building from source**. Pi Nook embeds the agent runtime, so a separate `pi` installation is not required.

```bash
git clone git@github.com:Siririn77/Pi-Nook.git
cd Pi-Nook
npm install
npm run build
npm start
```

Install the launcher, icon and desktop entry:

```bash
./scripts/install-linux.sh
pi-nook
```

`scripts/install-linux.sh` writes `~/.local/bin/pi-nook`, `~/.local/share/applications/pi-nook.desktop` and the `pi-nook` icons into your hicolor theme.

### AppImage

```bash
npm run dist
# release/Pi-Nook-0.2.0-x86_64.AppImage
```

Run it with `--no-sandbox` on systems where the Electron SUID sandbox helper is not configured. AppImages need `libfuse2`; if FUSE is unavailable, extract and run it:

```bash
./Pi-Nook-0.2.0-x86_64.AppImage --appimage-extract
./squashfs-root/AppRun --no-sandbox
```

> **Note:** `npm start` and the launcher pass `--no-sandbox` for setups like Ubuntu with restricted unprivileged user namespaces. The renderer still runs with `contextIsolation`, no Node integration and a strict CSP.

### Credentials and agent directory

Pi Nook uses the standard Pi-compatible agent directory:

1. `PI_CODING_AGENT_DIR` environment variable
2. `~/.pi/agent` by default

Credentials in `auth.json` / environment variables, `settings.json`, `models.json` and sessions from an existing Pi setup are reused as-is. On a fresh setup, authenticate providers through Pi credentials or environment API keys (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, etc.).

## Development

```bash
npm run vendor:pi  # stage embedded Pi runtime into vendor/pi
npm run dev        # Vite dev server + Electron (runs vendor:pi first)
npm run build      # renderer + Electron bundles (runs vendor:pi first)
npm run typecheck  # TypeScript check
npm run smoke:rpc  # embedded runtime smoke test (Electron-as-Node)
```

Useful environment switches:

- `PI_CODING_AGENT_DIR` — alternative agent directory
- `PI_NOOK_EXTERNAL_PI=1` — opt out of the embedded runtime and use an external `pi` binary (debug/fallback only)
- `PI_NOOK_SMOKE_CLEAN=1` — smoke-test bundled extensions/provider without an installed agent config

## Architecture

```
electron/
  main.ts          BrowserWindow, IPC, security policy, desktop entry binding
  pi-runtime.ts    embedded vs external Pi runtime resolution + bundled extensions
  pi-rpc.ts        JSONL RPC supervisor (strict LF framing, timeouts, shutdown)
  sessions.ts      JSONL session index, titles, watcher, trash delete
  memory.ts        validated memory read/write (soul.md protected)
  prefs.ts         ~/.config/pi-nook/prefs.json
  pi-binary.ts     agent/session path resolution (external fallback)
scripts/
  vendor-pi.mjs    stages Pi Agent + export assets + bundled provider into vendor/
  rpc-smoke.mjs    embedded RPC smoke test (Electron-as-Node)
agent/extensions/  bundled plan, todo, memory + UI modules
src/
  state/store.ts   session state, RPC reducer, actions
  components/      TitleBar, Sidebar, TopBar, Chat, Composer, RightRail, modals
  styles/          Nocturne tokens + layout polish
```

In packaged builds, the embedded runtime lives under `resources/pi` and is started with:

```
ELECTRON_RUN_AS_NODE=1 <electron> resources/pi/dist/bundle/rpc-entry.js --session <path> [--extension ...]
```

pi extensions (`plan`, `todo`, `memory`, `ask_user_question`) are loaded by the embedded Pi process. TUI-only widgets are ignored in RPC mode; dialogs use the extension UI sub-protocol (`select`, `confirm`, `input`, `editor`).

## Keyboard shortcuts

| Shortcut | Action |
| --- | --- |
| `Ctrl/Cmd + N` | New chat |
| `Ctrl/Cmd + B` | Toggle sidebar |
| `Ctrl/Cmd + K` | Command palette |
| `Ctrl/Cmd + Shift + P` | Toggle right panel |
| `Ctrl/Cmd + ,` | Settings |
| `Ctrl/Cmd + 1…4` | Plan / Todo / Memory / Context |
| `Enter` | Send message |
| `Shift + Enter` | New line in composer |
| `Esc` | Stop run / close dialog |

## License

Pi Nook is MIT-licensed — see [LICENSE](LICENSE). Embedded Pi Agent and `pi-ollama-cloud` are MIT-licensed; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
