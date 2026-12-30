# FAQ

**Is Pi Nook a fork of Pi?** No. Pi is the upstream MIT runtime (`vendor/pi`); Nook is a desktop harness around it, with its own storage (`~/.config/pi-nook`), prompt, modes, provider hub and UI.

**Does it work offline?** Local models via Ollama/LM Studio/vLLM work offline. Web tools require network.

**Where are my keys stored?** Only in the main process / `auth.json` (0600), never in the renderer or exports.

**Can the agent edit files in Ask or Plan?** No. Those modes are strictly read-only: edit/write/bash/background_process/delegation tools are hidden and blocked.

**How do I know whether Swarm actually delegates?** The prompt and runtime enforce a first-action rule in Build + Swarm; Mission Control shows groups/agents/tokens/worktrees. `npm run eval:modes:real` runs real-LLM gate checks including Sole-leak and Swarm first-action metrics.

**Where do Stage rehearsals live?** Under `<userData>/stage/<repoKey>/<takeId>` as detached git worktrees; the main workspace changes only on explicit Promote (with conflict check + safety checkpoint).

**What data does Profile export contain?** Only `SOUL.md`, `USER.md`, `AGENTS.md` — never `auth.json`, `models.json`, settings, sessions or memory DB.

**Is Windows/macOS supported?** Yes — electron-builder targets Linux AppImage/deb, Windows NSIS/zip, macOS dmg/zip. Unsigned builds show OS warnings; signing requires repository secrets (see `docs/release-ops.md`).

**How do I run the live mode evals?** `npm run eval:modes:real` (uses local provider credentials, never prints them; writes reports under `evals/reports/`).
