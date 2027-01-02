<p align="center">
  <img src="docs/logo.svg" width="112" alt="Pi Nook logo — the π-shaped elephant mark in lavender, cobalt and teal" />
</p>

<h1 align="center">Pi Nook</h1>

<p align="center">
  <strong>Pi Nook 1.0.0 — Glee</strong><br />
  <strong>A calmer way to build.</strong><br />
  <em>The local-first, privacy-first desktop harness for the Pi AI coding agent.</em>
</p>

<p align="center">
  Pi Nook is a local-first desktop app for the Pi AI coding agent, built with Electron, React and TypeScript for Linux, Windows and macOS. It brings a proactive workspace (Spotlight, Quick Capture, Inbox, Routines, Focus Coach), strict Ask/Plan/Build modes, Sole/Swarm delegation, an agentic IDE and fully local speech-to-text into one calm, themeable harness. Open source under MIT — no telemetry, no cloud account, and no separate <code>pi</code> binary required.
</p>

<p align="center">
  <a href="https://github.com/Siririn77/Pi-Nook/releases"><img src="https://img.shields.io/github/v/release/Siririn77/Pi-Nook?style=flat-square&color=6FD3D0&label=release" alt="Latest Pi Nook release" /></a>
  <a href="https://github.com/Siririn77/Pi-Nook/actions/workflows/evals.yml"><img src="https://github.com/Siririn77/Pi-Nook/actions/workflows/evals.yml/badge.svg?branch=main" alt="Evals CI status" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-8FB4FF?style=flat-square" alt="MIT License" /></a>
  <a href="https://pi.dev"><img src="https://img.shields.io/badge/built%20on-Pi-C4A7FF?style=flat-square" alt="Built on Pi" /></a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/platform-Linux%20%7C%20Windows%20%7C%20macOS-FF96A9?style=flat-square" alt="Platforms: Linux, Windows, macOS" />
  <a href="docs/security.md"><img src="https://img.shields.io/badge/local--first%20%26%20private-6FD3D0?style=flat-square" alt="Local-first and private" /></a>
  <a href="CONTRIBUTING.md"><img src="https://img.shields.io/badge/PRs-welcome-C4A7FF?style=flat-square" alt="Pull requests welcome" /></a>
</p>

<p align="center">
  <a href="#why-pi-nook">Why Pi Nook?</a> ·
  <a href="#whats-new-in-v100">What's new</a> ·
  <a href="#screenshots">Screenshots</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#features">Features</a> ·
  <a href="#modes-and-delegation">Modes &amp; delegation</a> ·
  <a href="#local-first-and-privacy">Privacy</a> ·
  <a href="#providers-and-models">Providers</a> ·
  <a href="#cli-local-api-and-mcp">CLI &amp; API</a> ·
  <a href="#keyboard-shortcuts">Shortcuts</a> ·
  <a href="#documentation">Docs</a> ·
  <a href="#faq">FAQ</a> ·
  <a href="#testing-and-status">Status</a> ·
  <a href="#contributing">Contributing</a> ·
  <a href="#security">Security</a> ·
  <a href="#license">License</a>
</p>

<p align="center">
  <img src="docs/screenshots/hero.png" width="920" alt="Pi Nook desktop app start screen — 'A calmer way to build.' with the Nook companion, quick actions and prompt examples on the Nocturne theme" />
</p>

## Why Pi Nook?

| | |
| --- | --- |
| **Local-first, not cloud-first** | Sessions, memory, preferences, secrets and voice stay on your machine. No telemetry, no cloud account, no external fonts and no audio upload. |
| **Proactive, not passive** | Spotlight, Quick Capture, Inbox, Routines, Focus Coach and Visual Context Capture keep the next step in reach without leaving the keyboard. |
| **Modes that mean something** | Ask and Plan are strictly read-only for edits and shell; Build restores everything. Sole/Swarm delegation is explicit and verified by live-LLM mode gates. |
| **One calm desktop** | Chat, terminal, browser, Git, agentic IDE, providers, themes and 12 languages share a single keyboard-first Nocturne workspace for Linux, Windows and macOS. |

## What's new in v1.0.0

> **v1.0.0 “Glee” (2027-01-02)** · [Full changelog](CHANGELOG.md) · [Roadmap](ROADMAP.md)
>
> **Pi Nook 1.0.0 — Glee** is the first stable release: clickable agent file cards (`attach_file`), a native inline audio player for workspace audio, @-mentions for already-attached files in the composer, and a calmer startup with no OS-global shortcut portal prompt.
>
> **The full 1.0 line (inherited from 0.5.0 “Nook Proactive”):** Spotlight, Quick Capture and a persistent Inbox; local Routines & Automations; Focus Coach (Focus Sessions); explicit Visual Context Capture; a transparent local Model Router and Cost Guard; Secrets & Env Vault with encrypted `.nookbackup` files and SSH/FTP Access Vault; Accessibility & Reading Mode; Onboarding, What's New and Help Center; the `nook` CLI, loopback API and optional MCP bridge; and fully local-only speech-to-text (Telegram TinyASR + whisper.cpp).
>
> **Follow-up additions:** sidebar quick actions (Skills, Plugins, MCP, LSP, Automations); compact one-line *Context compacted* notice with a full-summary modal; read-only Swarm research delegation in Ask and Plan; and in-app updates fetched from GitHub Releases on Linux (AppImage), Windows (NSIS) and macOS (zip).
>
> **Demo video (local build artifact):** the 1.0.0 “Glee” rhythmic music video — 42 s, 1280×720 WebM with an original 120 BPM soundtrack, built from real Pi Nook footage — is produced into the git-ignored `release/` folder (`Pi-Nook-1.0.0-Glee-demo.webm`, `.wav` and `-poster.png`; reproducible pipeline in `release/demo-build/`).

