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

CI (`.github/workflows/release.yml`) builds on ubuntu-latest, windows-latest, macos-14 and macos-13 and creates a **draft** GitHub Release on tags `v*`. It also works via `workflow_dispatch` dry-run.

## Release checklist

1. Bump the version in `package.json` and `package-lock.json` (root + `packages[""]`): feature releases bump minor (e.g. `0.4.0`), intermediate commits bump patch. Update `CHANGELOG.md`, `README.md`, `ROADMAP.md` and the release-relevant docs; verify no new hard dependencies were added and keep `THIRD_PARTY_NOTICES.md` truthful.
2. Run `npx tsc --noEmit`, `npm run build`, `npm run eval:unit`, the runtime case, `git diff --check` and `PI_NOOK_SMOKE_CLEAN=1 npm run smoke:rpc`. For v0.4.0 the manifest holds 94 cases (57 unit, 1 runtime, 36 UI); audit `evals/manifest.mjs` for unregistered/missing/duplicate case names before the release run.
3. Run UI evals (`PI_NOOK_EVAL_HEADLESS=1 npm run eval:ui`; use a unique `PI_NOOK_EVAL_CDP_PORT`, e.g. `9648`, and never broad-`pkill`/`killall`; verify `browser` and `rich-media` on a visible display) and `npm run perf:smoke`. Known headless limitation: `browser` and `rich-media` may time out in offscreen mode due to compositor/lazy media. v0.4.0 fixed the pre-existing `swarm-ui` worktree failure: `isSensitivePath()` allows `<agentDir>/swarm/worktrees` while keeping the rest of `agentDir` protected; full UI run is 35/36 (`browser` offscreen limitation only).
4. `npm run eval:modes:real` (live LLM mode-awareness/Sole/Swarm gate; opt-in, uses local credentials, never prints them).
5. Build packages; run `npm run packaged:e2e` for the current OS. The script writes `release/SHA256SUMS.txt` and launches the Linux AppImage headless against a throwaway profile to verify the real packaged renderer.
6. Push a tag `vX.Y.Z`; wait for the Release workflow; download the **draft** release artifacts and verify checksums on each target OS; only then publish.
7. Post-release smoke: install from each artifact on a clean profile and check Doctor.

## Signing and notarization

Without secrets, builds are unsigned and OS warnings are expected — this is documented honestly, never hidden. To sign:

- **macOS**: set repository secrets `MAC_CSC_LINK`, `MAC_CSC_KEY_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`; electron-builder uses hardened runtime and notarizes when credentials are present.
- **Windows**: set `WIN_CSC_LINK`, `WIN_CSC_KEY_PASSWORD` for an Authenticode certificate.
- **Linux**: AppImage/deb are not code-signed; verify `SHA256SUMS.txt`.

No secrets are ever printed in logs or exported in issue templates.

## Versioning

Intermediate commits bump the patch version; feature releases bump minor (`0.3.x` → `0.4.0`). Tags are annotated `vX.Y.Z`. Keep `package.json` and both `package-lock.json` root/package version fields in sync.
