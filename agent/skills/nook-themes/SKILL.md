---
name: nook-themes
description: Author and apply Pi Nook themes and Nook palettes with the theme tool. Use when the user wants a new look, palette changes, Theme Studio work, built-in theme presets, per-profile Nook companion colors, or theme previews with Undo.
always-on: true
license: MIT
---

# Themes and Nook palette

Themes are validated semantic token data — never arbitrary CSS or JS. Use the `theme` tool (Build mode only; loopback bridge). Do not edit `src/styles/*` or hand-write theme JSON for user requests.

## Tool actions

- `theme` `list` — built-in and custom themes, active theme, profile.
- `theme` `use_preset` `preset` — apply a built-in preset by id or name.
- `theme` `create` — create a saved Nook theme from 4 seed colors + optional style + optional Nook palette. Set `apply: true` to activate immediately.
- `theme` `preview` — live preview bar with Keep/Discard; Keep applies and saves unsaved previews. Optional `timeoutMs` (1000–30000).
- `theme` `apply` `themeId` — activate a saved theme; shows a 10-second Undo toast.
- `theme` `delete` `themeId` — delete a custom theme (fallback applied if it was active).
- `theme` `clear_profile_nook` — remove the per-profile Nook palette override so the theme's Nook palette applies again.

## Built-in presets

`nocturne` (default), `neon-arcade`, `ember-forge`, `glacier-bloom`, `sakura-dusk`, `forest-terminal`, `solar-flare`, `deep-ocean`. Prefer a preset when the user wants a ready-made look; use `list` first to show ids and current active theme.

## Creating a theme

Seeds are `#rrggbb` hex colors:
- `background`, `surface`, `accent`, `accentAlt` (required in practice; defaults come from Nocturne).

Optional `style`:
- `surfaceTone`: `deep | balanced | flat`
- `accentIntensity`: `soft | balanced | vivid`
- `glow`: boolean (true = strong, false = off)
- `radius`: `sharp | rounded | soft`
- `backdrop`: `solid | tinted | glass`

Optional `nook` palette (Nook companion / Nook Office variables `--nook-*`):
- `primary`, `secondary`, `accent`, `eyes` — each `#rrggbb`.

The bridge derives full tokens, runs 15 WCAG contrast checks and auto-fixes where allowed; failing contrast is rejected with the failing checks. Never promise a theme is saved if the tool returned an error — pick readable seeds (dark background, light accents; avoid mid-gray text on mid-gray surfaces) and retry.

## Applying and undo

- `apply` and `create` with `apply: true` broadcast `themes:applied` with `{ themeId, previousThemeId, name, undoMs: 10000, revision }`; the renderer shows a 10-second Undo toast. Re-applying `previousThemeId` is the programmatic undo.
- Active theme is persisted per profile in `prefs.json` (`profiles.<id>.themeId`); the theme store lives in `<config>/pi-nook/themes.json`.
- Profile-specific Nook colors (`profile.json` `nook`) override only the Nook palette, not app chrome. Use `clear_profile_nook` to reset.

## Boundaries

- `theme` is unavailable in standalone Pi TUI, Ask/Plan modes and subagents.
- `nook_config settings.update { ui: { themeId } }` is rejected on purpose — always route theme changes through the `theme` tool so preview, audit and Undo stay consistent.
- Theme Studio in the UI offers the same presets/specs; you can suggest it for visual browsing, but the agent should use the tool for edits.
- Verification: call `theme list` after a change and confirm the active theme id and saved theme line.
