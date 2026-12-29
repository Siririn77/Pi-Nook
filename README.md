<p align="center">
  <img src="docs/logo.svg" width="116" alt="Pi Nook logo" />
</p>

<h1 align="center">Pi Nook</h1>

<p align="center">
  <strong>A quiet, Nocturne-themed desktop client for pi.</strong><br />
  Plan, code, and verify with your coding agent in one calm instrument.
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-8FB4FF?style=flat-square" alt="MIT License" /></a>
  <img src="https://img.shields.io/badge/Electron-45-8FB4FF?style=flat-square" alt="Electron 45" />
  <img src="https://img.shields.io/badge/React-19-C4A7FF?style=flat-square" alt="React 19" />
  <img src="https://img.shields.io/badge/TypeScript-strict-6FD3D0?style=flat-square" alt="TypeScript" />
  <img src="https://img.shields.io/badge/platform-Linux-FF96A9?style=flat-square" alt="Linux" />
  <img src="https://img.shields.io/badge/status-0.1.0-8FB4FF?style=flat-square" alt="Status 0.1.0" />
</p>

<p align="center">
  <a href="#highlights">Highlights</a> ·
  <a href="#screenshots">Screenshots</a> ·
  <a href="#install">Install</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#keyboard-shortcuts">Shortcuts</a>
</p>

---

## Highlights

- **Native desktop shell** — frameless Wayland-friendly window with a custom titlebar, soft glass surfaces and the Nocturne palette: deep stage `#08152E`, cobalt `#8FB4FF`, lavender `#C4A7FF`, teal `#6FD3D0`, rose only for errors.
- **Same agent, same sessions** — Pi Nook talks to the official `pi --mode rpc` runtime and shares `~/.pi/agent/sessions`, `settings.json`, `models.json`, extensions and memory with the TUI. Nothing is imported or duplicated.
- **Conversation-first** — markdown/GFM, syntax highlighting, collapsible thinking, streaming responses, queued steering/follow-ups, copy actions and a calm empty state.
- **Tools that read well** — streaming bash terminals, edit diffs, write previews, read/grep/find/ls output, image attachments and lightboxes, todo checklists and plan cards.
- **Plan · Todo · Memory · Context** — a right rail that follows the agent live: saved plans, task progress with completion reports, a validated memory editor (`soul.md` protected), token/cost usage and changed files.
- **Keyboard + mouse** — command palette, slash commands, model and reasoning pickers, plan-mode toggle, extension dialogs, native notifications.
- **Built to be shared** — Electron + Vite + React + TypeScript, context-isolated preload, strict JSONL RPC framing, whitelisted IPC commands, AppImage packaging.

## Screenshots

<p align="center">
  <img src="docs/screenshots/hero.png" width="900" alt="Pi Nook — empty state" />
</p>

| Chat & tools | Plan & todo |
| --- | --- |
| ![Chat with tool cards and todo rail](docs/screenshots/chat.png) | ![Saved plan panel](docs/screenshots/plan.png) |

## Install

Requirements: Linux, Node.js 22.19+, npm, and a working [pi](https://pi.dev) installation (`~/.pi/agent/bin/pi`, `~/.local/bin/pi`, or `PI_DESKTOP_PI_BINARY`).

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
# release/Pi-Nook-0.1.0-x86_64.AppImage
```

Run it with `--no-sandbox` on systems where the Electron SUID sandbox helper is not configured. AppImages need `libfuse2`; if it is missing, use `APPIMAGE_EXTRACT_AND_RUN=1`.

> **Note:** `npm start` and the launcher pass `--no-sandbox` for setups like Ubuntu with restricted unprivileged user namespaces. The renderer still runs with `contextIsolation`, no Node integration and a strict CSP.

## Development

```bash
npm run dev        # Vite dev server + Electron
npm run build      # renderer + Electron bundles
npm run typecheck  # TypeScript check
npm run smoke:rpc  # real pi RPC handshake + plan-mode smoke test
```

The app resolves the pi binary in this order:

1. `~/.pi/agent/bin/pi`
2. `~/.local/bin/pi`
3. `PI_DESKTOP_PI_BINARY`

Agent config defaults to `~/.pi/agent` and can be overridden with `PI_CODING_AGENT_DIR`.

## Architecture

```
electron/
  main.ts        BrowserWindow, IPC, security policy, desktop entry binding
  preload.ts     contextBridge API (typed, no Node in renderer)
  pi-rpc.ts      JSONL RPC supervisor (strict LF framing, timeouts, shutdown)
  sessions.ts    JSONL session index, titles, watcher, trash delete
  memory.ts      validated memory read/write (soul.md protected)
  prefs.ts       ~/.config/pi-nook/prefs.json
  pi-binary.ts   binary/agent/session path resolution
src/
  state/store.ts session state, RPC reducer, actions
  components/    TitleBar, Sidebar, TopBar, Chat, Composer, RightRail, modals
  styles/        Nocturne tokens + layout polish
```

pi extensions (`plan`, `todo`, `memory`, `ask_user_question`) are loaded by the pi RPC child process. TUI-only widgets are ignored in RPC mode; dialogs use the extension UI sub-protocol (`select`, `confirm`, `input`, `editor`).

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

MIT — see [LICENSE](LICENSE).
