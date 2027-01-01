---
name: nook-settings-ui
description: Inspect and update whitelisted Pi settings and Pi Nook UI/accessibility preferences with nook_config settings actions. Use when the user asks to change default model/thinking/steering behavior, cache warming, density, contrast, font scale, reduced motion, reading or accessibility options, or IDE display preferences.
always-on: true
license: MIT
---

# Settings, UI and accessibility

Use `nook_config` `settings.get` / `settings.update`. Every field is strictly whitelisted and validated; unknown keys are rejected and unrelated keys in `settings.json` / `prefs.json` are preserved.

## Inspect

```
nook_config { action: "settings.get" }
```

Returns `{ profileId, pi, ui }` for the active profile. `pi` is a whitelisted snapshot of `<agentDir>/settings.json`; `ui` is the normalized UI prefs from `prefs.json`.

## Update Pi settings

```
nook_config {
  action: "settings.update",
  pi: {
    defaultProvider: "ollama-cloud",
    defaultModel: "deepseek-v4.1-flash",
    defaultThinkingLevel: "medium",
    hideThinkingBlock: false,
    steeringMode: "one-at-a-time",
    followUpMode: "one-at-a-time",
    cacheWarming: "idle",
    enabledModels: null
  }
}
```

Whitelisted `pi` fields:
- `defaultProvider` / `defaultModel` (string or null; provider must exist)
- `defaultThinkingLevel`: `off | minimal | low | medium | high | xhigh | max`
- `hideThinkingBlock`: boolean
- `steeringMode`: `all | one-at-a-time`
- `followUpMode`: `all | one-at-a-time`
- `cacheWarming`: `off | streaming | idle`
- `enabledModels`: string[] or null (max 128 entries)

Changes to provider/model defaults restart idle pooled chats so new chats use them. Compaction tuning (`settings:compaction:*` IPC, Settings UI → Context) is not in this whitelist; guide the user to the UI.

## Update UI / accessibility prefs

```
nook_config {
  action: "settings.update",
  ui: {
    uiLanguage: "en",
    density: "comfortable",
    contrast: "high",
    focusMode: "outline",
    notifications: true,
    reducedMotion: false,
    fontScale: "medium",
    showNewChatSections: true,
    dyslexiaFont: false,
    readingMode: false,
    readingWidth: "medium",
    readingLineHeight: "normal",
    readingLetterSpacing: "normal",
    bionicReading: false,
    readingRuler: false,
    readerFontSize: 16,
    ide: { wordWrap: true, fontSize: 14, tabSize: 2, autoSave: true }
  }
}
```

Whitelisted `ui` fields and values:
- `uiLanguage`: built-in locale or `locale-<slug>` (see `nook-locales`)
- `density`: `compact | comfortable | spacious`
- `contrast`: `normal | high`
- `focusMode`: `off | outline | dim`
- `notifications`, `reducedMotion`, `showNewChatSections`, `dyslexiaFont`, `readingMode`, `bionicReading`, `readingRuler`: boolean
- `fontScale`: `small | medium | large`
- `readingWidth`: `narrow | medium | wide`
- `readingLineHeight`: `normal | relaxed | loose`
- `readingLetterSpacing`: `normal | wide`
- `readerFontSize`: valid reader font size integer
- `ide`: `{ wordWrap?: boolean, fontSize?: 10..24 integer, tabSize?: 2|4|8, autoSave?: boolean }` (partial merge)
- `themeId` is **rejected** here — use the `theme` tool or Theme Studio.
- `onboardingVersion` / `whatsNewSeenVersion` are parseable but should not be changed for user requests.

## Notes

- UI prefs are global (`prefs.json ui`) with `themeId` per profile; changes are saved atomically with 0600. Language changes broadcast `i18n:changed`. Other UI prefs are read at boot / Settings render, so tell the user to reopen Settings or reload if a control still shows the old value.
- Accessibility combos: dysgraphia/dyslexia font + reading mode + ruler + bionic reading + spacing; respect user preference without editorializing.
- Verification: re-run `settings.get` and report the changed fields only. Never claim a field changed if the tool rejected it.
