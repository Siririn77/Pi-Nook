# Troubleshooting

1. **Run Doctor** (Settings → Doctor or Command Deck `doctor`). Copy the redacted report when asking for help.
2. **No models / empty picker**: open Providers & Models, connect a provider, run Test connection; for a local server make sure `/models` responds and the base URL ends with the right version path (e.g. `/v1`). Save & use reloads idle chats; busy chats apply after the current turn.
3. **Mode seems ignored**: Ask/Plan are read-only by design; switch to Build for edits. Check the topbar Mode/Agent chips and `/mode status`. Use verbose logs (`PI_NOOK_VERBOSE_LOG=1`) to inspect request-time mode reminders and provider payloads (`PI_NOOK_VERBOSE_PAYLOAD=1`).
4. **Evals flicker or steal focus**: ensure `PI_NOOK_EVAL_HEADLESS=1` is set. UI eval `browser`/`rich-media` may need a visible display (compositor/lazy media) — see `evals/README.md`.
5. **AppImage won't start**: `--no-sandbox` on systems without unprivileged user namespaces; or `./Pi-Nook-*.AppImage --appimage-extract-and-run`. Verify `SHA256SUMS.txt`.
6. **auth.json warnings**: Doctor checks 0600 permissions; `chmod 600 <agentDir>/auth.json`.
7. **Stage promote blocked**: main workspace has uncommitted changes in the same files (conflict list is shown); commit/revert or discard the rehearsal. Promote always creates a safety checkpoint first.
8. **Profiles**: switching profiles applies live (the active run stops after confirmation); each profile keeps its own chats, memory, docs, settings, providers, permissions and checkpoints. Doctor reports canonical protected docs (`memory/soul.md`, `memory/01-user.md`, `AGENTS.md`; legacy root mirrors are accepted as fallback). Fresh profiles inherit missing default `auth.json` via symlink (or a private copy fallback), so save provider settings inside the profile to give it its own credentials; export/import never carries secrets.
9. **Windows/macOS build warnings**: unsigned artifacts may trigger SmartScreen/Gatekeeper; see `docs/release-ops.md` for signing secrets.
10. **Logs**: verbose JSONL in `<agentDir>/logs/` (opt-in), eval reports in `evals/reports/`. Never paste API keys into issues.
