# Code signing policy

Pi Nook publishes its build artifacts on [GitHub Releases](https://github.com/Siririn77/Pi-Nook/releases).

## Windows — SignPath Foundation (application pending)

The Windows installer (`Pi-Nook-<version>-x64.exe`, NSIS) is being submitted to the [SignPath Foundation](https://signpath.org/) free code signing program for open source. If approved, every future release will state:

> Free code signing provided by [SignPath.io](https://about.signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).

What is signed: only the Windows NSIS installer built by the public GitHub Actions workflow [`.github/workflows/release.yml`](../.github/workflows/release.yml) from this repository on a GitHub-hosted runner. Every signing request is explicitly approved by the maintainer before a release is signed; the private key never leaves SignPath's HSM.

Until the application is approved, Windows builds are unsigned like macOS and Linux builds — see [Unsigned builds](https://github.com/Siririn77/Pi-Nook#quick-start) for the OS prompts and how to confirm, and verify every download against `SHA256SUMS.txt`.

## macOS and Linux

macOS artifacts (`dmg`, `zip`) are not signed or notarized, and Linux artifacts (`AppImage`, `deb`, `rpm`) are not code-signed. Verify downloads against `SHA256SUMS.txt`. Windows Authenticode signing with a maintainer certificate (`WIN_CSC_LINK`, `WIN_CSC_KEY_PASSWORD`) is wired into electron-builder and takes over automatically if such a certificate is ever provided.

## Build and signing process

- Sources: this repository, `main` branch, tag `vX.Y.Z`.
- Build: `.github/workflows/release.yml` — `build-linux`, `build-windows`, `build-macos`, `publish`; GitHub-hosted runners only.
- Signing (Windows, after approval): the unsigned x64/arm64 installers are uploaded as the workflow artifact `pi-nook-windows`, submitted to SignPath with `signpath/github-action-submit-signing-request`, approved by the maintainer in SignPath, and the signed installer is what the release publishes. `SHA256SUMS.txt` is regenerated after signing.

## Team roles (single-maintainer project)

- **Authors** (commit access, can change the repository without additional review): [@Siririn77](https://github.com/Siririn77)
- **Reviewers** (every change by non-committers, e.g. pull requests, is reviewed by a team member before merge): [@Siririn77](https://github.com/Siririn77)
- **Approvers** (each signing request must be approved by a trusted team member before a release is signed): [@Siririn77](https://github.com/Siririn77)

## Privacy policy

This program will not transfer any information to other networked systems unless specifically requested by the user or the person installing or operating it. Details: [docs/security.md](security.md) and [Local-first and privacy](https://github.com/Siririn77/Pi-Nook#local-first-and-privacy).

## Verification

- `SHA256SUMS.txt` on every release lists every artifact.
- After Windows signing is enabled: `Get-AuthenticodeSignature .\Pi-Nook-<version>-x64.exe` shows a signer whose subject contains `SignPath Foundation`.
