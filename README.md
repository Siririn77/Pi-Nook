# Pi Nook

A quiet, Nocturne-themed desktop client for [pi](https://pi.dev) — a coding agent harness.

Repository: `git@github.com:Siririn77/Pi-Nook.git`

Pi Nook wraps the official `pi --mode rpc` runtime in a mouse-first Electron app while sharing the same sessions, settings, models, extensions, and memory as the terminal UI.

## Status

Early development (`0.1.0`). The core desktop client is working:

- Frameless Wayland-friendly window with custom titlebar, Nocturne theme, and Tabler icons
- Sidebar with workspaces, searchable chats grouped by date, rename, clone, fork, export, delete
- Live chat with markdown/GFM, syntax highlighting, collapsible thinking, streaming responses
- Rich tool cards: bash terminal streaming, edit diffs, write previews, read/grep/find/ls output, images, todo checklists, plan cards
- Composer with image attachments, slash commands, stop/steer/follow-up queue, model and reasoning pickers, plan mode toggle
- Right rail: Plan, Todo, Memory editor (`soul.md` protected), Context usage and changed files
- Command palette (`Ctrl/Cmd+K`), settings, shortcuts, About, extension dialogs and toasts
- Session continuity with the TUI (same `~/.pi/agent/sessions` JSONL files)

## Stack

- Electron + Vite + React 19 + TypeScript
- Zustand state, Tabler icons (`@tabler/icons-react`)
- `react-markdown` + `remark-gfm` + `highlight.js`
- pi RPC protocol over JSONL stdio

## Requirements

- Linux with Node.js 22.19+ and npm
- A working `pi` installation (`~/.pi/agent/bin/pi` or `~/.local/bin/pi` on `PATH`)
- A graphical session (Wayland or X11)

## Run locally

```bash
npm install
npm run build
npm start
```

Or install the launcher, icon and desktop entry:

```bash
./scripts/install-linux.sh
pi-nook
```

Build a distributable AppImage:

```bash
npm run dist
# release/Pi-Nook-0.1.0-x86_64.AppImage
```

On systems where the Electron SUID sandbox helper is not configured (e.g. Ubuntu with unprivileged userns restrictions), pass `--no-sandbox`:

```bash
npm start
# equivalent to: electron . --no-sandbox
```

`npm start` already passes the flag for this setup. AppImages need `libfuse2` (or run with `APPIMAGE_EXTRACT_AND_RUN=1`).

## Development

```bash
npm run dev        # Vite dev server + Electron
npm run build      # renderer + Electron bundles
npm run typecheck  # TypeScript check
npm run smoke:rpc  # real pi RPC handshake / plan smoke test
```

The app looks for the pi binary at:

1. `~/.pi/agent/bin/pi`
2. `~/.local/bin/pi`
3. `PI_DESKTOP_PI_BINARY` env override

Agent config defaults to `~/.pi/agent` (override with `PI_CODING_AGENT_DIR`).

## Architecture

```
electron/
  main.ts        BrowserWindow, IPC, security policy
  preload.ts     contextBridge API
  pi-rpc.ts      JSONL RPC supervisor (strict LF framing)
  sessions.ts    JSONL session index + watcher
  memory.ts      validated memory file read/write
  prefs.ts       ~/.config/pi-nook/prefs.json
  pi-binary.ts   binary/agent/session path resolution
src/
  state/store.ts session state, RPC reducer, actions
  components/    TitleBar, Sidebar, TopBar, Chat, Composer, RightRail, modals
  styles/        Nocturne tokens + layout CSS
```

pi extensions (`plan`, `todo`, `memory`, `ask_user_question`) are loaded by the pi RPC child process. TUI-only widgets are ignored in RPC mode; dialogs use the extension UI sub-protocol (`select`, `confirm`, `input`, `editor`).

## License

MIT — see [LICENSE](LICENSE).
