---
name: localization-i18n
description: Add or update UI strings, translations, locale packs, pluralization and RTL support in localization-aware projects. Use when the user asks to translate, add a language, fix missing/stale i18n keys, or handle right-to-left layout.
license: MIT
---

# Localization and i18n

## Workflow

1. **Find the i18n architecture:** locate string catalogs (for example `src/locales/*`, JSON, gettext/po, ARB), lookup helpers (`t()`/`useTranslation`), fallback chain, plural rules and interpolation syntax. Read one existing key end-to-end before adding another.
2. **Use keys consistently:** add keys to the default language catalog first, then all required locales (or the languages the user asked for). Keep keys namespaced/dotted like existing ones; don't rename public keys without a migration.
3. **Never translate model-facing prompt text or internal logs** unless they are UI strings; follow repo rules (for example Pi Nook keeps model prompts English and UI localized).
4. **Interpolation/plurals:** preserve placeholders exactly (`{name}`, `%s`, `{{count}}`); use the project's plural mechanism rather than concatenating words; avoid punctuation/grammar that breaks in other languages.
5. **RTL:** use logical CSS properties (`margin-inline-start`, `inset-inline`, `text-align: start`) and `dir`-aware components; test mirroring; avoid hardcoded left/right icons where direction matters.
6. **Data-only custom packs:** in app projects with custom locale packs, keep pack files strict data (no code/HTML), validate ids/tags/dir/base/keys, and never edit shared built-in locale source for per-user requests.
7. **Text expansion:** allow labels/buttons to grow; avoid fixed widths/nowrap that clip German/Russian/Arabic strings; check truncation/tooltips.

## Verification

- Run the project's i18n/type checks/tests (for example locale registry tests, missing-key checks) if available.
- Compare key sets across touched locales; search for leftover hardcoded strings in the changed component.
- Visually verify one LTR and one RTL locale if the app supports RTL; check fallback behavior for missing keys.
- Report locales touched, keys added/changed and any untranslated leftovers or follow-ups.
