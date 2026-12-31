# Changelog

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
