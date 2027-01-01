---
name: ui-ux-polish
description: Improve UI/UX quality covering layout, spacing, typography, states, empty/loading/error handling, responsiveness, motion, accessibility and visual consistency. Use when the user asks to make an interface look or feel better, fix awkward layout, or polish interactions.
license: MIT
---

# UI/UX polish

Aim for clarity, hierarchy and calm consistency — elegance is subtraction.

## Review before changing

- Use the real UI when available (run dev/smoke, inspect component tree, browser snapshot/screenshot in Nook's embedded browser or existing UI harness). Read the component + CSS tokens first.
- Identify concrete problems: misaligned baselines, inconsistent spacing scale, competing focus, unclear states, cramped/overflowing text, poor contrast, janky transitions, missing disabled/loading/empty/error states, mobile/narrow behavior.

## Principles

1. **Tokens first:** reuse the project's CSS variables/design tokens (spacing, radius, colors, typography) rather than hardcoded colors; respect themes and dark/light + accent variants. Never hardcode theme colors for one theme.
2. **Hierarchy:** one primary action per surface; group related items; use whitespace and weight instead of borders/boxes everywhere. Keep secondary actions quiet.
3. **States:** design loading (skeleton/spinner with fixed size), empty (clear explanation + primary action), error (inline, actionable, no dead end), disabled (explain why via title/help), success feedback (toast/inline).
4. **Interaction:** immediate feedback, keyboard reachability, visible focus, sensible Escape/outside click behavior, no layout shift, preserve scroll/focus on actions, safe destructive confirmations.
5. **Motion:** subtle and fast; respect `prefers-reduced-motion` / reduced-motion pref; no decorative animation that delays work.
6. **Accessibility baseline:** semantic elements, labels/aria for icon-only buttons, contrast ≥ 4.5:1 for body text, touch/click targets ≥ 32px, no color-only meaning, RTL-safe direction (logical properties where possible).
7. **Content:** concise labels in the project's UI language, consistent terminology, no truncation of critical info (use title/tooltip), avoid lorem ipsum.
8. **Preserve stable selectors:** don't rename established classes/aria used by tests or other features unless asked.

## Process

- Make focused changes in the component + style file; keep unrelated visual changes out.
- For CSS, avoid editing generated/theme coverage files blindly; check how tokens map to surfaces in this project (for example theme-coverage.css imported last).
- Verify visually (screenshot/snapshot) and run relevant UI/unit checks; check console for errors.
- Report: what changed, why, screenshots/checks, and any follow-ups (responsive edge cases not covered).
