# Pi Nook evals

Isolated regression suite for Pi Nook: embedded Pi extensions, Electron/RPC runtime and CDP UI tests on a local mock OpenAI provider. No test touches your real profile, agent dir, sessions or network.

## Run

```bash
npm run build          # required once before UI/runtime cases
npm run eval:unit      # fast extension/lib checks (no Electron window)
npm run eval:runtime   # SwarmRuntime + embedded Pi subagents
npm run eval:ui        # Electron + CDP + mock provider (sequential)
npm run eval           # all suites sequentially
npm run eval:report    # print the latest report summary
npm run eval:delegation # live delegation eval with the real provider (not part of `npm run eval`)
```

Useful flags:

```bash
node evals/run.mjs --list
node evals/run.mjs --suite ui --case todo-strip,message-edit
node evals/run.mjs --report --json
```

Every run writes `evals/reports/<timestamp>.json` and `.md` (plus `latest.json` / `latest.md`), and screenshots to `evals/reports/artifacts/<run-id>/`. The runner exits non-zero if any case fails or times out. Cases run sequentially and each gets a fresh temp XDG config/profile/workspace and a free CDP port, so vendor/build and Electron locks never race.

## Layout

- `manifest.mjs` — case list, suite tags (`unit`, `runtime`, `ui`), timeouts and per-case env.
- `run.mjs` — sequential runner, reports, `--suite` / `--case` / `--report` / `--list`.
- `lib/` — shared helpers: `paths.mjs` (repo root, artifacts), `temp.mjs` (isolated XDG/profile/workspace/env sanitizer), `electron.mjs` (detached Electron launcher with process-group cleanup, CDP client, composer helpers, screenshots), `mock-provider.mjs` (SSE text/tool/slow streams), `fixtures.mjs` (mock models + JSONL sessions with `usage.cost`), `jiti.mjs` (extension loader + recorder), `assert.mjs`, `fixture-server.mjs` (локальный 127.0.0.1 HTTP-сервер для browser/search/scrape-фикстур).
- `cases/` — standalone Node scripts (`.mjs`) that exit non-zero on failure. Existing coverage: memory DB/UI, chat-control/message edit, modes/plan/runtime-state, Swarm extension/runtime/UI, composer UX, attachments/@, compaction lib/UI/settings, todo strip, mode dropdowns, speed/context, sidebar working, Total Recall indexer/UI, scrape SSRF/readable, search providers/masking/cache, browser extension tool formats, full tool catalog in system prompt, file checkpoints/bridge/extension (`checkpoints`), Swarm worktree apply/conflict/safety/history (`swarm-apply`), MCP config/trust/probe/masking/extension (`mcp`), read-only LSP service/bridge/extension (`lsp`), Skills scanner/frontmatter/path-guard/toggles (`skills`), Rewind UI (`rewind`), embedded browser UI/bridge/history/stealth/screenshot, MCP/LSP/Skills modals + project trust UI (`integrations-ui`), files, nook lib, Nook v2 poses/animations (`nook-ui`), rich media lib (`rich-media-lib`: image source classification, media SSRF/limits/cache, Mermaid config/LRU, extension gating) and rich media UI (`rich-media`: remote/local/data images, blocked/error states, assistant image block, Mermaid valid/invalid/streaming deferral/Copy/Expand, lightboxes), Swarm display names (`swarm-names`: 100 adjectives × 100 names, uniqueness, seeded RNG, avoid/reset, legacy fallback), Swarm Mode×Delegation contract (`swarm-contract`: 6 combinations, tool guards, runtime_state default-orchestrator contract, tools_catalog, toolsBefore; `swarm-runtime` also checks briefWarnings, structured finalReport/reportWarnings, displayName persistence/history fallback), Swarm soft-timeout protocol (`swarm-runtime`: real child PARTIAL, timeout event, detached stream, provisional `/group`, extend, repeat timeout, recall partial; `swarm-extension`: mock timeout + swarm_control status/extend/steer/recall/cancel) and real parent→SwarmRuntime→child Pi delegation (`swarm-delegation`: subagent, DAG parallel+dependsOn, Sole control, Ask/Plan+Swarm, Mission Control, Nook pose, soft-timeout awaiting_decision + Needs decision + Recall partial, leftover cleanup), plus block-reveal streaming for answers and reasoning (`stream-lib` unit: splitter, HAST word spans, shared 500ms block fade, plain reasoning segmenter; `streaming-ui` ui: ~100ms accumulated blocks, whole-block fade, old blocks settle, reasoning cadence/fade, final settle with zero wrappers, caret/scroll/console), plus Frame foundation (`frame-lib` unit: keymap parity + fuzzy command matching; `frame-ui` ui: Session Strip plan/step/attention chips, no TitleBar workspace duplicate, shortcut modal rows, modal ARIA/focus trap/focus restore/back-stack, 1024×600 layout), Flight Recorder (`flight-recorder` unit: path guard, active-branch timeline, checkpoint causal join, lazy details, filters, cursor pagination, incremental append, 2KB/32KB caps; `flight-recorder-ui` ui: Ctrl+7 modal, timeline/filter tabs, detail + linked checkpoint, Open in Rewind, Jump to message, keyboard nav), Recall 2 (`recall-indexer`: schema v2 + auto-rebuild, structured kind/tool/checkpoint/custom fields, filters, offset pagination, redaction + JSON/Markdown export; `recall` ui: abandoned-branch results, workspace/chat/role/kind filters, Load more, export) Rewind 2 (`checkpoints` unit: pair diff + reverse, cross-repo rejection, per-file restore validation, safety snapshot restored-from metadata; `rewind` ui: Prev/Next step-through, compare A↔B, per-file selection and restore), Mission Control 2.0 / Nook Office (`swarm-events` unit: group merge regression, swarm event timeline/dedupe/cap, DAG graph layers/edges/cycles, office status→zone/pose mapping, per-file diff parser incl. binary/new/deleted, incremental transcript reader with caps/path guards/symlink; `mission-control-ui` ui: Session Strip Office peek, Office scene with awaiting Nook at the board / completed Nooks asleep in bed reusing the 13-pose NookFigure, live-only animations, Board DAG layers/edges/awaiting, attention bar, drawer Brief/Chat/Report/Events with full child JSONL transcript + live tail + structured final report + Extend/Steer/Recall actions, chat ToolCard links/actions, 1024×600 layout, console errors 0), and Command Deck + Workbench (`command-deck-lib` unit: registry, prefix parsing, dynamic labels, ranked fuzzy matching, recents storage; `command-deck` ui: Ctrl+K deck, `>git` action → Git modal, `@file` → Workbench Files deep link, `#fact` → embedded Memory fact, free-text → Recall query, recents persistence, focus restore, 1024×600, console errors 0; `workbench-ui` ui: chat tool-card file deep link, lazy Overview/Files/Changes/Diagnostics/Memory/History tabs, file filter/preview, embedded GitPanel/MemoryPanel, active-branch history slice, focus trap, 1024×600, command deck launch, console errors 0; `recall` also covers persisted filters/workspace scope and clearing scope).

