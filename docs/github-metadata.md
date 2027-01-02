# GitHub repository metadata

Copy-paste values for the GitHub repository page, updated for **Pi Nook 1.0.0 «Glee» (2027-01-02)**.

**Applied 2027-01-02 via the GitHub REST API** (`PATCH /repos/Siririn77/Pi-Nook` + `PUT …/topics`): description (138 chars), homepage and all 20 topics below are live. **Still manual:** the Social preview upload (GitHub offers it only in the repository settings UI).

## About

**Description** (138 characters, ≤160 limit; includes the release version and «Glee» codename):

```text
Pi Nook 1.0.0 «Glee» — local-first desktop harness for the Pi coding agent: file cards, inline audio, @-mentions, Swarm, IDE, local voice.
```

**Homepage:**

```text
https://github.com/Siririn77/Pi-Nook#readme
```

**Topics** (20, GitHub maximum; all lowercase, hyphenated, ≤50 characters; includes `file-attachments` and `audio-player`):

```text
ai-agent
coding-agent
desktop-app
electron
react
typescript
pi-agent
llm
mcp
local-first
privacy
file-attachments
audio-player
agentic-ide
speech-to-text
cli
developer-tools
linux
windows
macos
```

### Apply in the GitHub web UI

1. Open `https://github.com/Siririn77/Pi-Nook` → **Settings** → **General**.
2. Under **Repository name**, keep `Pi-Nook`; under **Description**, paste the 138-character description above.
3. Under **Website**, paste `https://github.com/Siririn77/Pi-Nook#readme`.
4. Under **Topics**, click the gear and paste the 20 comma-separated topics:
   `ai-agent, coding-agent, desktop-app, electron, react, typescript, pi-agent, llm, mcp, local-first, privacy, file-attachments, audio-player, agentic-ide, speech-to-text, cli, developer-tools, linux, windows, macos`.
5. Click **Save changes**.

### Apply with an authenticated `gh` CLI

```bash
gh repo edit Siririn77/Pi-Nook \
  --description 'Pi Nook 1.0.0 «Glee» — local-first desktop harness for the Pi coding agent: file cards, inline audio, @-mentions, Swarm, IDE, local voice.' \
  --homepage "https://github.com/Siririn77/Pi-Nook#readme" \
  --add-topic ai-agent,coding-agent,desktop-app,electron,react,typescript,pi-agent,llm,mcp,local-first,privacy,file-attachments,audio-player,agentic-ide,speech-to-text,cli,developer-tools,linux,windows,macos
```

Verify with `gh repo view Siririn77/Pi-Nook --json description,homepageUrl,repositoryTopics`.

## Social preview

GitHub exposes social preview upload only through the repository settings UI (not the REST API). The prepared image is tracked at [`docs/social-preview.png`](social-preview.png): **1280 × 640 PNG**, transparent-free RGB, Nocturne palette (`#08152e` / `#8fb4ff` / `#c4a7ff` / `#6fd3d0`), π-shaped elephant logo, Pi Nook wordmark, **«1.0.0 · Glee»** release badge, tagline “A calmer way to build.”, feature chips (file cards, inline audio, @-mentions, Spotlight, Swarm) and a Spotlight preview.

1. Open `https://github.com/Siririn77/Pi-Nook` → **Settings** → **General**.
2. Under **Social preview**, click **Upload an image…** and choose `docs/social-preview.png`.
3. If GitHub offers cropping, keep the default 1280 × 640 framing and save.
4. GitHub stores the image as the repository's Open Graph/Twitter card preview; verify with a link unfurl or `https://opengraph.githubassets.com/1/Siririn77/Pi-Nook`.

## Release page hygiene

- Releases are created as **draft** by `.github/workflows/release.yml` when a `v*` tag is pushed; review downloaded artifacts and checksums before publishing.
- The draft body is generated from `CHANGELOG.md` by `node scripts/release-notes.mjs <version>` (for v1.0.0: `node scripts/release-notes.mjs 1.0.0`; the heading must match `## v1.0.0 (2027-01-02) — «Glee»`).
- The in-app updater resolves only **published** GitHub Releases; a draft `v1.0.0` release returns `E_NO_RELEASE` until it is published.
- `workflow_dispatch` runs are build-only/dry-run by default (`dry_run` input `true`) and do not publish a release.

## README assets

- Logo: `docs/logo.svg` (vector) and `build/icon.png` (1024 × 1024 app icon); `build/icon.svg` mirrors the vector.
- Hero and gallery screenshots: `docs/screenshots/*.png`.
- Social preview: `docs/social-preview.png` (1280 × 640).

All README links and images are local paths or stable external links; no GitHub API tokens or credentials are stored in this document.
