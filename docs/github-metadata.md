# GitHub repository metadata

Copy-paste values for the GitHub repository page. Remote metadata was **not** changed from this environment because neither the `gh` CLI nor a GitHub token is available; apply these in the GitHub web UI (or with an authenticated `gh` client).

## About

**Description** (142 characters, ≤160 limit):

```text
Local-first desktop harness for the Pi AI coding agent — Electron, React, TypeScript. Proactive workspace, Ask/Plan/Build, Swarm, local voice.
```

**Homepage:**

```text
https://github.com/Siririn77/Pi-Nook#readme
```

**Topics** (20, GitHub maximum; all lowercase, hyphenated, ≤50 characters):

```text
ai-agent
coding-agent
ai-coding-assistant
desktop-app
electron
react
typescript
pi-agent
llm
mcp
local-first
privacy
developer-tools
linux
windows
macos
open-source
agentic-ide
speech-to-text
cli
```

Paste as comma- or space-separated topics in **Settings → General → Topics**, or run with an authenticated `gh` CLI:

```bash
gh repo edit Siririn77/Pi-Nook \
  --description "Local-first desktop harness for the Pi AI coding agent — Electron, React, TypeScript. Proactive workspace, Ask/Plan/Build, Swarm, local voice." \
  --homepage "https://github.com/Siririn77/Pi-Nook#readme" \
  --add-topic ai-agent,coding-agent,ai-coding-assistant,desktop-app,electron,react,typescript,pi-agent,llm,mcp,local-first,privacy,developer-tools,linux,windows,macos,open-source,agentic-ide,speech-to-text,cli
```

## Social preview

GitHub exposes social preview upload only through the repository settings UI (not the REST API). The prepared image is tracked at [`docs/social-preview.png`](social-preview.png): **1280 × 640 PNG** (Nocturne palette, π-shaped elephant logo, Pi Nook wordmark and tagline, feature chips and Spotlight screenshot).

1. Open `https://github.com/Siririn77/Pi-Nook` → **Settings**.
2. Under **General → Social preview**, click **Upload an image…** and choose `docs/social-preview.png`.
3. Save; GitHub stores the image as the repository's Open Graph/Twitter card preview.

## Release page hygiene

- Releases are created as **draft** by `.github/workflows/release.yml` when a `v*` tag is pushed; review downloaded artifacts and checksums before publishing.
- The draft body is generated from `CHANGELOG.md` by `node scripts/release-notes.mjs <version>` (for v0.5.0: `node scripts/release-notes.mjs 0.5.0`).
- `workflow_dispatch` runs are build-only/dry-run by default (`dry_run` input `true`) and do not publish a release.

## README assets

- Logo: `docs/logo.svg` (vector) and `build/icon.png` (1024 × 1024 app icon); `build/icon.svg` mirrors the vector
- Hero and gallery screenshots: `docs/screenshots/*.png`
- Social preview: `docs/social-preview.png`

All README links and images are local paths or stable external links; no GitHub API tokens or credentials are stored in this document.
