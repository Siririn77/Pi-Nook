# Development

```bash
npm ci
npm start              # electron . --no-sandbox
npm run dev            # Vite + Electron dev loop
npm run build          # renderer + electron (prebuild vendors Pi runtime)
```

- Renderer code: `src/`, styles in `src/styles/` (default Nocturne; theme tokens via `theme-spec.ts`/`theme-css.ts`; `theme-coverage.css` imported last; `rtl.css` for logical RTL). New UI must use theme variables/`color-mix`, not hardcoded colors.
- Main process code: `electron/`; imports between TS files use `.ts` extensions; 2 spaces/double quotes.
- Extensions: `agent/extensions/`; tabs/double quotes; bundled list in `electron/pi-runtime.ts`. Mirror to `~/.pi/agent/extensions` only for TUI testing; runtime uses the bundled copy.
- Do not patch `node_modules/` or `vendor/pi`; treat Pi as upstream and put Nook behavior in extensions/main.
- IPC: add handler in `electron/main.ts`, preload method in `electron/preload.ts`, and renderer types in `src/types.ts`. v0.4.0 main modules: `themes.ts`/`theme-bridge.ts`, `locales.ts`, `plugins.ts`/`plugins-bridge.ts`, `context-breakdown.ts`, `remote-*.ts`, `ide.ts`/`ide-bridge.ts`; v0.5.0 main modules: `inbox.ts`, `routines.ts`/`routines-bridge.ts`, `focus.ts`, `visual-context.ts`, `router.ts`, `secrets-vault.ts`, `backup.ts`, `stt.ts`, `local-api.ts`; shared specs (`theme-spec.ts`, `settings-registry.ts`, `locale-spec.ts`, `plugin-spec.ts`, `remote-spec.ts`, `context-breakdown.ts`, `spotlight.ts`, `next-action.ts`, `model-router.ts`, `reading.ts`, `help-content.ts`, `wav.ts`) stay pure (no Electron/Node imports where shared with renderer). CLI/MCP bins live in `bin/` (`nook.mjs`, `nook-mcp.mjs`, `bin/lib/*`); routines tool in `agent/extensions/routines.ts`.
- STT invariant: speech-to-text is fully local-only — never add a cloud/OpenAI-compatible/remote STT provider, API-key/endpoint field, telemetry or audio/transcript logging/storage. Chain is Telegram TinyASR (primary) → local whisper.cpp (fallback); no bundled binaries/models and no auto-download; only explicit user-initiated model download uses the HTTPS host/redirect/pack allowlist.
- UI modals: add `ModalKind` + payload in `src/state/store.ts`/`src/types.ts`, component, `ModalHost.tsx` case, command in `src/lib/commands.ts` and CommandDeck mapping.
- Verbose logging: `PI_NOOK_VERBOSE_LOG=1` (or `settings.json { "verboseLog": true }`) writes redacted JSONL in `<agentDir>/logs/`; `PI_NOOK_VERBOSE_PAYLOAD=1` adds full redacted provider payloads.
- Project map: regenerate `PROJECT-MAP.md` after layout changes (`/init` or `agent/extensions/init` scanner).
