# Providers and models

Open **Providers & Models** from the model picker or Command Deck (`providers`). The Provider Hub ships 30+ presets (OpenAI, Anthropic, Google, OpenRouter, Vercel AI Gateway, DeepSeek, Groq, xAI, Mistral, Together, Fireworks, NVIDIA, Kimi, Z.ai, MiniMax, Hugging Face, Ollama Cloud, local Ollama/LM Studio/vLLM and custom endpoints).

## Auth modes

- **API key** — stored only in `<agentDir>/auth.json` (0600); renderer receives a mask/status only.
- **Environment variable** — provider config references `$ENV_VAR`; no key is stored by Pi Nook.
- **Custom endpoint** — OpenAI/Anthropic/Google-compatible base URL + protocol + model ids. Keyless local endpoints get a dummy `local` credential so Pi exposes the model.
- **Local server** — bundled local presets.

**Test connection** calls the provider's models listing (or compatible probe), reports latency/models and never echoes secrets. **Models** (Provider Hub v2) re-discovers models for an already configured provider without re-entering credentials; custom/local providers persist discovered models merged with saved metadata, while built-in presets return the live list without rewriting `models.json`.

## Model input modalities

Provider Hub models carry effective input modalities: text (always), image, audio and video. For custom/local provider models, the edit form shows per-model **Input modalities** cards with Images/Audio/Video switches and a source badge (`Auto-detected`, `Model metadata`, `Manual`, `Mixed`); the provider list shows compact modality badges. Explicit overrides are saved on the model entry in `models.json` as `modalities: { image, audio, video }` (press **Auto** / send `modalities: null` to clear the override), while Pi's `input` array stays schema-compatible (`["text"]` or `["text", "image"]`). When metadata is missing, Pi Nook auto-detects conservatively from the model id/name for known multimodal families (GPT-4o/4.1/5, Claude 3+, Gemini 1.5+/2+, Llama vision/4, Qwen-VL/Omni, Pixtral, Grok vision, audio/realtime models, etc.); unknown models stay text-only. Auto-derived entries are marked `modalitiesAuto: true` and re-detected on read, legacy Pi Nook hardcoded `input: ["text"]` defaults are upgraded automatically, and hand-authored `input` metadata in `models.json` is honored over heuristics.

## Defaults and reload

Defaults live in `settings.json` (`defaultProvider`, `defaultModel`). Saving/removing a provider stops idle RPC pool sessions; an idle active chat reloads via `reloadAfterProviderChange()`, while busy/compacting chats show a deferred warning.

## Doctor

Settings → Doctor (or Command Deck `doctor`) runs read-only checks: runtime, agent dir, JSON configs, auth permissions, providers/default model, model registry, protected docs, optional live ping (button only), RPC state, workspace/git, shell, MCP/LSP/skills, DB sizes, verbose logs, checkpoints, disk and sessions. Reports are redacted; copy or export safe actions only.

## Agent Profiles

Profiles v2 isolate the full agent directory: each profile has its own chats/sessions, memory DB, canonical protected docs (`memory/soul.md`, `memory/01-user.md`, `AGENTS.md`; legacy root `SOUL.md`/`USER.md`/`soul.md`/`01-user.md` are read and migrated), provider config (`auth.json`, `models.json`, `models-store.json`, `settings.json`), permissions, checkpoints, MCP/LSP/skills config, browser/search data, compaction settings and optional Nook palette. Switching profiles applies live (no restart); the Provider Hub always reads and writes the active profile's agentDir, so credentials, models and the default provider/model are per-profile.

New profiles start with docs and optionally a WAL-safe memory clone — never credentials or provider files. On activation/runtime preparation, missing default config is inherited best-effort from the default profile: `auth.json` is symlinked (falling back to a private copy when symlinks are unavailable) so no secret bytes are duplicated, and missing `models.json`, `models-store.json`, `settings.json` and `permissions.json` are copied; existing profile files are never overwritten. Saving provider settings in a profile writes atomically into that profile's own files (replacing an inherited `auth.json` symlink with a profile-local file), leaving the default profile unchanged. Export/import carries persona docs (`SOUL.md`, `USER.md`, `AGENTS.md`) and the optional non-secret Nook palette — never `auth.json`, models, settings, sessions, memory or keys. Custom Nook presets live in a global library at `<config>/nook-presets.json` (`0600`, names + validated colors only, max 24) shared across profiles and are not included in profile export/import.
