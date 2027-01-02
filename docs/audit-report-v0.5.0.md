# Pi Nook v0.5.0 — pre-release audit report

Status: **complete** — release gate green on the final commit; verification matrix below.
Release: **v0.5.0 «Nook Proactive»**. Audit ran against `5ee2066` (post prompt-cache fix) and landed in
batches from `36ac549` through the final release-gate commit. Every batch was committed and pushed
independently; findings were fixed in P0 → P1 → P2 → design batches with tests, reviewer passes and
residual corrections.

## Scope and method

The audit covered the full product surface in 16 steps:

| # | Area | Result / primary commit |
| --- | --- | --- |
| 1 | Baseline & safety net | `5ee2066` baseline captured |
| 2 | P0 security, privacy & secrets | `36ac549` |
| 3 | P0 data integrity & recovery | `fdf78d4` |
| 4 | P1 runtime, sessions, providers, prompt/cache, compaction | `e3e1af4` |
| 5 | P1 modes, delegation, permissions & tools matrix | `1cfc0ba` |
| 6 | P1 persistence, profiles, config, backup & migrations | `c878f3f` |
| 7 | P1 UI/UX, accessibility, i18n & themes | `23df02b` |
| 8 | P1 integrations & platform | `dc7b962` |
| 9 | P1 performance & resources | `f380014` |
| 10 | Design inventory & token map | `dc8f787` |
| 11 | Normalize tokens & primitives | `779b599` |
| 12 | Normalize components & screens | `73deed6` |
| 13 | Design QA & enforcement gates | `fdc1652` |
| 14 | Flaky tests, CI & coverage | `fcc7a9b` → `a388d1c` |
| 15 | Final release gate, audit report & publish | this report |
| 16 | Header version status + Update button | `54981b7` |

Method per batch: read-only audit swarm → findings report with severity, `file:line`, repro,
expected/actual and evidence → scoped implementation → independent read-only review → residual fix
round → typecheck/build/unit/runtime/targeted UI/smoke/perf verification → docs sync → commit + push.
Design steps #10–#13 additionally added permanent enforcement gates (`design-tokens`,
`ui-consistency`) and a stable DOM/contract registry. Secrets were never read, printed, copied or
stored; the user's running Pi Nook instance was never killed with broad process commands.

## Key findings fixed

### P0 security, privacy and data integrity

- Bash permission policy: nested command substitutions/backticks inside double quotes are parsed and
  fail closed; sensitive-path globs/brace patterns and truncated inputs fail closed.
- Secrets never cross renderer/IPC/log boundaries: write-only vault contracts, `vault.set` metadata-only
  agent surface (`env:true` forbidden), recursive input sanitization and shared UI secret redaction.
- Store persistence hardened via `electron/safe-json-store.ts`: corrupt/oversized quarantine backups,
  atomic temp+fsync+rename writes, strict readers, locked cross-process updates, memory DB
  permissions/fsync, backup cross-vault atomicity and rollback.
- Stale cross-process store locks now recover safely: a fresh lock is broken immediately when its
  owner PID is dead (`ESRCH`; live owners are never stolen) and aged ownerless locks recover after a
  2 s grace; timeout errors include owner diagnostics (`store-integrity` 90 checks).
- Backup import strips `env:true` while preserving secret values; trusted app clipboard copy is
  allowlisted while other non-media web permissions stay denied.

### P1 runtime, persistence and integrations

- External Pi requires explicit `PI_NOOK_ALLOW_UNSAFE_EXTERNAL_PI=1`; project `.pi/extensions` cannot
  suppress bundled safety extensions; permission session IDs are per-RPC.
- Providers: model metadata/maxTokens, `validateModel`, envVar presets, `$MISSING` handling, override
  clearing, strict `models.json` shape. Compaction is blocked while busy, cancelable via Stop/Esc,
  hydrates `isCompacting` and waits for fresh context stats. Fork/clone rekeys the RPC in place.
- Profiles/config: suffix-safe bounded import IDs, symlink/reserved-name validation, profile-local
  auth snapshot write-through, startup seeding/quarantine for corrupt/BOM/oversized stores, serialized
  profile mutations, quiesced active-profile deletion, backup validator parity (4 MB cap).
- Integrations: single `config-root.ts` resolver (`PI_NOOK_CONFIG_DIR` > XDG > `~/.config/pi-nook`;
  literal `"undefined"` ignored; custom agent dirs never redirect stores or chmod parents); trust-aware
  LSP command resolution + fingerprint reuse; MCP runtime parity for trusted project overrides;
  browser SSRF validation across navigation/window-open/agent paths; remote master gating, adapter
  state `0600`, non-mutating `test()`, WeCom replay/freshness; plugin save-time extension-code
  confirmation.
- Platform/updater: single-flight updater lock/state, atomic AppImage swap/backup, Windows STT/terminal
  handling, macOS menus, detached IDE controls, display-bounds clamping, profile rollback with stale
  RPC cleanup and awaited LSP shutdown.

### UI/UX, accessibility, i18n, themes and performance

- Dialog/overlay z-order, Escape semantics, alertdialog focus on Cancel, modal focus layers/retries,
  IME `isComposingEvent` contract, session rename contract (active RPC vs inactive IPC).
- Theme contrast inks, style glow/backdrop attributes, preview profile binding, `color-scheme`,
  canonical semantic tokens/legacy aliases (stored keys unchanged), shared primitives and CSS
  tokenization (`--shadow-ink`, `color-mix` Nook fills, `--z-*`); `signature.css` untouched.
