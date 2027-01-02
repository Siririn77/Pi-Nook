# Release operations

## Artifacts

Pi Nook is packaged with electron-builder (`electron-builder.yml`):

| Platform | Targets | Notes |
| --- | --- | --- |
| Linux | AppImage, deb | AppImage is portable; deb installs a `.desktop` entry |
| Windows | NSIS installer (x64/arm64), zip portable | per-user install, no admin required |
| macOS | dmg, zip (x64/arm64) | hardened runtime; signed/notarized only when secrets are configured |

Packaging note: root `package.json` is intentionally **not** listed in `extraResources` — electron-builder excludes every `extraResources` source path from app files, which removes `package.json` from `app.asar` and fails the packaged sanity check. The `afterPack` hook `scripts/after-pack.cjs` copies `package.json` into packaged `resources/` for the `nook` CLI version instead.

Local builds:

```bash
npm run dist:linux    # Linux AppImage + deb
npm run dist:win      # Windows NSIS + zip (on Windows, or cross-build where supported)
npm run dist:mac      # macOS dmg + zip (on macOS)
```

CI (`.github/workflows/release.yml`) builds on `ubuntu-latest`, `windows-latest` and `macos-latest` and creates a **draft** GitHub Release on tags `v*`. The `publish` job waits for all three platform builds, copies every payload artifact (ignoring any per-job `SHA256SUMS-*.txt` files) into `release/`, generates one `SHA256SUMS.txt` covering all platforms, and attaches all builds plus the checksum file in a single draft release. The release body is extracted from `CHANGELOG.md` by `scripts/release-notes.mjs` (`node scripts/release-notes.mjs 0.5.0`); it falls back to a short note pointing at `CHANGELOG.md` when a section is missing. macOS zip artifacts use the `Pi-Nook-<version>-mac-<arch>.zip` name so they never collide with Windows `Pi-Nook-<version>-x64.zip` in the merged release directory. Manual `workflow_dispatch` runs are build-only/dry-run by default (`dry_run: true`) and do not publish a release. If any duplicate artifact basename appears, the collect step fails loudly instead of overwriting files.

## Release checklist

1. Bump the version in `package.json` and `package-lock.json` (root + `packages[""]`): feature releases bump minor (e.g. `0.5.0`), intermediate commits bump patch. Update `CHANGELOG.md`, `README.md`, `ROADMAP.md` and the release-relevant docs; verify no new hard dependencies were added, no STT binaries/models are bundled (TinyASR and whisper.cpp remain optional user-installed local runtime/models), and keep `THIRD_PARTY_NOTICES.md` truthful.
2. Run `npx tsc --noEmit`, `npm run build`, `npm run eval:unit`, the runtime case, `git diff --check` and `PI_NOOK_SMOKE_CLEAN=1 npm run smoke:rpc`. For v0.5.0 the current manifest holds **134 cases** (84 unit, 1 runtime, 49 UI; includes `design-tokens` and `ui-consistency`); audit `evals/manifest.mjs` for unregistered/missing/duplicate case names before the release run.
3. Run UI evals (`PI_NOOK_EVAL_HEADLESS=1 npm run eval:ui`; use a unique `PI_NOOK_EVAL_CDP_PORT`, e.g. `9686`, and never broad-`pkill`/`killall`; verify `browser` and `rich-media` on a visible display) and `npm run perf:smoke`. Headless `browser` screenshot is fixed in #14 (native rect `capturePage` + CDP fallback; full UI 49/49 headless); real desktop capture/TinyASR/microphone still need a visible desktop. v0.5.0 release verification results: `npx tsc --noEmit`, `npm run build` and `git diff --check` passed; full unit suite **76/76**, runtime **1/1**, full UI suite **44/45** (`browser` failed only on the known offscreen Chromium screenshot/compositing limitation; `rich-media` and all v0.5.0 UI cases passed), `PI_NOOK_SMOKE_CLEAN=1 npm run smoke:rpc` exit 0, `node bin/nook.mjs --version` → `0.5.0` and `--help` exit 0; manifest audit clean (122 = 76/1/45; current after the Next Action removal follow-up: 123 = 76/1/46, 2050-key parity; after the provider-token/skills/drafts/TinyASR/tool-collapse follow-ups: 126 = 78/1/47; after the sidebar-quick-actions/compaction-modal/read-only-Ask-Plan-Swarm/GitHub-updater follow-ups: **129 = 79/1/49**; after the data-integrity/recovery follow-up: **131 = 81/1/49**; after the design homogenization follow-ups #10–#13: **133 = 83/1/49** with `design-tokens`/`ui-consistency` gates; after the #14 flaky/CI/coverage cleanup: **134 = 84/1/49** with `release-tooling`, headless `browser` pass and CI `ui-smoke`/annotations; CI perf uses `PERF_PROFILE=ci-xvfb`, local `perf:smoke` remains strict); no eval leftovers, user app untouched. Follow-up verification (provider token/built-in skills/drafts/TinyASR one-click/tool collapse): `npx tsc --noEmit`, `npm run build`, `git diff --check` pass; full unit **78/78**, runtime **1/1**, full UI **46/47** (only `browser` known offscreen failure), `PI_NOOK_SMOKE_CLEAN=1 npm run smoke:rpc` exit 0, `DISPLAY=:0 npm run perf:smoke` pass; manifest **126 = 78/1/47**. Preserve the no-broad-pkill rule (never `pkill`/`killall` user Electron; target only eval temp profile/CDP port processes if cleanup is ever needed).
4. `npm run eval:modes:real` (live LLM mode-awareness/Sole/Swarm gate; opt-in, uses local credentials, never prints them).
5. Build packages; run `npm run packaged:e2e` for the current OS. The script writes `release/SHA256SUMS.txt` and launches the Linux AppImage headless against a throwaway profile to verify the real packaged renderer.
6. Push a tag `vX.Y.Z`; wait for the Release workflow (the `publish` job requires Linux, Windows and macOS builds); review the **draft** release (body generated from `CHANGELOG.md` via `scripts/release-notes.mjs`), download every platform artifact and verify `SHA256SUMS.txt` on each target OS; only then publish.
7. Post-release smoke: install from each artifact on a clean profile and check Doctor.

