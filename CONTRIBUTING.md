# Contributing to Pi Nook

Thanks for helping improve Pi Nook. It is a desktop harness built on top of the upstream Pi runtime (`vendor/pi`, MIT). We do not patch `node_modules/` or `vendor/pi`; changes belong in `electron/`, `src/`, `agent/extensions/` or `scripts/`.

## Development setup

```bash
git clone git@github.com:Siririn77/Pi-Nook.git
cd pi-nook
npm ci
npm start          # electron . --no-sandbox
```

Requirements: Node.js 22+, npm, git, and Linux/macOS/Windows with Electron supported.

## Before opening a pull request

1. Keep UI text and all model-facing prompt/context text in English; assistant replies in Russian are fine.
2. Follow existing style: 2 spaces + double quotes in `electron/`, `src/`, `scripts/`; tabs + double quotes in `agent/extensions/`. Use `.ts` extensions for imports in `electron/`.
3. Never commit secrets, `auth.json`, `release/`, `dist/`, `dist-electron/`, `vendor/` or eval artifacts.
4. Run:
   ```bash
   npm run typecheck
   npm run build
   npm run eval:unit
   PI_NOOK_SMOKE_CLEAN=1 npm run smoke:rpc
   ```
   For UI changes also run the relevant `node evals/run.mjs --case <name>` or `PI_NOOK_EVAL_HEADLESS=1 npm run eval:ui`, and `npm run perf:smoke`.
5. Update `README.md` / `ROADMAP.md` / `AGENTS.md` when behavior or architecture changes, and regenerate `PROJECT-MAP.md` if the repository layout changed.

## Design guardrails

- Single dark Nocturne theme built from `src/styles/tokens.css`; Tabler icons only.
- Ask/Plan modes are strictly read-only — never give them edit/write/bash/delegation tools.
- Secrets live only in the main process; renderer sees masked metadata only.
- Every release commit bumps the patch version in `package.json` and `package-lock.json`.
- Evals must be deterministic — no paid API calls in `npm run eval`.

## License

By contributing you agree that your contributions are licensed under the MIT License (see `LICENSE`).
