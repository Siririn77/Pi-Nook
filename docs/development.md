# Development

```bash
npm ci
npm start              # electron . --no-sandbox
npm run dev            # Vite + Electron dev loop
npm run build          # renderer + electron (prebuild vendors Pi runtime)
```

- Renderer code: `src/`, styles in `src/styles/` (single Nocturne theme; tokens in `tokens.css`).
- Main process code: `electron/`; imports between TS files use `.ts` extensions; 2 spaces/double quotes.
- Extensions: `agent/extensions/`; tabs/double quotes; bundled list in `electron/pi-runtime.ts`. Mirror to `~/.pi/agent/extensions` only for TUI testing; runtime uses the bundled copy.
- Do not patch `node_modules/` or `vendor/pi`; treat Pi as upstream and put Nook behavior in extensions/main.
- IPC: add handler in `electron/main.ts`, preload method in `electron/preload.ts`, and renderer types in `src/types.ts`.
- UI modals: add `ModalKind` + payload in `src/state/store.ts`/`src/types.ts`, component, `ModalHost.tsx` case, command in `src/lib/commands.ts` and CommandDeck mapping.
- Verbose logging: `PI_NOOK_VERBOSE_LOG=1` (or `settings.json { "verboseLog": true }`) writes redacted JSONL in `<agentDir>/logs/`; `PI_NOOK_VERBOSE_PAYLOAD=1` adds full redacted provider payloads.
- Project map: regenerate `PROJECT-MAP.md` after layout changes (`/init` or `agent/extensions/init` scanner).