## Updater release note

The in-app updater (Settings → General → Updates) resolves the **latest published** GitHub Release through `https://api.github.com/repos/Siririn77/Pi-Nook/releases/latest`, selects the matching artifact from that release's assets and downloads it only after an explicit user click. A **draft** release is invisible to unauthenticated clients (`404`, surfaced as `E_NO_RELEASE`), so the updater cannot offer an update until the draft `vX.Y.Z` release is published in GitHub Releases. Publishing requires the merge/publish job to have uploaded Linux AppImage/deb/rpm, Windows NSIS/zip, macOS zip/dmg and the combined `SHA256SUMS.txt`. The updater verifies the downloaded asset against `SHA256SUMS.txt` and fails closed (`E_CHECKSUM_MISSING`/`E_CHECKSUM_MISMATCH`) if the checksum asset or a matching line is missing; keep the generated `SHA256SUMS.txt` attached to every published release. Automatic in-place install is supported for Linux AppImage, Windows NSIS `.exe` and macOS `.zip`; deb/rpm, Windows zip, macOS `.dmg`, non-writable installs, App Translocation paths and dev builds fall back to opening the GitHub release page. Artifacts are unsigned unless signing secrets are configured, so OS signature warnings remain expected; checksum verification is the integrity gate. Cross-platform install paths are covered by injectable unit tests and UI state tests; final in-place replacement on each OS requires a packaged release smoke test on that OS.

Follow-up verification (runtime/session, provider/prompt & compaction): `npx tsc --noEmit`, `npm run build`, `git diff --check` pass; full unit **81/81** (`store-integrity` 69 checks, `permissions` 198, `plugins-backend` 279, `providers`/`nook-config`/`doctor`, `flight-recorder`/`swarm-events`/`swarm-apply`/`stage`/`chronicle`, `prompt-lib`/`context-breakdown`/`compaction-settings` updates); targeted UI `compaction-settings`/`context-breakdown-ui`/`sidebar-compaction-ui`/`rewind`/`provider-doctor-ui`/`permission-prompt-ui`/`mode-dropdowns`/`settings-ui` pass; `PI_NOOK_SMOKE_CLEAN=1 npm run smoke:rpc` exit 0; manifest **131 = 81/1/49**. External Pi note: `PI_NOOK_EXTERNAL_PI=1` now fails closed unless `PI_NOOK_ALLOW_UNSAFE_EXTERNAL_PI=1` is explicitly set; embedded runtime is the supported safety-preserving path.

Follow-up verification (data integrity/recovery): full unit **81/81** (`store-integrity` 48 checks, `recovery` 113 checks), targeted UI `secrets-vault-ui`/`access-vault-ui`/`profiles-ui`/`settings-ui` pass, `smoke:rpc` exit 0; manifest **131 = 81/1/49**.

Follow-up verification (sidebar quick actions, compaction modal, read-only Ask/Plan Swarm, GitHub updater): `npx tsc --noEmit`, `npm run build` and `git diff --check` pass; full unit **79/79** (`updater-spec`, `swarm-contract`, `swarm-extension`, `swarm-runtime`, `plan-extension`, `runtime-state`, `permissions`, `prompt-lib`, `compaction-settings`, `i18n` 2080 keys, `visual-context`, `help-content`, `theme-coverage`, `native-controls`), runtime **1/1** (`swarm-runtime`), full UI **48/49** (known offscreen `browser` limitation; `sidebar-compaction-ui`, `updater-ui`, `mode-dropdowns`, `swarm-delegation` pass), `PI_NOOK_SMOKE_CLEAN=1 npm run smoke:rpc` exit 0, `DISPLAY=:0 npm run perf:smoke` pass; manifest **129 = 79/1/49**; 12 locales at **2080-key** parity.

## Signing and notarization

Without secrets, builds are unsigned and OS warnings are expected — this is documented honestly, never hidden. To sign:

- **macOS**: set repository secrets `MAC_CSC_LINK`, `MAC_CSC_KEY_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`; electron-builder uses hardened runtime and notarizes when credentials are present.
- **Windows**: set `WIN_CSC_LINK`, `WIN_CSC_KEY_PASSWORD` for an Authenticode certificate.
- **Linux**: AppImage/deb are not code-signed; verify `SHA256SUMS.txt`.

No secrets are ever printed in logs or exported in issue templates.

## Versioning

Intermediate commits bump the patch version; feature releases bump minor (`0.4.x` → `0.5.0`). Tags are annotated `vX.Y.Z`. Keep `package.json` and both `package-lock.json` root/package version fields in sync. `node bin/nook.mjs --version` must print the package version.