- Performance: bounded checkpoint cache with revision invalidation, bounded quit cleanup, LSP session
  eviction, stat-validated verbose-log caches, bounded RPC buffers, flight-recorder cache
  invalidation, streaming Markdown single-parse refs, IDE interim debounce and Nook pose bounds.

### Packaging release blocker (found in #15)

`electron-builder.yml` listed root `package.json` under `extraResources`; electron-builder 26 excludes
every `extraResources` source path from app files, so `package.json` disappeared from `app.asar` and
`electron-builder` failed its packaged sanity check (`dist:linux` and `packaged:e2e` broken). Fixed by
removing that entry and adding `afterPack: scripts/after-pack.cjs`, which copies `package.json` into
packaged `resources/` for the packaged `nook` CLI version. `release-tooling` pins this contract.
`npm run dist:linux` and `npm run packaged:e2e` (AppImage launch + CLI `--version` + MCP initialize)
now pass.

### Test/CI hardening

- Headless `browser` screenshot: native rect `capturePage` with PNG/IHDR validation then bounded
  clipped/no-clip CDP fallback; full 8-byte PNG signature + IHDR assertions; menu-focus/history waits.
- Eval harness: fail-fast CDP connect, per-case PID registry targeted cleanup (never broad
  pkill/killall), idempotent stop + process-group sweep, `reloadAndWaitReady`, free ports on
  sequential relaunches, combined failure tails, `sanitizedEnv` stripping `PI_NOOK_CONFIG_DIR`.
- Perf: dynamic port, single default attempt, watchdog, report-on-error, real ms duration metrics,
  idle-settle sampling, explicit CI-only `PERF_PROFILE=ci-xvfb` budget (local default stays strict).
- CI: least-privilege permissions, concurrency cancellation, step timeouts, runtime evals, independent
  `ui-smoke` job, always-uploaded reports, escaped failure annotations and job summary.
- `release-tooling` unit gate (132 checks) pins manifest integrity, docs count markers, workflow/
  annotation contracts, CI perf profile, packaging hook and harness invariants.
- `flight-recorder` exact-stamp coverage uses deterministic `sessionStampMatches` assertions instead
  of same-millisecond filesystem timing.

## Verification matrix

- `npx tsc --noEmit`: pass
- `npm run build`: pass
- `git diff --check`: clean
- Full unit suite: **84/84** (`evals/reports/2027-01-02T07-49-09-820Z.json`; manifest 134 cases =
  84 unit, 1 runtime, 49 UI)
- Runtime (`swarm-runtime`): **1/1** (`evals/reports/2027-01-02T07-28-28-107Z.json`)
- Full UI headless suite: **49/49** (`evals/reports/2027-01-02T07-39-07-798Z.json`; includes
  headless `browser` and all v0.5.0 UI cases)
- `npm run perf:smoke` (strict default profile): exit 0, `failedChecks: []`, idle CPU 0/0/0.6%,
  0 running animations, `TaskDuration` 454.77ms ≤ 1500, `ScriptDuration` 130.61ms ≤ 800,
  `LayoutCount` 173 ≤ 180, stream p95 16.8ms, autoscroll gap 0
- `PI_NOOK_SMOKE_CLEAN=1 npm run smoke:rpc`: exit 0 (inside `release:gate`)
- `npm run release:gate` (typecheck + build + unit + smoke:rpc + packaged:e2e): exit 0 on final
  source; packaged Linux AppImage (`Pi-Nook-0.5.0-x86_64.AppImage`) launch verified, packaged
  `nook --version` = `0.5.0`, `nook-mcp` initialize verified; `PACKAGED_E2E_OK`
- `npm run dist:linux`: `Pi-Nook-0.5.0-x86_64.AppImage` + `Pi-Nook-0.5.0-amd64.deb` built and
  checksummed in `release/SHA256SUMS.txt`
- `node evals/cases/release-tooling.mjs`: **132** checks pass (pins packaging afterPack hook and
  no-root-package extraResources regression)
- CI on release-gate commits: `evals` and `ui-smoke` jobs green; annotations are the first
  diagnostic for any red run
- Local package artifact smoke is Linux-only; Windows/macOS builds are produced by the Release
  workflow on the `v0.5.0` tag. The draft GitHub Release still requires a manual **Publish** click
  because the GitHub token is stored write-only in the vault with env injection disabled.

## Residual limitations and accepted risks

- **POSIX crash-orphan cleanup** (detached processes after SIGKILL) remains an acknowledged
  architectural gap (P2/P3); eval harness cleans only its own registered PID groups.
- **Windows/macOS packaged smoke and real in-place updater replacement** require their OS or manual
  verification; CI release workflow builds all platforms but local verification covers Linux AppImage.
- **Real desktop capture / microphone / TinyASR model download** require a visible desktop and were
  verified via injectable mocks/local fake binaries; headless picker uses CDP fallback.
- **`npm run eval:modes:real`** is an opt-in live-LLM gate that uses local credentials and is not part
  of the offline release gate.
- **Portaled `ConfirmDialog` theme scope** and legacy `signature.css` CSS-internal fallbacks remain
  documented P3 design notes; `ui-consistency-ui` pixel matrix is intentionally disabled.
- Built artifacts are unsigned unless platform signing secrets are configured; `SHA256SUMS.txt` is the
  integrity gate and the draft release stays invisible to the in-app updater until published.
