# Providers and models

Open **Providers & Models** from the model picker or Command Deck (`providers`). The Provider Hub ships 30+ presets (OpenAI, Anthropic, Google, OpenRouter, Vercel AI Gateway, DeepSeek, Groq, xAI, Mistral, Together, Fireworks, NVIDIA, Kimi, Z.ai, MiniMax, Hugging Face, Ollama Cloud, local Ollama/LM Studio/vLLM and custom endpoints).

## Auth modes

- **API key** — stored only in `<agentDir>/auth.json` (0600); renderer receives a mask/status only.
- **Environment variable** — provider config references `$ENV_VAR`; no key is stored by Pi Nook.
- **Custom endpoint** — OpenAI/Anthropic/Google-compatible base URL + protocol + model ids. Keyless local endpoints get a dummy `local` credential so Pi exposes the model.
- **Local server** — bundled local presets.

**Test connection** calls the provider's models listing (or compatible probe), reports latency/models and never echoes secrets. **Models** (Provider Hub v2) re-discovers models for an already configured provider without re-entering credentials; custom/local providers persist discovered models merged with saved metadata, while built-in presets return the live list without rewriting `models.json`.

## Defaults and reload

Defaults live in `settings.json` (`defaultProvider`, `defaultModel`). Saving/removing a provider stops idle RPC pool sessions; an idle active chat reloads via `reloadAfterProviderChange()`, while busy/compacting chats show a deferred warning.

## Doctor

Settings → Doctor (or Command Deck `doctor`) runs read-only checks: runtime, agent dir, JSON configs, auth permissions, providers/default model, model registry, protected docs, optional live ping (button only), RPC state, workspace/git, shell, MCP/LSP/skills, DB sizes, verbose logs, checkpoints, disk and sessions. Reports are redacted; copy or export safe actions only.

## Agent Profiles

Profiles isolate persona docs (`SOUL.md`, `USER.md`, `AGENTS.md` with legacy lowercase mirrors), memory DB and active agent directory. Export/import carries persona docs only — never `auth.json`, `models.json`, settings or keys. Switching active profile takes effect after restarting Pi Nook.
