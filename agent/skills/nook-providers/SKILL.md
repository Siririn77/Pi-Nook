---
name: nook-providers
description: Configure LLM providers, custom OpenAI/Anthropic-compatible endpoints, local servers and API keys in Pi Nook with nook_config providers actions. Use when the user asks to add or switch a provider, paste a key, set a base URL or models, or change the default model. API keys are write-only and never echoed back.
always-on: true
license: MIT
---

# Providers and custom endpoints

Use `nook_config` with `providers.list` and `providers.save`. The main process validates everything and stores credentials; the renderer/tool only ever receives masked metadata.

## Inspect

```
nook_config { action: "providers.list" }
```

Returns every preset/custom provider with `configured`, `source`, `kind`, `baseUrl`, `api`, `models`, masked `keyMasked`, `envVars` and the current `defaultProvider` / `defaultModel`.

## Save

```
nook_config {
  action: "providers.save",
  providerId: "custom-my-endpoint",
  name: "My Endpoint",
  mode: "api_key",
  apiKey: "<pasted key, once>",
  baseUrl: "https://example.com/v1",
  api: "openai-completions",
  models: [{ id: "model-id", name: "Model Name", contextWindow: 128000 }],
  setDefault: true,
  defaultModel: "model-id"
}
```

Fields:
- `providerId` — preset id (for example `ollama-cloud`, `openai`, `anthropic`, etc. — check `providers.list`) or a custom id. Custom ids with an explicit `baseUrl` are allowed; ids use lowercase letters, digits, dot, dash, underscore.
- `mode` — `api_key` (key stored in auth store), `env` (reference `$ENV_VAR` via `envVar`, no stored key), `custom` (custom endpoint, optional key), `local` (keyless local server, default key placeholder).
- `apiKey` — **write-only**. Never log, repeat, save to memory/files/skills or put in command args. Omit `apiKey` on later saves to keep the already stored key.
- `envVar` — env var name for `mode: "env"` (for example `OPENAI_API_KEY`).
- `baseUrl` — required for custom/local endpoints; normalized without a trailing slash.
- `api` — API style, typically `openai-completions` or `anthropic-messages` (check the provider/preset docs or user info; default is `openai-completions`).
- `models` — at least one model `{ id }` is required for custom/local providers; optional `name`, `reasoning`, `contextWindow` (positive integer). Use the exact ids the endpoint serves.
- `defaultModel` / `setDefault` — set the default provider/model in `settings.json` when `setDefault: true`.

## Paste-key flow

1. Take the key from the user's message and pass it once in `apiKey`.
2. After success report: provider id/name, base URL, API style, models, default state and "key stored: yes (write-only)". Do not include the key or even a reconstructed prefix beyond the tool's masked metadata.
3. A new chat is needed to use the provider/model; idle pooled chats are stopped automatically, busy chats keep their process until done.
4. If the user says the key is wrong, save again with the new `apiKey` (it replaces the stored key). To stop storing a key, save with `mode: "env"` and an `envVar`; this removes the stored credential.

## Settings and verification

- Change default model/thinking without re-saving a provider via `nook_config settings.update { pi: { defaultProvider, defaultModel, defaultThinkingLevel, enabledModels } }` (`nook-settings-ui`).
- After save call `providers.list` and confirm `configured: true`, `source: "stored"` (or `env`/`config`), and models. If the endpoint is unreachable, tell the user to use Provider Hub's connection test or check base URL/key; do not invent success.
- Never read or print `<agentDir>/auth.json` or `models.json` credentials. Never claim a key is valid without a real test.
