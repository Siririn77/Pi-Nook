# Release operations

## Artifacts

Pi Nook is packaged with electron-builder (`electron-builder.yml`):

| Platform | Targets | Notes |
| --- | --- | --- |
| Linux | AppImage, deb | AppImage is portable; deb installs a `.desktop` entry |
| Windows | NSIS installer (x64/arm64), zip portable | per-user install, no admin required |
| macOS | dmg, zip (x64/arm64) | hardened runtime; signed/notarized only when secrets are configured |

Local builds:

```bash
npm run dist:linux    # Linux AppImage + deb
npm run dist:win      # Windows NSIS + zip (on Windows, or cross-build where supported)
npm run dist:mac      # macOS dmg + zip (on macOS)
```

CI (`.github/workflows/release.yml`) builds on `ubuntu-latest`, `windows-latest` and `macos-latest` and creates a **draft** GitHub Release on tags `v*`. The `publish` job waits for all three platform builds, copies every payload artifact (ignoring any per-job `SHA256SUMS-*.txt` files) into `release/`, generates one `SHA256SUMS.txt` covering all platforms, and attaches all builds plus the checksum file in a single draft release. The release body is extracted from `CHANGELOG.md` by `scripts/release-notes.mjs` (`node scripts/release-notes.mjs 0.5.0`); it falls back to a short note pointing at `CHANGELOG.md` when a section is missing. macOS zip artifacts use the `Pi-Nook-<version>-mac-<arch>.zip` name so they never collide with Windows `Pi-Nook-<version>-x64.zip` in the merged release directory. Manual `workflow_dispatch` runs are build-only/dry-run by default (`dry_run: true`) and do not publish a release. If any duplicate artifact basename appears, the collect step fails loudly instead of overwriting files.

## Release checklist

1. Bump the version in `package.json` and `package-lock.json` (root + `packages[""]`): feature releases bump minor (e.g. `0.5.0`), intermediate commits bump patch. Update `CHANGELOG.md`, `README.md`, `ROADMAP.md` and the release-relevant docs; verify no new hard dependencies were added, no STT binaries/models are bundled (TinyASR and whisper.cpp remain optional user-installed local runtime/models), and keep `THIRD_PARTY_NOTICES.md` truthful.
2. Run `npx tsc --noEmit`, `npm run build`, `npm run eval:unit`, the runtime case, `git diff --check` and `PI_NOOK_SMOKE_CLEAN=1 npm run smoke:rpc`. For v0.5.0 the current manifest holds **126 cases** (78 unit, 1 runtime, 47 UI); audit `evals/manifest.mjs` for unregistered/missing/duplicate case names before the release run.
3. Run UI evals (`PI_NOOK_EVAL_HEADLESS=1 npm run eval:ui`; use a unique `PI_NOOK_EVAL_CDP_PORT`, e.g. `9686`, and never broad-`pkill`/`killall`; verify `browser` and `rich-media` on a visible display) and `npm run perf:smoke`. Known headless limitation: `browser` may time out in offscreen mode due to Chromium screenshot/compositing (in the v0.5.0 run only `browser` failed on the screenshot PNG payload; `rich-media` passed; verify both on a visible display when touching browser/media code). v0.5.0 release verification results: `npx tsc --noEmit`, `npm run build` and `git diff --check` passed; full unit suite **76/76**, runtime **1/1**, full UI suite **44/45** (`browser` failed only on the known offscreen Chromium screenshot/compositing limitation; `rich-media` and all v0.5.0 UI cases passed), `PI_NOOK_SMOKE_CLEAN=1 npm run smoke:rpc` exit 0, `node bin/nook.mjs --version` → `0.5.0` and `--help` exit 0; manifest audit clean (122 = 76/1/45; current after the Next Action removal follow-up: 123 = 76/1/46, 2050-key parity; after the provider-token/skills/drafts/TinyASR/tool-collapse follow-ups: 126 = 78/1/47); no eval leftovers, user app untouched. Follow-up verification (provider token/built-in skills/drafts/TinyASR one-click/tool collapse): `npx tsc --noEmit`, `npm run build`, `git diff --check` pass; full unit **78/78**, runtime **1/1**, full UI **46/47** (only `browser` known offscreen failure), `PI_NOOK_SMOKE_CLEAN=1 npm run smoke:rpc` exit 0, `DISPLAY=:0 npm run perf:smoke` pass; manifest **126 = 78/1/47**. Preserve the no-broad-pkill rule (never `pkill`/`killall` user Electron; target only eval temp profile/CDP port processes if cleanup is ever needed).
4. `npm run eval:modes:real` (live LLM mode-awareness/Sole/Swarm gate; opt-in, uses local credentials, never prints them).
5. Build packages; run `npm run packaged:e2e` for the current OS. The script writes `release/SHA256SUMS.txt` and launches the Linux AppImage headless against a throwaway profile to verify the real packaged renderer.
6. Push a tag `vX.Y.Z`; wait for the Release workflow (the `publish` job requires Linux, Windows and macOS builds); review the **draft** release (body generated from `CHANGELOG.md` via `scripts/release-notes.mjs`), download every platform artifact and verify `SHA256SUMS.txt` on each target OS; only then publish.
7. Post-release smoke: install from each artifact on a clean profile and check Doctor.

## Signing and notarization

Without secrets, builds are unsigned and OS warnings are expected — this is documented honestly, never hidden. To sign:

- **macOS**: set repository secrets `MAC_CSC_LINK`, `MAC_CSC_KEY_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`; electron-builder uses hardened runtime and notarizes when credentials are present.
- **Windows**: set `WIN_CSC_LINK`, `WIN_CSC_KEY_PASSWORD` for an Authenticode certificate.
- **Linux**: AppImage/deb are not code-signed; verify `SHA256SUMS.txt`.

No secrets are ever printed in logs or exported in issue templates.

## Versioning

Intermediate commits bump the patch version; feature releases bump minor (`0.4.x` → `0.5.0`). Tags are annotated `vX.Y.Z`. Keep `package.json` and both `package-lock.json` root/package version fields in sync. `node bin/nook.mjs --version` must print the package version.
