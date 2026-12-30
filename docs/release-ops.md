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

1. Bump the patch version in `package.json` and `package-lock.json`, update `README.md`/`ROADMAP.md`.
2. `npm run typecheck && npm run build && npm run eval:unit && PI_NOOK_SMOKE_CLEAN=1 npm run smoke:rpc`.
3. Run UI evals (`PI_NOOK_EVAL_HEADLESS=1 npm run eval:ui`; verify `browser` and `rich-media` on a visible display) and `npm run perf:smoke`.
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

Every commit bumps the patch version; feature phases may use a minor version. Tags are annotated `vX.Y.Z`.