## Screenshots

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/spotlight.png" width="100%" alt="Pi Nook Spotlight universal command palette searching actions, chats, settings and Inbox items" />
      <br /><sub><strong>Spotlight</strong> — one <code>Ctrl/Cmd+K</code> palette for actions, chats, files, settings and Inbox</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/inbox.png" width="100%" alt="Pi Nook Inbox with local notes, tasks, links and snippets, kind filters and search" />
      <br /><sub><strong>Inbox</strong> — a persistent local capture loop for notes, tasks, links and ideas</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/routines.png" width="100%" alt="Pi Nook Routines and Automations settings with local schedules and restricted actions" />
      <br /><sub><strong>Routines &amp; Automations</strong> — local schedules with restricted, confirmation-gated actions</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/focus-coach.png" width="100%" alt="Pi Nook Focus Coach focus session timer modal with stats and recent session history" />
      <br /><sub><strong>Focus Coach</strong> — timestamp-based focus sessions with breaks, stats and history</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/visual-capture.png" width="100%" alt="Pi Nook Visual Context Capture annotation editor with rectangle, arrow, pen, highlight, text and redact tools" />
      <br /><sub><strong>Visual Context Capture</strong> — explicit capture, annotation, redaction and attach to composer</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/model-router.png" width="100%" alt="Pi Nook Model Router and Cost Guard settings with transparent local routing rules and usage budgets" />
      <br /><sub><strong>Model Router &amp; Cost Guard</strong> — transparent local rules, usage ledger and budgets</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/secrets-vault.png" width="100%" alt="Pi Nook Secrets and Env Vault settings with write-only secrets and passphrase-encrypted backup" />
      <br /><sub><strong>Secrets &amp; Env Vault</strong> — write-only safeStorage vault plus encrypted <code>.nookbackup</code></sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/reading-mode.png" width="100%" alt="Pi Nook Reader overlay with bionic reading, reading ruler and accessible typography controls" />
      <br /><sub><strong>Reading Mode &amp; Reader</strong> — bionic reading, ruler, width and typography controls</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/help-center.png" width="100%" alt="Pi Nook Help Center with searchable topics, keyboard shortcuts and quick actions" />
      <br /><sub><strong>Help Center</strong> — searchable local topics, shortcuts and quick actions</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/voice-settings.png" width="100%" alt="Pi Nook Voice and Speech settings showing local-only Telegram TinyASR and whisper.cpp dictation" />
      <br /><sub><strong>Voice &amp; Speech</strong> — local-only dictation with TinyASR primary and whisper.cpp fallback</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/chat.png" width="100%" alt="Pi Nook chat with a release checklist, code sample, workspace sidebar and the Nook companion" />
      <br /><sub><strong>Chat</strong> — session sidebar, rich Markdown, code blocks and the Nook companion</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/command-deck.png" width="100%" alt="Pi Nook Command Deck with actions, chats, files and memory facts" />
      <br /><sub><strong>Command Deck</strong> — the classic <code>F1</code> launcher for actions, chats, files and facts</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/access-vault.png" width="100%" alt="Pi Nook SSH and FTP Access Vault with write-only encrypted connection profiles and stored-secret badges" />
      <br /><sub><strong>SSH &amp; FTP Access Vault</strong> — write-only encrypted connection profiles with copy-in-main</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/ide-mode.png" width="100%" alt="Pi Nook Agentic IDE Mode with syntax-highlighted Python editor, activity rail, explorer, tabs, breadcrumbs, inline AI and proposal review" />
      <br /><sub><strong>Agentic IDE Mode</strong> — syntax highlighting for 35 languages, activity rail, explorer, breadcrumbs, quick open, inline AI and proposal review</sub>
    </td>
  </tr>
</table>

## Quick start