## Add a case

1. Create `evals/cases/<name>.mjs`. Import helpers from `../lib/index.mjs`; use `makeTempEnv()` and `launchElectron()` for UI cases, and `startMockProvider()` + `writeMockModelFiles()` + `writeSessionFixture()` for an isolated workspace/session.
2. Always clean up in `finally`: `app?.stop()`, `mock?.server?.closeAllConnections?.(); await mock?.close()`, `temp.cleanup()`. Use `artifactPath("name.png")` for screenshots.
3. Exit 0 on success and 1 on failure (`createReporter(...).finish(); process.exit(process.exitCode || 0)` at the end of `finally` — open keep-alive/SSE sockets from a slow mock stream otherwise keep Node alive after the last assertion and the runner waits for the timeout).
4. Register the case in `manifest.mjs` with its suite and timeout.

## Live delegation eval

`npm run eval:delegation` (`scripts/delegation-eval.mjs`) is a separate, opt-in evaluation that uses your real provider/model. It copies `auth.json`, `models.json` and `models-store.json` into an isolated temp agent dir (`0600` in temp; your profile/sessions/workspace are untouched), launches isolated Electron windows and runs 5 scenarios × 2 runs by default: `parallel-research`, `independent-review`, `parallel-implementation` (positives) and `trivial`, `sole-control` (negatives). It records whether the agent actually spawned child Pi subagents, attempted delegation, tool sequence, children, tokens/cost and an outcome check, then writes `evals/reports/delegation-<label>-<timestamp>.json|.md`. Thresholds: positive delegation rate ≥60%, negative delegation rate 0%, all outcome checks must pass; exit code 1 otherwise. Useful flags/env: `--runs N`, `--scenario <id>`, `--label <name>`, `DELEGATION_EVAL_MODEL`, `DELEGATION_EVAL_PROVIDER`, `DELEGATION_EVAL_THINKING`, `DELEGATION_EVAL_AGENT_DIR`, `DELEGATION_EVAL_TIMEOUT_MS`, `DELEGATION_EVAL_POSITIVE_THRESHOLD`, `DELEGATION_EVAL_KEEP=1`.

## Perf gate

`npm run perf:smoke` is separate from `evals/run.mjs` because it measures idle CPU, streaming frames, typing and scroll under strict thresholds. It isolates the app and now supports a diagnostic retry on external system load (`PERF_ATTEMPTS`, default 2, fresh isolated profile, thresholds unchanged) and logs load average + top CPU processes when a check fails. `PERF_KEEP=1` keeps the temp dir; `PERF_SMOKE_REPORT=<path>` writes the JSON report.

## CI

`.github/workflows/evals.yml` runs `typecheck`, `build`, `eval:unit`, `rpc-smoke` and `perf:smoke` under `xvfb-run`, and uploads `evals/reports` as artifacts.
