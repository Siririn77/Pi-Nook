---
name: nook-locales
description: Change Pi Nook UI language and work with data-only custom locale packs. Use when the user asks to switch the interface language, fix or add translations, create a custom locale pack, import/export locales, or handle RTL languages.
always-on: true
license: MIT
---

# Locales and custom packs

Pi Nook UI ships 12 immutable built-in locales: `en` (default), `zh-CN`, `hi`, `es`, `fr`, `ar`, `pt-BR`, `ru`, `bn`, `ur`, `id`, `de`. `ar` and `ur` are RTL (`src/styles/rtl.css`). Model-facing prompts and context stay English regardless of UI language.

## Switch UI language

```
nook_config { action: "settings.update", ui: { uiLanguage: "ru" } }
```

- Built-in ids are plain locale tags; custom packs use `locale-<slug>` (for example `locale-pirate-en`).
- The pref is saved in `prefs.json` and broadcasts `i18n:changed`; some UI surfaces may need reopening Settings or a reload to re-render fully.
- Never edit `src/locales/*` source files for user requests; they are shared app source, not per-user config.

## Custom locale packs

Custom packs are strict data-only JSON string maps stored one file per pack at `<config>/pi-nook/locales/<id>.json` (dir 0700, file 0600, atomic write, max 32 packs). Manage them in the UI (Settings → Language / Locale packs) which uses the i18n IPC (`i18n:list`, `i18n:save`, `i18n:delete`, `i18n:import`, `i18n:export`). The agent has no dedicated locale-pack tool; guide the user in the UI or help draft pack content, and never write files directly unless the user explicitly asks for a config-file export.

Pack shape (validated by `src/lib/locale-spec.ts` and `electron/locales.ts`):
- `schema`: locale schema version (`1`)
- `id`: `locale-<slug>` matching the filename
- `locale`: BCP-47-ish tag (for example `en-GB`)
- `name`, `nativeName`: display names
- `dir`: `ltr` or `rtl`
- `base`: fallback built-in locale id (for example `en`)
- `version`: pack version string
- `strings`: map of translation keys to strings (bounded key/value lengths, max key count; unknown keys allowed but unused)

Import accepts an exported pack/bundle JSON; export produces a bundle with schema/version/locales. Invalid files are ignored safely; validation errors are shown in the UI.

## Verification

After switching language, call `nook_config settings.get` and confirm `ui.uiLanguage`. For a custom pack, read the UI list (or ask the user to confirm it appears and is selected); missing keys fall back through `base` to English. Never claim translations loaded if the pack failed validation.