**Download a build** from [GitHub Releases](https://github.com/Siririn77/Pi-Nook/releases) and verify it against `SHA256SUMS.txt`:

| Platform | Artifacts |
| --- | --- |
| Linux | `Pi-Nook-*-x86_64.AppImage` · `Pi-Nook-*-amd64.deb` · `Pi-Nook-*-x86_64.rpm` |
| Windows | `Pi-Nook-*-x64.exe` / `Pi-Nook-*-arm64.exe` (NSIS installer) · `Pi-Nook-*-x64.zip` / `Pi-Nook-*-arm64.zip` (portable) |
| macOS | `Pi-Nook-*-arm64.dmg` / `Pi-Nook-*-x64.dmg` · `Pi-Nook-*-mac-arm64.zip` / `Pi-Nook-*-mac-x64.zip` |

```bash
# Linux — verify every downloaded artifact
sha256sum -c SHA256SUMS.txt

# macOS
shasum -a 256 -c SHA256SUMS.txt

# Windows (PowerShell) — compare the hash with SHA256SUMS.txt
Get-FileHash .\Pi-Nook-1.0.0-x64.exe -Algorithm SHA256
```

Builds are unsigned unless signing secrets are configured; OS warnings are expected. See [Release ops](docs/release-ops.md) for signing, notarization and the release checklist.

**Unsigned builds — what to expect.** Release builds carry no code-signing certificate yet, so the OS asks for confirmation once:

- **macOS:** open the `.dmg`, drag **Pi Nook** to Applications, then try to launch. If macOS blocks it, open **System Settings → Privacy & Security → Open Anyway** (macOS 15+), or **right-click → Open** on older versions, or clear the quarantine flag once: `xattr -dr com.apple.quarantine "/Applications/Pi Nook.app"`.
- **Windows:** SmartScreen shows "Windows protected your PC" — click **More info → Run anyway**.
- **Linux:** `chmod +x Pi-Nook-*.AppImage` and run it (the AppImage flags are in the note below).

Every artifact is listed in `SHA256SUMS.txt` — check the hash before running if you want independent integrity verification.

**Or build from source** (Node.js 22.19+ and npm):

```bash
git clone https://github.com/Siririn77/Pi-Nook.git
cd Pi-Nook
npm install
npm run build
npm start
```

The embedded Pi runtime ships inside the app, so a separate `pi` installation is not required. On Linux, run the AppImage with `--no-sandbox` when unprivileged user namespaces are restricted, or use `--appimage-extract-and-run` when FUSE is unavailable. Pi Nook keeps its own profile under `$XDG_CONFIG_HOME/pi-nook` (`PI_NOOK_AGENT_DIR` overrides the agent dir) and never modifies `~/.pi/agent` outside synced extension mirrors.

## Features

### Proactive workspace

- **Spotlight** — `Ctrl/Cmd+K` opens a universal, keyboard-driven palette across actions, commands, chats, Inbox items, files, settings and memory facts, with `>` / `@` / `#` scopes. `F1` keeps the classic Command Deck.
- **Quick Capture & Inbox** — `Ctrl/Cmd+Shift+Space` opens a compact HUD (in-app only; Pi Nook registers no OS-global shortcuts, so desktop portal prompts never appear) with automatic URL→link detection, title/tags and `Ctrl/Cmd+Enter` to save. A persistent local Inbox stores notes, tasks, links, ideas and snippets with kind filters, search, done/edit/archive/delete, insert into composer and start chat.
- **Routines & Automations** — local interval, daily and weekly schedules with restricted actions (`prompt_session` on an existing pooled session, `inbox_note`, `notify`; no shell, exec or network actions). Disabled by default with explicit enable confirmation, an overlap lock and bounded, redacted history.
- **Focus Coach** — timestamp-based focus sessions (15/25/45/60 presets, breaks, stats and bounded history) with TopBar/Settings HUD, transient chrome dimming that never overwrites `focusMode`, and no suggestion strip above the composer.
- **Visual Context Capture** — explicit user-initiated screen, window or browser-element capture, clipboard paste/import, annotation (rectangle, arrow, pen, highlight, text, opaque redaction), Copy/Save/Attach to composer. Nothing is captured in the background or uploaded; the browser element picker never reads form values and blocks password fields.
- **Model Router & Cost Guard** — transparent local rules (task, phrase, context, provider/model matching, priority and fallbacks), a local usage ledger and `warn` / `block` / `downgrade` budgets. Both are disabled by default with unlimited budgets; unknown pricing is never fabricated and model switches never bypass Pi permissions.
- **Sidebar quick actions** — Skills, Plugins, MCP, LSP and Automations buttons sit above **New chat** in the left sidebar, opening the matching modal or Settings deep link with the same counts and statuses as the launchpad.

### Build, delegate and edit

- **Ask, Plan, Build** — Ask and Plan are strictly read-only for edits, shell and mutating tools while read-only web research stays available; Build restores everything. With Swarm selected, Ask and Plan also allow read-only research delegation: only `researcher`/`reviewer` tasks with `readonly` isolation and an inspection-only tool allowlist are accepted, while `coder`/`tester`, worktrees, nested spawn and mutating tools are rejected before any child process starts. A turn-start `<runtime_state>` snapshot plus the live system block keep the mode authoritative across restarts, compaction and old chat history.
- **Sole or Swarm** — Sole hides and blocks delegation in every mode. Build + Swarm turns the lead into an orchestrator: substantive work goes to `subagent` / `swarm` first, and worktree agents keep changes for Review / Compare / Apply (conflict check + mandatory safety checkpoint) or Discard. Ask/Plan + Swarm is limited to read-only research children with an inspection tool allowlist and never creates worktrees. Mission Control and Nook Office show groups, DAG, transcripts and diffs.
- **Agentic IDE Mode** — a workspace-guarded editor in a modal or detached window with a refreshed workbench: syntax highlighting for 35 common languages (TypeScript, Python, JSON, Rust, Go, C/C++, Dockerfile, Makefile and more) with a synchronized overlay, activity rail, resizable explorer with file icons and filter, tabs and breadcrumbs, active-line highlight, live status bar (`Ln/Col`, language, UTF-8, saved/conflict), `Ctrl/Cmd+P` Quick Open, line comments and inline AI Ask/Propose. TopBar exposes `Open IDE Mode` and `Separate window` buttons next to the terminal/browser/help/context cluster; the editor also has its own detached-window button. Agent edits arrive only as `propose_edit` proposals with a unified diff and Accept/Reject; stale proposals return a conflict and leave files untouched.
- **Stage, Chronicle, Rewind & Flight Recorder** — rehearse in an isolated Nocturne Stage git worktree until Promote; inspect session moves, tool durations, errors and tokens in Chronicle; restore via shadow checkpoints with a mandatory safety snapshot (Rewind); trace the active branch in the read-only Flight Recorder.
- **Profiles & background work** — Agent Profiles v2 switch live without restart: each profile keeps its own chats, memory, canonical docs, settings, providers, permissions, themes and checkpoints; clone/export/import carry persona docs and the optional Nook palette, never secrets, and a subagent can run under another profile. `background_process` supervises dev servers, watchers and long builds with guarded `cwd`, ring buffers and clean shutdown.
- **Context that stays small** — Nook Prompt v2, change-only environment/project/memory snapshots, deterministic Project Map v2 (`/init`), SQLite/FTS5 memory facts with a compact index, and a Kimi-style Context Breakdown with stacked usage bar, buckets, top tools and largest items, reconciled against exact Pi usage. A **Context compacted** event renders as a compact tool-row note; clicking it opens a modal with the full Markdown summary.
- **File cards & inline audio** — the bundled `rich-media` extension exposes `attach_file` so the agent can turn workspace documents, PDFs, archives, code, spreadsheets, images and audio into clickable file cards in its reply (Open uses the guarded main-process `files:open` handler). Audio files attached by the agent (WAV, MP3, OGG, M4A, AAC, FLAC, OPUS, WEBA) play inline with a native `<audio controls>` player loaded through workspace-only `files:read-audio` (allowlisted formats, ≤25 MB, symlink/realpath guarded) and a revoked Blob URL under CSP `media-src 'self' blob:`.
- **Git, terminal & search** — read-only Git panel with repository and per-file `+N`/`-N` line stats, TopBar git chip showing the branch plus current working-tree `+N -N` line totals in blue accent-strong text (clean trees hide the totals; binary-only changes fall back to the changed-file count), integrated PTY terminal, Total Recall across all chats, edit/retract/retry/rollback of messages, rich media (images, Mermaid, file cards and inline audio) and a compact composer with prompt history, attachments and @-mentions that lead with already-attached files (`.mention-item.is-attached`, inserted without attaching twice).
- **Compact tool timeline** — tool cards stay expanded while the agent’s turn is live, then automatically collapse to compact single-line rows (icon, name, argument summary, done/error indicator) when the turn settles, Claude Code style. Click the row or chevron to expand/collapse; manual overrides persist across later turns in the session, and failed tools keep their red error indicator while collapsed.
- **Draft persistence** — unsent composer text is saved per chat (and per workspace for a new chat) in versioned local storage, flushed immediately on chat switch, unload and harness/RPC disconnect, restored after reload or reconnect, and cleared only after a successful send. Draft text survives leaving a chat or restarting the harness; attachments remain in memory.

### Privacy, security and local-first

- **Fully local speech-to-text** — audio never leaves the machine: Telegram TinyASR (primary, Apache-2.0, on-device) → local whisper.cpp (optional fallback, MIT). There is no cloud/OpenAI-compatible/remote STT provider, no API-key or endpoint field, no telemetry, and no audio or transcript logging/storage. The **Download TinyASR** button performs one explicit local install of the official pinned TinyASR WebAssembly runtime + helper models + default `en-ru-uk.tzf.gz` model pack into `<config>/stt/` and configures the local runner path; nothing is auto-downloaded or uploaded, and transcription performs no network calls. If no local engine is ready, transcription fails with a structured setup error.
- **Secrets & Env Vault + encrypted backup** — a write-only main-process vault backed by OS `safeStorage` (ciphertext-only, fail-closed `VAULT_UNAVAILABLE`, no plaintext fallback, strictly write-only with no copy or reveal control) with opt-in env injection and an explicit warning. Passphrase-encrypted `.nookbackup` files (scrypt + AES-256-GCM) cover preferences, themes, locales, Inbox, Routines, Router, Focus, IDE comments and data-only plugins, and optionally vault secrets and SSH/FTP access profiles; sessions, auth, provider secrets, remote tokens and agent docs are excluded.
- **SSH & FTP Access Vault** — write-only encrypted connection profiles for SSH, SFTP, FTP and FTPS in Settings → Secrets & Vault. Stores label, host, port, username, auth method (password, private key + optional passphrase, or SSH agent), notes and ciphertext-only secrets in `<config>/access-vault/` via OS `safeStorage`; fails closed with `VAULT_UNAVAILABLE` (no plaintext fallback). Metadata/list APIs return presence flags only, stored credentials are strictly write-only with no copy or reveal path, and backups include profiles only with explicit `includeSecrets: true` plus overwrite confirmation on import.
- **Remote Access is a control surface, not a shell** — optional adapters for Telegram (official Bot API), Matrix (E2EE is mandatory for encrypted rooms; `matrix-js-sdk` is an optional user-installed lazy import), Mattermost (REST + WebSocket with bounded polling fallback) and WeCom/WeChat Official Account official paths only (unofficial personal WeChat is rejected). Master switch and approvals default OFF; workspace-restricted sessions and prompts, hashed single-use pairing codes, encrypted vault, redacted audit log. There is no raw shell or RDP, remote session creation is not available yet, and remote actions reuse Pi permissions and sandbox rules.
- **Permissions, sandbox & renderer boundaries** — tool-call approval bridge, local permission policy, bash presets, path guards and bwrap/sandbox-exec profiles; Ask and Plan stay read-only. File cards and inline audio use workspace-only main-process handlers (`files:open`/`files:read-audio`) that reject absolute paths, `..`, symlink escapes and sensitive files (`.env`, keys, credentials, `.ssh`/`.gnupg`/`.git`), and the renderer CSP adds `media-src 'self' blob:` while keeping `object-src`/`base-uri`/`frame-src` locked down. The renderer uses `contextIsolation`, sandbox and strict CSP, never accesses Node directly, and external links open only through `shell.openExternal` for http/https/mailto. Pi Nook sends no telemetry.
- **Browser, plugins & local API boundaries** — embedded Chromium and media fetch use SSRF and size guards. Data-only plugins bundle skills and slash commands; code plugins run local code inside the Pi runtime and are **not OS-sandboxed** (disabled by default, explicit confirmation before enabling). The loopback API binds `127.0.0.1` with a per-launch bearer token in a `0600` file and exposes no raw RPC, shell or filesystem-write endpoints.

### Craft, comfort and accessibility

- **Themes & Theme Studio** — 8 immutable built-in themes (Nocturne default, Neon Arcade, Ember Forge, Glacier Bloom, Sakura Dusk, Forest Terminal, Solar Flare, Deep Ocean) and custom themes with OKLCH math, a 15-check WCAG contrast audit with Auto-fix (Save blocked until pass), library/import/export, live preview and per-profile active themes. Per-profile Nook palette colors and saved presets work as an override, and the `theme` agent tool can preview/apply themes with Keep/Discard and a 10s Undo toast.
- **12 languages + RTL** — English, `zh-CN`, `hi`, `es`, `fr`, `ar` (RTL), `pt-BR`, `ru`, `bn`, `ur` (RTL), `id` and `de` at exact 2735-key parity, with live switching, Arabic/Urdu RTL layout that keeps code/hex/ID/path inputs LTR, and validated data-only custom locale packs. English default copy and all model-facing prompts stay English.
- **Accessibility & Reading Mode** — dyslexia-friendly local font stack (no external fonts or network), comfortable Reading Mode, full-screen Reader (`Ctrl/Cmd+Shift+M`), Bionic reading, reading ruler, width/line-height/letter-spacing/font-size controls, persisted in `prefs.json` and `localStorage`. Code stays monospace and LTR in RTL locales.
- **Onboarding, What's New & Help Center** — a six-step first-run onboarding, versioned What's New highlights (v1.0.0 “Glee”, v0.5.0 and v0.4.0), and a searchable local Help Center with 22 topics, keyboard shortcut reference, quick actions and Settings deep links (`Ctrl/Cmd+Shift+H`). External links are http(s)-only; headless evals never auto-open modals.
- **Settings 3.0** — 18 categories / 63 sections with a 240px rail, live search, keyboard results and deep links, plus comfort controls: density, high contrast, focus mode, launchpad visibility, quiet notifications, Calm defaults, font scale and reduced motion. Future backlog areas stay honest `Planned` shells without fake controls.
- **In-app updates from GitHub** — the title bar shows the installed version (`v1.0.0`) with a `Glee` codename badge, a `Version 1.0.0 · Glee` tooltip and a live latest-status indicator (`Checking…`, `Up to date`, `vX.Y.Z available`, error/retry, download progress, ready) plus an explicit Update button; Settings → General → Updates checks GitHub Releases, verifies the downloaded artifact against `SHA256SUMS.txt` and installs in place: Linux AppImage self-replace, Windows NSIS installer with `/S --updated --force-run`, macOS zip swap via a detached helper with backup/rollback. An opt-in metadata-only check (Settings → General → Updates, off by default) runs at launch and periodically/focus-throttled so the header reports status without downloading; nothing downloads or installs without an explicit click. Debian/RPM, Windows zip, macOS `.dmg` and non-writable/translocated apps fall back to opening the GitHub release page. Checksum or download errors fail closed, install failures stay retryable from the verified staged file, and requests are restricted to GitHub hosts with redirect, size, ETag/rate-limit and timeout limits.
- **A calm desktop** — 13-pose Nook companion, Command Deck, Workbench, streaming block reveal, rich Markdown with Mermaid diagrams, agent file cards, native inline audio, image lightboxes and a keyboard-first modal system.

### Integrations and extensibility

- **Providers without hand-editing JSON** — 30+ presets, local Ollama/LM Studio/vLLM and custom endpoints; API key, env var, or write-only API key/token field for custom endpoints (password input stored in main-process `auth.json` `0600`, masked in lists, leave blank to keep or clear/rotate on edit, optional for keyless local servers); model discovery and Models refresh. Secrets stay in the main process and the renderer sees masks only. **Doctor** runs read-only, redacted health checks with an optional live ping.
- **Built-in skills & self-configuration** — 34 bundled skills under `agent/skills/` (packaged as `resources/pi-skills`): 13 always-on self-customization skills covering themes, routines, providers/custom endpoints, permission rules, plugins/skills, locales, settings/UI, vault/backup, remote/CLI/MCP, voice/STT, IDE/workspace and memory/profile, plus 21 base work skills (code review, debugging, testing, git, security, docs, etc.). Always-on customization skills are trusted and cannot be disabled; project-specific skills remain project-scoped behind project trust. The `nook_config` agent tool (Build-only, default-ask, hidden in Ask/Plan and excluded from subagents) lets Nook configure providers with write-only keys, permission rules, whitelisted settings/UI prefs, user/project skills and write-only Secrets Vault entries (`vault.status`/`vault.list`/`vault.set`/`vault.delete`; metadata only, no reveal/copy, env injection stays UI-only) on request; themes, routines and plugins use their existing authoring tools. External Pi binaries do not receive the bundled skill flags.
- **Plugins & launchpad** — global plugins stay disabled by default and never auto-enable; data-only plugins add skills and slash commands, while `extension-tool` plugins can bring local `.ts/.mjs/.js` entry code (with a clear not-OS-sandboxed warning and explicit confirmation). The new-chat launchpad shows real Skills/Plugins/MCP/LSP counts and deep links.
- **Local `nook` CLI, loopback API & MCP bridge** — manage Inbox, focus and routines, inspect sessions/status, preview router decisions and read usage summaries from a terminal or MCP client. See [CLI, local API and MCP](#cli-local-api-and-mcp).
- **Browser, search, MCP, LSP & Skills** — embedded Chromium with tabs, console/network buffers and high-level agent tools; web search/scrape with SSRF guards; MCP server configuration, trust and probing; read-only LSP diagnostics; skills scanner with built-in always-on/base skills, user/project skills, per-skill toggles and `nook_config` skill creation.
- **Remote Access adapters** — pair a phone or chat client to control existing workspace-restricted sessions through official Telegram, Matrix (E2EE), Mattermost or WeCom/WeChat paths; see [Privacy, security and local-first](#privacy-security-and-local-first).

## Modes and delegation

| Mode | Edits & shell | Plan tool | Delegation |
| --- | :---: | :---: | --- |
| **Ask** | off | off | Sole, or read-only Swarm research |
| **Plan** | off | on | Sole, or read-only Swarm research |
| **Build** | on | off | Sole or Swarm |

Mode and delegation are independent: switch with the composer dropdowns or `F3` / `F6` (Spotlight also surfaces both actions). In Build + Swarm, delegation is the default for substantive multi-area work; tiny single-step tasks may stay solo. In Ask/Plan + Swarm, delegation is optional and strictly read-only research (`researcher`/`reviewer`, `readonly` isolation, inspection-only allowlist); `coder`/`tester`, worktrees, string shorthand tasks and mutating tools are rejected before spawn. Sole disables delegation in every mode. Read-only web research stays available in Ask and Plan; `propose_edit` (IDE), `plugins`, `theme`, `routines`, `nook_config` and other mutating tools are hidden and blocked outside Build.

```mermaid
flowchart LR
  Ask["Ask<br/>read-only"] -->|"switch"| Plan["Plan<br/>read-only + plan"]
  Plan -->|"switch"| Build["Build<br/>full access"]
  Ask --> AskRO["Swarm<br/>read-only research"]
  Plan --> PlanRO["Swarm<br/>read-only research"]
  Build --> Sole["Sole<br/>work alone"]
  Build --> Swarm["Swarm<br/>delegate first"]
  Swarm --> Worktree["Isolated worktree"] --> Review["Review · Compare"]
  Review -->|"Promote<br/>conflict check + safety snapshot"| Build
```

Real-LLM verification: `npm run eval:modes:real` runs 12 scenarios × 2 models (awareness, blocked writes, switches, compaction, restart persistence, Sole guard, Swarm first-action, tiny negative, fresh-session Ask/Plan/Build × Sole/Swarm matrix, delegation switches and natural-language answers). Last recorded full gate (before the read-only Ask/Plan Swarm follow-up): **76/76 steps**, awareness 56/56, behavior 12/12, zero Sole leaks. The updated Ask/Plan read-only delegation contract is covered by `swarm-contract`, `swarm-extension`, `swarm-runtime`, `swarm-delegation` and `mode-dropdowns` evals. More detail: [Modes and delegation](docs/modes-and-delegation.md).

## Local-first and privacy

Pi Nook keeps its data and its guardrails on your machine. Storage lives under `$XDG_CONFIG_HOME/pi-nook` (or `PI_NOOK_AGENT_DIR` for the agent dir), with `0700` directories and `0600` atomic files for sensitive stores. Pi Nook never modifies `~/.pi/agent` outside synced extension mirrors.

- **Voice & Speech — fully local dictation.** Audio is processed on this PC and never leaves it: **Telegram TinyASR (primary, Apache-2.0, on-device) → local whisper.cpp (optional fallback, MIT)**. There is no cloud, OpenAI-compatible or remote STT provider, no API-key or endpoint field, no telemetry, and audio/transcripts are never uploaded, logged or stored. If neither local engine/model is ready, transcription fails with a structured local setup error and never touches the network.
  - **Setup:** Pi Nook does not bundle TinyASR or whisper.cpp binaries/models. Click **Download TinyASR** in **Settings → Voice & Speech** to download the official pinned TinyASR WebAssembly runtime (`github.com/dkaraush/tinyasr`, commit `caecfc0`), helper models (`silero_vad.onnx.gz`, `tinylid.bin.gz`) and the default `en-ru-uk.tzf.gz` pack from [TelegramMessenger/TinyASR](https://huggingface.co/TelegramMessenger/TinyASR) into `<config>/stt/`; it installs a local `tinyasr-runner.mjs` (runs under Electron’s enabled RunAsNode fuse) and configures the path. You can still install a local `tinyasr` binary from [dkaraush/tinyasr](https://github.com/dkaraush/tinyasr) / optional `whisper-cli` from [ggml-org/whisper.cpp](https://github.com/ggml-org/whisper.cpp) and set paths manually, or use the secondary model-only button for `.tzf.gz` packs (HTTPS allowlist, ≤64 MiB, gzip-checked, atomic `0600`). Download is the only network call in the voice stack.
  - **Dictation:** click the composer mic (explicit gesture) to capture 16 kHz mono PCM16 WAV in memory (≤60 s). The transcript is inserted at the cursor for review; auto-send is OFF by default. Temporary WAVs under `<config>/stt/tmp/` (`0700`/`0600`) are deleted in `finally` after every run.
  - **Attribution:** TinyASR is Apache-2.0 and whisper.cpp is MIT; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
- **Secrets & Env Vault + SSH/FTP Access Vault.** Values live only in the main process behind strictly write-only IPC/DOM (no copy, no reveal, no resolve) and are encrypted with OS `safeStorage`. The Build-only `nook_config` bridge adds write-only agent actions (`vault.status`/`vault.list`/`vault.set`/`vault.delete`; metadata only, `vaultSecret` never returned/logged/echoed, `env:true` rejected with UI guidance, delete requires `confirm:true`, `vault:changed` broadcast). Both vaults fail closed with `VAULT_UNAVAILABLE` and have no plaintext fallback. SSH/FTP access profiles store host/port/username/notes metadata and ciphertext-only password, private key or passphrase, with presence-flag-only list APIs and no copy or reveal path. Env injection into the embedded Pi runtime is opt-in with an explicit warning; `.nookbackup` uses scrypt + AES-256-GCM and excludes sessions, auth, provider secrets, remote tokens and agent docs unless vault secrets or SSH/FTP access profiles are explicitly included (`includeSecrets: true`, plus overwrite confirmation on import).
- **Local API lock.** The loopback API binds `127.0.0.1` only and writes `<config>/local-api.json` (`0700` dir / `0600` file, atomic) with a 32-byte bearer token that rotates on every launch and is never echoed, logged or exposed to the renderer. Requests use timing-safe auth, reject any `Origin` and non-loopback `Host`, allow GET/POST allowlisted routes only, cap JSON at 1 MB with a 10 s timeout, and rate-limit to 120 req/min.
- **Remote Access is a control surface, not a shell.** Adapters use official paths only: Telegram Bot API, Matrix (encrypted rooms refuse without E2EE crypto), Mattermost REST/WebSocket, and WeCom/WeChat Official Account (unofficial personal WeChat is rejected with `UNOFFICIAL_WECHAT_UNSUPPORTED`). Approvals and master enable default OFF, workspace roots and per-device narrowing are enforced, pairing codes are hashed and single-use, and audit entries redact tokens, codes and prompt bodies. Remote send/stop/permission responses reuse Pi permissions and sandbox rules.
- **Permissions, sandbox & plugins.** Ask/Plan modes are read-only; the permission bridge and policy guard tool calls, bash segments and sensitive paths, with bwrap/sandbox-exec profiles where available. Code plugins are not OS-sandboxed and stay disabled until explicitly confirmed. Visual captures are user-initiated only and stored locally with `0700`/`0600`.

Full threat model, store list and guarantees: [Security model](docs/security.md) · [Architecture](docs/architecture.md).

## Providers and models

| Area | What you get |
| --- | --- |
| **Provider Hub** | 30+ presets, local Ollama/LM Studio/vLLM and custom endpoints; API key/env var plus a write-only API key/token field for custom endpoints (main-process `auth.json` `0600`, masked in lists, replace/clear on edit); model discovery and Models refresh. |
| **Self-configuration** | 34 built-in skills (13 always-on customization + 21 base work skills) and the `nook_config` agent tool configure providers, permission rules, whitelisted settings/UI prefs, skills and write-only Secrets Vault entries on request; themes/routines/plugins use their authoring tools. |
| **Routing & budgets** | Transparent local Model Router rules with task/phrase/context/provider matching, priority and fallbacks; local usage ledger and Cost Guard (`warn` / `block` / `downgrade`). Disabled by default. |
| **Diagnostics** | **Doctor** runs read-only, redacted health checks on runtime, providers, docs and config, with an optional live ping. |
| **Modes** | Model-agnostic — Pi remains the embedded upstream runtime and any provider/model Pi supports can be used in Ask, Plan, Build, Sole or Swarm. |

Setup, credential handling and troubleshooting: [Providers & Doctor](docs/providers.md).

## CLI, local API and MCP

Pi Nook exposes a **local-only control surface**: the `nook` CLI, a loopback HTTP API on `127.0.0.1` (ephemeral port, never exposed to the network or renderer) and an optional MCP stdio bridge (`nook-mcp`). It is not a remote shell: there are no raw RPC, shell, exec or filesystem-write endpoints, and every action maps to the same Inbox, Focus, Routines and Router services the desktop UI uses. Pi permissions and sandbox rules always apply.

**Connection:** the app writes `<config>/local-api.json` (`0700` dir / `0600` file, atomic) with `{version, url, port, token, pid, startedAt}`; the bearer token rotates on every launch and the file is removed on clean quit. `PI_NOOK_API_URL` + `PI_NOOK_API_TOKEN` override the file (loopback URLs only). Tokens are never printed in help, output, errors or logs.

```bash
nook --version                # 1.0.0
nook status
nook --json sessions
nook inbox list --kind task --archived all --limit 20
nook inbox add "Follow up with design" --kind task --title "Design" --tags work,design
nook focus start 25 --label "Deep work"
nook routines list && nook routines run <id>
nook router preview "Refactor this module" --provider anthropic --model claude-sonnet --thinking high
nook usage --session <id>
nook mcp                      # delegate to the MCP stdio bridge
```

Both binaries are declared in `package.json` (`nook`, `nook-mcp`) and require no extra dependencies; run them with `node bin/nook.mjs …`, link them with `npm link`, or point an MCP client at `bin/nook-mcp.mjs`. Exit codes: `0` success, `1` request/connection error, `2` usage error. If Pi Nook is not running, the CLI prints `Pi Nook is not running / local API unavailable`.

The MCP bridge is **opt-in** and not auto-enabled by the desktop app: newline-delimited JSON-RPC 2.0 over stdio, protocol-only stdout, graceful EOF, `initialize`, `notifications/initialized`, `ping`, `tools/list`, `tools/call`. It exposes 11 strict-schema safe tools — `nook_status`, `nook_list_sessions`, `nook_inbox_list`, `nook_inbox_add`, `nook_focus_status`, `nook_focus_start`, `nook_focus_stop`, `nook_routines_list`, `nook_routine_run`, `nook_router_preview`, `nook_usage_summary` — and no shell, exec or raw tools.

<details>
<summary><strong>MCP client configuration example</strong></summary>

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

No token is stored in the client config: the bridge reads the `0600` connection file at call time, so it survives Pi Nook restarts and token rotation.
</details>

<details>
<summary><strong>Full local API endpoints</strong></summary>

| Method & path | Purpose |
| --- | --- |
| `GET /v1/health` | `ok`, app `version`, uptime |
| `GET /v1/status` | Safe summary: version, sessions/inbox/focus/routines/router counts and status |
| `GET /v1/sessions` | Safe session metadata: `{id, title, workspace, busy, updatedAt}` (no message bodies) |
| `GET /v1/inbox?kind=&archived=&done=&limit=&query=` | List inbox items + counts |
| `POST /v1/inbox` · `/v1/inbox/done` · `/archive` · `/delete` | Add item (`source: "cli"\|"api"`), mark done, archive, delete |
| `GET /v1/focus` · `POST /v1/focus/start\|pause\|resume\|finish\|stop` | Focus status/stats/history and session control |
| `GET /v1/routines` · `POST /v1/routines/run` | Sanitized routines list and manual run by `{id}` |
| `POST /v1/router/preview` | In-memory router decision for `{prompt, currentProvider?, currentModelId?, thinking?, sessionId?, contextTokens?, hasImages?}` |
| `GET /v1/router/usage?sessionId=` | Local usage/cost rollups and guard status |

Every `/v1/*` request requires `Authorization: Bearer <token>`; missing or wrong tokens get a structured `401`. Routine and session responses are sanitized (no prompt bodies or previews), and router preview prompts stay in memory and are never persisted or echoed.
</details>

## Keyboard shortcuts

Derived from the live keymap in `src/lib/keymap.ts` and `src/lib/help-content.ts`; on macOS, `Ctrl/Cmd` means Command.

| Shortcut | Action |
| --- | --- |
| `Ctrl/Cmd + N` | New chat |
| `Ctrl/Cmd + B` | Toggle sidebar |
| `Ctrl/Cmd + K` | Spotlight (universal palette; `F1` opens Command Deck) |
| `Ctrl/Cmd + Shift + Space` | Quick Capture HUD (in-app; no OS-global shortcut) |
| `Ctrl/Cmd + Shift + 4` | Visual Context Capture |
| `Ctrl/Cmd + Shift + M` | Reading Mode / Reader |
| `Ctrl/Cmd + Shift + H` | Help Center |
| `Ctrl/Cmd + Shift + F` | Total Recall search |
| `Ctrl/Cmd + Shift + B` | Toggle embedded browser |
| `F1` | Command Deck |
| `F2` | Open todo |
| `F3` | Toggle Plan / Build mode |
| `F4` | Open plan |
| `F5` | Reload Pi Nook |
| `F6` | Open Swarm Mission Control |
| <code>Ctrl/Cmd + &#96;</code> | Toggle terminal dock |
| `Ctrl/Cmd + ,` | Settings |
| `Ctrl/Cmd + 1` … `7` | Plan · Todo · Memory · Context · Git · Rewind · Flight Recorder |
| `Enter` / `Shift + Enter` | Send message / new line in composer |
| `Esc` | Stop active run or close dialog/popover |
| `Tab` / `Shift + Tab` | Move focus inside a dialog |
| `↑` / `↓` / `Enter` | Navigate and run Spotlight results |
| `←` / `→` | Previous / next onboarding step |

Mode and delegation are also available from the composer dropdowns and Spotlight actions; `F3` toggles Plan/Build and `F6` opens Swarm Mission Control. The Help Center includes the same searchable shortcut reference.

## Documentation

| Document | What it covers |
| --- | --- |
| [Architecture](docs/architecture.md) | Layers, IPC, context model, profiles, services, storage |
| [Modes & delegation](docs/modes-and-delegation.md) | Ask/Plan/Build, Sole/Swarm, worktree review, IDE/plugin/theme tool boundaries |
| [Providers & Doctor](docs/providers.md) | Provider Hub, credentials, model refresh, diagnostics |
| [Testing](docs/testing.md) · [Development](docs/development.md) | Evals, headless mode, live gates, local dev loop |
| [Security](docs/security.md) · [Release ops](docs/release-ops.md) | Secrets, guards, plugins/Remote/IDE/theme/STT/vault/CLI security, packaging, signing, checksums, release notes |
| [Troubleshooting](docs/troubleshooting.md) · [FAQ](docs/faq.md) · [Design](docs/design.md) | Fixes, platform notes, theme and companion rules |
| [GitHub metadata](docs/github-metadata.md) | Copy-paste About description, topics and social preview upload |
| [Changelog](CHANGELOG.md) · [Roadmap](ROADMAP.md) · [Contributing](CONTRIBUTING.md) · [Security policy](SECURITY.md) · [Support](SUPPORT.md) · [Code of conduct](CODE_OF_CONDUCT.md) · [Third-party notices](THIRD_PARTY_NOTICES.md) | History, backlog, reporting, support and licenses |

## FAQ

**What is Pi Nook?**
Pi Nook is a local-first, privacy-first desktop app for the Pi AI coding agent, built with Electron, React and TypeScript for Linux, Windows and macOS. It wraps the embedded Pi runtime in a calm workspace with proactive capture, strict Ask/Plan/Build modes, Sole/Swarm delegation, an agentic IDE, local-only voice, themes and 12 languages.

**Is Pi Nook a fork of Pi?**
No. Pi Nook is an independent desktop harness built on the upstream [Pi](https://pi.dev) runtime (`@earendil-works/pi-coding-agent`, MIT, kept in `vendor/pi`). Pi Nook has its own storage (`~/.config/pi-nook`), prompt, modes, provider hub and UI, and does not patch the upstream runtime.

**Does my voice or audio go to the cloud?**
No. Dictation is fully local-only: Telegram TinyASR (primary, on-device, Apache-2.0) → local whisper.cpp (optional fallback, MIT). There is no cloud/OpenAI-compatible/remote STT provider, no API-key or endpoint field, no telemetry, and no audio or transcript logging or storage. Only an explicit **Download model** click fetches TinyASR model packs from an HTTPS allowlist.

**Which providers and models work?**
Pi Nook is model-agnostic: 30+ presets, local Ollama/LM Studio/vLLM, and custom endpoints, with API-key or env-var credentials, model discovery and Pi-compatible models. The Provider Hub keeps secrets in the main process, and Doctor can run a read-only health check with an optional live ping.

**Does Pi Nook run on Linux, Windows and macOS?**
Yes. Releases ship Linux AppImage/deb/rpm, Windows NSIS/zip (x64/arm64) and macOS dmg/zip builds. Builds are unsigned unless you configure signing secrets, so OS warnings are expected; verify downloads against `SHA256SUMS.txt`. Linux AppImage notes are in [Quick start](#quick-start) and [Release ops](docs/release-ops.md).

**Is Pi Nook free and open source?**
Yes, Pi Nook is MIT licensed and developed in the open. The embedded Pi runtime is MIT; optional local TinyASR (`Apache-2.0`) and whisper.cpp (`MIT`) binaries/models are not bundled and are installed by you. See [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

**Where are API keys and secrets stored?**
Provider credentials stay in the main process in `auth.json` (`0600`) and are masked in the renderer. The opt-in Secrets & Env Vault stores values ciphertext-only via OS `safeStorage` (fail-closed, write-only, no reveal); the local API token lives in `<config>/local-api.json` (`0600`) and rotates each launch. Secrets are never included in profile exports or `.nookbackup` files unless you explicitly include vault secrets.

**Does Remote Access expose a shell?**
No. Remote Access is a control surface only: there is no raw shell, RDP or filesystem endpoint, and creating remote sessions is not available yet. It defaults OFF, restricts devices to workspace roots, reuses Pi permissions/sandbox, redacts audit logs, requires E2EE for encrypted Matrix rooms and accepts only official WeCom/WeChat Official Account paths.

**Can I use Pi Nook from the CLI or an MCP client?**
Yes. The `nook` CLI and optional `nook-mcp` stdio bridge talk to the loopback API on `127.0.0.1` with a per-launch bearer token. They expose Inbox, focus, routines, session metadata, router preview and usage summary tools only — no shell, exec, raw RPC or filesystem-write endpoints.

## Testing and status

| Command | What it checks |
| --- | --- |
| `npm run eval:unit` · `npm run eval:runtime` | 84 deterministic unit cases + Swarm subagent runtime execution |
| `npm run eval:ui` | 49 Electron/CDP UI cases on a local mock provider (headless offscreen by default) |
| `npm run smoke:rpc` | Embedded RPC runtime smoke (self-contained clean mode) |
| `npm run perf:smoke` | Idle animation, streaming, typing, scroll and autoscroll regression gate |
| `npm run eval:modes:real` | Opt-in live 2-model Ask/Plan/Build + Sole/Swarm awareness gate |
| `npm run packaged:e2e` | Verifies real release artifacts, writes `SHA256SUMS.txt`, launches the Linux AppImage headless |

**Pre-release audit:** all 15 audit areas (P0 security, data integrity, runtime, persistence, integrations, performance, UI/a11y/i18n/themes, design homogenization, flaky tests/CI and final gate) are complete — full findings and residual risks are in [`docs/audit-report-v0.5.0.md`](docs/audit-report-v0.5.0.md).

**Current status (v1.0.0 «Glee», 2027-01-02):** the eval manifest holds **138 cases** — **87 unit, 1 runtime, 50 UI** (every `evals/cases/*.mjs` registered, no duplicates or missing files). Release identity: `package.json`/`package-lock.json` `1.0.0`; `APP_CODENAME = "Glee"` in `src/lib/help-content.ts`; title bar keeps `v1.0.0` plus a `Glee` badge and `Version 1.0.0 · Glee` tooltip; Settings → About/footer show `v1.0.0 · Glee`; What's New has `Pi Nook 1.0.0 — Glee` with five highlights (file cards, native inline audio, attached-file @-mentions, calmer startup without OS-global shortcuts, 1.0 polish) alongside 0.5.0/0.4.0; 12 built-in locales are at exact **2735-key** parity (v1.0.0 added 12 keys; the strict write-only vault follow-up removed 12 clipboard keys; the opt-in updater auto-check added `updates.autoCheck`/`updates.autoCheckHint`). Verified for 1.0.0: `npx tsc --noEmit` pass; `npm run build` pass; `git diff --check` clean; full unit suite **84/84** (`evals/reports/2027-01-02T09-13-13-295Z.json`) including `help-content` **706** checks, `i18n` **167** checks/2735 keys, `release-tooling` **133** checks, `design-tokens` **628** checks, `ui-consistency` **792** checks, `rich-media-lib`, `attachments-lib`, `files`, `permissions`, `help-backend`; runtime **1/1** (`swarm-runtime`; `evals/reports/2027-01-02T09-14-47-488Z.json`); full UI suite **49/49** (`evals/reports/2027-01-02T09-03-50-437Z.json`), including the changed release surfaces `onboarding-help-ui`, `updater-ui`, `i18n-ui`, `rich-media`, `attachments`, `spotlight-ui`, `settings-ui`; strict `perf:smoke` exit 0 (`TaskDuration` 449.26 ms ≤ 1500, `ScriptDuration` 127.15 ms ≤ 800, `LayoutCount` 156 ≤ 180, `failedChecks: []`); `npm run release:gate` exit 0 with `PACKAGED_E2E_OK` (packaged AppImage `nook --version` → `1.0.0`, MCP initialize ok); `dist:linux` produced `Pi-Nook-1.0.0-x86_64.AppImage` (137,234,189 bytes, sha256 `9d3c10037154bf82edbdf7b40e790da4587ea31fe49abac75b3bb58b1e6e4fb6`) and `Pi-Nook-1.0.0-amd64.deb` (111,383,136 bytes, sha256 `5412b1cebb538422a443fa59a88946a81b2961c0e14013df33dfef8bb88e461a`); `PI_NOOK_SMOKE_CLEAN=1 npm run smoke:rpc` exit 0; `node bin/nook.mjs --version` → `1.0.0`; `node scripts/release-notes.mjs 1.0.0` extracts the v1.0.0 changelog. Follow-up strict write-only vault hardening (Unreleased) removed copy IPC/preload/store/UI/backend from Secrets & Env Vault and SSH/FTP Access Vault, removed 12 clipboard locale keys (2733 → 2733 keys ×12), and refreshed the vault screenshots and evals. Known environment limits: real desktop capture, TinyASR/whisper.cpp and microphone flows still require a visible desktop with local binaries/models installed (see [docs/testing.md](docs/testing.md)); live in-place upstream/downgrade installs need a published GitHub Release (drafts return `E_NO_RELEASE`) and packaged apps on each OS. Reports land in `evals/reports/` (git-ignored).

Known environment limits: embedded-browser screenshots are verified headlessly via native rect `capturePage` + CDP fallback (headless `browser` passes; full UI 49/49); real desktop capture, TinyASR/whisper.cpp and microphone flows still require a visible desktop with local binaries/models installed (see [docs/testing.md](docs/testing.md)). Evals CI (`.github/workflows/evals.yml`) runs typecheck, build, unit evals, runtime evals, RPC smoke and perf smoke on Ubuntu (`xvfb-run` where needed), plus an independent `ui-smoke` job (`browser`, `onboarding-help-ui`, `visual-capture-ui`, `settings-ui`), with least-privilege permissions, concurrency cancellation, step timeouts, failure annotations and artifact uploads.

## Code signing policy

Windows installers are being submitted to the free [SignPath Foundation](https://signpath.org/) code signing program for open source; macOS and Linux artifacts stay unsigned. See [docs/code-signing-policy.md](docs/code-signing-policy.md) for what is signed, the build and signing process, team roles and the privacy statement.

## Contributing

Contributions are welcome — bug reports, docs fixes, evals and focused pull requests. Read [CONTRIBUTING.md](CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) first; keep UI copy and all model-facing prompt/context material in English, never commit secrets or build/eval artifacts, and run `npm run typecheck`, `npm run build`, `npm run eval:unit` and `PI_NOOK_SMOKE_CLEAN=1 npm run smoke:rpc` before opening a PR. Feature requests and support live in [Issues](https://github.com/Siririn77/Pi-Nook/issues) and [SUPPORT.md](SUPPORT.md).

## Security

Report vulnerabilities privately via GitHub Security Advisories on `Siririn77/Pi-Nook` rather than a public issue. The latest `1.0.x` release receives security fixes; see [SECURITY.md](SECURITY.md) and the full [Security model](docs/security.md) for the threat model, local-only STT guarantee, vault fail-closed behavior, Remote Access boundaries and local API guarantees.

## License

MIT — see [LICENSE](LICENSE). Pi is MIT licensed; TinyASR (Apache-2.0) and whisper.cpp (MIT) are optional user-installed local tools and are not bundled. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

---

<p align="center">
  Built with care on <a href="https://pi.dev">Pi</a> · Nocturne palette <code>#08152e</code> / <code>#8fb4ff</code> / <code>#c4a7ff</code> / <code>#6fd3d0</code><br />
  <sub>Pi Nook is an independent open-source project. Pi is a project by Mario Zechner and contributors.</sub>
</p>
