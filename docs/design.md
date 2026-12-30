# Design notes

- One theme: dark Nocturne (`src/styles/tokens.css`, `signature.css`). Rose is reserved for errors; contrast targets ≥7:1 for text/muted/accent/success/error/warning on panel/selected and AA for dim/faint.
- Icons: Tabler only. No idle animations on Nook at rest; motion only in active states and disabled by reduced-motion/.is-paused.
- Nook companion: layered HTML/CSS character with 13 poses; the study pose uses an open book with cover, two pages, spine, turning leaf and bookmark.
- Composer: single card with attachment tray, textarea, one toolbar row; Mode/Agent dropdowns; prompt history with ↑/↓ (draft preserved; snapshot messages skipped; Escape cancels); @-mentions attach once and stay as inline links.
- Todo strip: one line, titles + statuses, `#id` badge suppressed when the title already carries a number.
- Modals: `ModalShell` with focus trap/restore, back stack, keyboard navigation; all UI copy English-only.
- Performance: block-reveal streaming, memoization, `content-visibility`, follow-mode pinned except on real upward scroll; `npm run perf:smoke` guards regressions.
