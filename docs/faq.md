# FAQ

**Is Pi Nook a fork of Pi?** No. Pi is the upstream MIT runtime (`vendor/pi`); Nook is a desktop harness around it, with its own storage (`~/.config/pi-nook`), prompt, modes, provider hub and UI.

**Does it work offline?** Local models via Ollama/LM Studio/vLLM work offline. Web tools require network.

**Where are my keys stored?** Only in the main process / `auth.json` (0600), never in the renderer or exports.

**Can the agent edit files in Ask or Plan?** No. Those modes are strictly read-only: edit/write/bash/background_process/delegation tools are hidden and blocked.

**How do I know whether Swarm actually delegates?** The prompt and runtime enforce a first-action rule in Build + Swarm; Mission Control shows groups/agents/tokens/worktrees. `npm run eval:modes:real` runs real-LLM gate checks including Sole-leak and Swarm first-action metrics.

**Where do Stage rehearsals live?** Under `<userData>/stage/<repoKey>/<takeId>` as detached git worktrees; the main workspace changes only on explicit Promote (with conflict check + safety checkpoint).

**What data does Profile export contain?** Only `SOUL.md`, `USER.md`, `AGENTS.md` — never `auth.json`, `models.json`, settings, sessions or memory DB.

**Is Windows/macOS supported?** Yes — electron-builder targets Linux AppImage/deb, Windows NSIS/zip, macOS dmg/zip. Unsigned builds show OS warnings; signing requires repository secrets (see `docs/release-ops.md`).

**What's new in 1.0.0 «Glee»?** Pi Nook 1.0.0 is the first stable release: clickable agent file cards (`attach_file`), a native inline audio player for workspace audio, @-mentions for already-attached files in the composer, and a calmer startup with no OS-global Quick Capture shortcut (so no desktop portal prompt). The title bar and Settings → About show the `Glee` codename alongside `v1.0.0`; What's New includes five 1.0.0 highlights and keeps the 0.5.0/0.4.0 history. See [CHANGELOG.md](../CHANGELOG.md).

**How do file cards and inline audio work?** When the agent attaches a file from the workspace, Pi Nook renders a clickable card (name, kind, size) and, for audio, a native `<audio controls>` player directly in the reply. Opening a card goes through a guarded main-process handler (`files:open`); audio is loaded only from the workspace through `files:read-audio` (WAV, MP3, OGG, OGA, M4A, AAC, FLAC, OPUS, WEBA; ≤25 MB). Paths must be workspace-relative; absolute paths, `..`, symlink escapes and sensitive files (`.env*`, keys, credentials, `.ssh`/`.gnupg`/`.git`) are rejected. Audio is never uploaded and the renderer receives no arbitrary filesystem path or URL.

**How do I @-mention an attached file?** Open the composer @-menu (type `@`) — already-attached files appear first with an attach badge (`.mention-item.is-attached`). Choosing one inserts its mention without adding the file a second time.

**How do I run the live mode evals?** `npm run eval:modes:real` (uses local provider credentials, never prints them; writes reports under `evals/reports/`).
