---
name: accessibility-review
description: Audit and improve accessibility in UI code and content covering semantics, keyboard navigation, focus, labels, contrast, motion, screen-reader text, forms and errors. Use when the user asks for an accessibility review, WCAG compliance, keyboard/focus fixes, or inclusive design.
license: MIT
---

# Accessibility review

## Review checklist (WCAG-aligned)

1. **Semantics:** landmarks/headings hierarchy, buttons vs links vs divs-with-click; lists/tables/dialog/menu roles; `aria-*` only when native semantics are insufficient.
2. **Keyboard:** all interactive elements reachable in logical order; visible focus ring; no focus traps (modals trap intentionally and restore focus on close); Escape/Enter/Space behavior; skip links for large nav.
3. **Names & state:** every control has an accessible name (visible label, `aria-label` for icon-only); state exposed (`aria-pressed`, `aria-checked`, `aria-expanded`, `aria-current`, `disabled`); menus use proper roles/arrow keys.
4. **Contrast & visual:** body text ≥ 4.5:1, large text ≥ 3:1, UI boundaries/icons ≥ 3:1; no color-only meaning; readable focus indicator; respects font scaling/density; check all themes/high-contrast variants if the project themes UI.
5. **Motion:** respect `prefers-reduced-motion` and in-app reduced-motion pref; avoid flashing/auto-playing motion; transitions don't block input.
6. **Forms & errors:** label association (`for`/`id` or wrapping), `aria-describedby` for hints/errors, error messages announced (`aria-live`/role alert), don't clear user input on failure.
7. **Media/content:** alt text for informative images, empty alt for decorative; captions/transcripts; meaningful link text; reading order matches visual order; RTL-safe layout using logical properties.
8. **Reading options:** verify dyslexia font, reading mode/ruler, bionic reading, font scale, line height/spacing don't break layout or hide controls.

## Process

- Inspect component markup, CSS (tokens/theme coverage), and the rendered UI (snapshot/keyboard walkthrough/screenshot) where possible.
- Test with keyboard only and check focus order; test high contrast / reduced motion / font scale prefs.
- Fix root causes with small changes; reuse existing accessibility CSS/classes and tokens rather than hardcoding colors.
- Don't remove native semantics or stable class hooks/tests relied on by the project.

## Report

List issues by severity with `file:line`, user impact and fix; note what was verified by code vs live UI. If full screen-reader testing wasn't possible, say so and suggest the manual check.
