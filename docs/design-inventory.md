# Design inventory & token map (pre-#11 baseline)

Read-only design audit for the v0.5.0 pre-release homogenization track (#10–#13).
Baseline: `main` at `f380014` (after the P1 audit waves). No UI behavior, CSS, tokens or tests changed in #10 — this document is the contract and migration map for #11 (tokens/primitives), #12 (components/screens) and #13 (enforcement + visual matrix).

## v1.0.0 «Glee» surface additions (2027-01-02)

- **New token-only classes:** `.titlebar-codename` (release badge next to `.titlebar-version`; `--accent` text, `color-mix(in srgb, var(--accent) 28%, transparent)` border, `color-mix(... 8% ...)` background, `var(--radius-pill)`, LTR-isolated in `rtl.css`; `.titlebar-version` text contract stays `v1.0.0`), `.settings-version-pill` (About/footer `v1.0.0 · Glee`, `data-app-codename`), `.md-file-*` file-card classes in `FileAttachmentCard.tsx` (Open action + metadata; theme vars/`color-mix` only, logical/RTL layout, LTR paths) and `.md-audio-*` native inline `<audio controls>` wrapper (theme vars, reduced-motion-safe), plus `.mention-item.is-attached` leading the composer @-menu with an attach badge (accent tint via `color-mix`, no raw colors). No raw colors, no new z-index values, no layout regressions at 1024×600; `signature.css` untouched.
- **Counts:** 12 new whatsNew keys (`whatsNew.release.1_0_0.*`, `whatsNew.h.{files,audio,mentions,startup,polish}.*`) + generic `whatsNew.showOlder`/`hideOlder` → **2733 keys ×12** (strict write-only vault follow-up removed 12 clipboard keys) (en/ru translated, other locales English fallback); `design-tokens` remains **628** checks (8,051 `var(--…)` refs / 150 distinct vars after the new CSS, raw-color allowlist unchanged), `ui-consistency` **792** checks, manifest unchanged **134 cases — 84 unit, 1 runtime, 49 UI**; docs counts and `release-tooling` **133** checks remain green.
- **Verification:** `npx tsc --noEmit` pass; `npm run build` pass; full unit **84/84** (`evals/reports/2027-01-02T09-13-13-295Z.json`); runtime **1/1** (`evals/reports/2027-01-02T09-14-47-488Z.json`); full UI **49/49** (`evals/reports/2027-01-02T09-03-50-437Z.json`); strict `perf:smoke` exit 0; `npm run release:gate` exit 0 (`PACKAGED_E2E_OK`).

## #11 status — tokens (implemented)

- **Parity resolved:** `tokens.css` defaults now match `themeToCssVars(NOCTURNE_TOKEN_DEFAULTS, NOCTURNE_THEME_SPEC.style)` for all emitted non-RGB variables, including `--border: #223a63`, `--border-strong: #334f7c` (translucent `--hairline*` stay first-class), `--accent-border` 0.45, `--muted: #bcceee`, `--primary-gradient` `#bcd3ff → #8fb4ff → #c4a7ff`, `--stage-deep: #0a081b`, `--deep-input-bg: #0b0a1f`, `--glass-strong: rgba(20, 39, 74, 0.9)`, and modal/toast gradients from `#14274a`. `--shadow`/`--shadow-soft` already matched (`shadowInk` = `#000000` for Nocturne). Parity covers non-RGB defaults only: runtime-only RGB triplets are emitted inline for non-Nocturne themes and have no default CSS consumers (documented non-RGB parity exception).
- **Aliases & scales:** added `--text-muted`, `--success-tint`, `--warning-tint`, `--danger-tint` (alias `--error-tint`), `--info-tint`, `--on-success`, `--on-info`, `--shadow-ink` in `tokens.css` and `theme-css.ts` (legacy mappings 69 → 77; `theme-coverage` required vars 94 → 102; stored `ThemeColorKey`s stay 25). Fixed primitives — spacing `--space-2xs…--space-2xl`, type `--text-2xs…--text-3xl`, leading, weights, `--radius-xs`/`--radius-pill`, durations/easings, z-index `--z-*` layers — exist only in `tokens.css`.
- **Contrast & high contrast:** `docs/design.md` now states the implemented 15-check contract (3 checks ≥7:1 for `text`, 12 checks ≥4.5:1); derived on-color inks use best-contrast ink (`bestContrastInk`) targeting ≥4.5:1 with the documented narrow mid-luminance exception (only two fixed inks `#081020`/`#ffffff`; not mathematically guaranteed for every custom color, while `THEME_CONTRAST_CHECKS` remain the enforced contrast gate); `--muted`/`--text-muted` are derived and high-contrast-boosted, not directly checked. High contrast in `settings-v3.css` now also overrides `--muted`/`--text-muted`, `--accent-border`, all tints, modal/toast gradients and shadows.
- **Z-index consumers & primitives:** confirm overlays in `model-router.css` (`.router-confirm-overlay`), `plugins.css`, `secrets-vault.css`, `access-vault.css`, `routines.css` and `remote.css` use `var(--z-confirm)` (10050); `visual-capture.css` uses `--z-visual-capture` (1200), `accessibility.css` uses `--z-reader` (350); `--z-model-router` (1210) remains a reserved token above visual-capture because the router's only overlay is its confirm dialog. `settings-v3.css` nav/search backgrounds now use `color-mix(in srgb, var(--deep-input-bg) 35%, var(--panel))` (pre-existing invalid mix against gradient `--modal-bg` fixed). `rtl.css` overrides `signature.css`'s later physical `.menu-shortcut` margin and mirrors the physical `.perm-preset-toggle` knob geometry; `HarnessSelect` default skin uses `button:where(...)` (0,0,1) so per-site classes win. `dialog-focus` rejects body/root openers, retries temporarily disabled openers, falls back safely and Plugins capture the save opener before `busy`.
- **Evals:** `theme-spec` covers full 25-key + geometry parity, runtime extras, the concrete 41-key skipped-RGB set, alias equivalences, duplicate/cycle checks and scale/z-index presence; `theme-coverage` required vars include the 8 new aliases, concrete non-RGB token defaults, parses `tokens.css` `--z-*` tokens (unknown-token failure) and asserts resolved overlay ordering + confirm overlays using `--z-confirm`; `themes-backend` asserts the new derived vars and concrete Nocturne/Ocean `--accent-rgb` triples; `native-controls` asserts low-specificity HarnessSelect skin (static computed specificity), RTL `.menu-shortcut` all-stylesheet reset, `.perm-preset-toggle` RTL mirror, no raw hex in `src/components/ui` and the hardened ColorField/SearchInput contracts.

## #12 status — components & screens (implemented)

- **Confirm dialogs:** all seven bespoke alertdialogs (SecretsVault, AccessVault, RemoteAccess, ModelRouter, Routines, Plugins, Rewind) migrated to `ConfirmDialog` preserving feature classes/data hooks/ARIA/Cancel-first focus/Confirm guards; `ConfirmDialog` gains `busy`/`confirmDisabled`/`cancelDisabled`/`aria-busy` with Escape/overlay-cancel gating while busy; ModelRouter `acceptConfirm` re-entry guard added; plugin/vault/access width caps (470/440px) preserved; Rewind confirm modal-card styles + `.rewind-confirm-overlay { z-index: var(--z-confirm) }` added in `theme-coverage.css` (signature.css untouched). `dialog-focus` restore retries (60/160/400ms) survive unmount; Routines refocuses a stable target after busy; `SearchInput` clear refocuses input. ConfirmDialog portal theme-scope gap (`.app[data-theme-glow]/[data-theme-backdrop]` modal overrides) and shared `.modal-overlay` backdrop normalization are recorded for #13 visual matrix (normalization intentional).
- **Screen primitives:** `SearchInput`, `EmptyState`, `ProgressBar` and `Badge` adopted across SettingsModal, HelpCenterModal, RecallModal, FlightRecorderModal, Panels, ContextBreakdown, SwarmPanel, ToolCard, UpdatesSettings and Sidebar via class/ID/aria/data passthrough and unstyled/bare modes; custom multi-segment bars, compaction-bar group/range and bespoke fields intentionally left. `Toggle` (`role=switch`/`aria-checked`, `.toggle`/`.is-on`) adopted across AppearanceSettings, SettingsModal, Panels, SkillsPanel, McpPanel, SandboxSection, BrowserSettingsSection (with accessible labels), RemoteAccessSettings, AccessibilitySettings and VoiceSettings; specialty custom switches (ModelRouter router/guard, Routines, Inbox archive) already use `role=switch`, while plain action buttons keep `aria-pressed`. ThemeStudio uses `ColorField` for all seed/Nook inputs with per-field invalid error/ARIA wiring, distinct Nook accent label, bare 6-digit hex normalization and `.theme-studio-hex-input.is-invalid` styling; ColorField draft sync handles null-normalization resets.
- **Evals:** `native-controls` expanded with Toggle/ColorField/ThemeStudio/comment-stripped raw-hex static contracts (no exact toggle counts); `theme-studio-ui` adds invalid-seed and distinct accent-label checks; `rewind`/`routines-ui`/`sidebar-working`/`plugins-ui`/`secrets-vault`/`access-vault`/`remote-wiring` update static/focus assertions; `settings-ui`/`permission-prompt-ui` assert `role=switch`/`aria-checked`; `theme-coverage` now **557** checks (modal override rules). Verification: tsc/build pass; full unit **81/81**; targeted UI **20/20**; full UI **48/49 effective** (known headless `browser`); `git diff --check` clean.

## #13 status — design QA & enforcement (implemented)

- **`design-tokens` unit eval (628 checks):** exact 23-stylesheet `src/main.tsx` graph/order (`rtl.css` immediately before `theme-coverage.css`); all-sheet var integrity (8,003 refs/150 distinct vars/155 token defs + emitted/local/dynamic vars); full 25-key+geometry non-RGB Nocturne parity (36 semantic vars/77 legacy mappings/102 required vars/15 contrast checks/8 built-ins); raw-color policy with pinned 7-file allowlist counts (tokens.css 72, signature.css 894, index.html 77, theme-spec 106, nook-theme 22, LogoMark 48, VisualCapture 14), 27 white-shadow mix sites, TS exemptions (MermaidBlock 9, TerminalSession 11, rich-media 9, theme-css 3), 32 color + 4 non-color fallback parity checks (3 non-color exceptions); 20 z-index tokens/28 refs with 19 pinned raw signature exceptions; 29 disabling `!important` reduced-motion guards; resting-Nook invariants (1,277 base declarations scanned, no rest-pose `filter`/`backdrop-filter`/`animation`, 12 active animated states, 3 office live animations, `.nook-office.is-paused` guard); 95 TSX native-select/scrollbar scans; comment/string-safe file:line diagnostics and stale-allowlist/count-pinning. Stale `cssToken`/splash fallbacks in `TerminalSession.tsx` and `index.html` aligned to tokens.css (`--stage-deep` #0a081b, `--muted` #bcceee).
- **`ui-consistency` unit eval (792 checks):** exact `window.confirm` baseline (16 calls/8 files, 0 alert/prompt) with file/line-context allowlist; 17-entry dialog registry (only `ConfirmDialog` emits `role="alertdialog"`, 9 ConfirmDialog consumers, focus-mechanism/import checks); 97 inline-style sites (89 objects/8 expressions) across 25 pinned files; canonical toggle allowlist (27 raw buttons/17 classes/0 exact `.toggle` violations); 13 shared-primitive consumer files with 2 documented local `EmptyState` exceptions; `.btn-accent` 16 uses/11 files; 85 stable DOM contracts (32 attributes + 53 class families/168 anchors) verified in source; comment-stripped stylesheet order.
- **CSS/TSX tokenization surfaced by gates:** 53 lines across `app.css`/`rtl.css`/`settings.css`/`theme-coverage.css` moved raw black shadows to `var(--shadow-ink)`, Nook fills to `color-mix(... var(--nook-*) ...)`, and raw z-index to `--z-*` tokens (Nocturne computed values unchanged; non-Nocturne shadows tinted; `signature.css` untouched). `TerminalSession.tsx`/`index.html` fallback literals fixed; `index.html` splash raw `#061123` stays allowlisted.
- **Visual matrix decision:** optional Phase-2 `ui-consistency-ui` pixel-baseline diff is not enabled in #13 (diagnostic-only/optional per #10; CI stays unit-only/fast). Visual gating continues via the 49-case UI suite plus Rewind computed-style assertions and #12/#13 theme/UI checks; Phase-2 nested-screenshot baseline diff remains an optional follow-up. Known P3 remaining: `ConfirmDialog` portals under `document.body` outside `.app` (glow/backdrop theme overrides) and legacy `signature.css` CSS-internal fallbacks (`--accent-border`/`--accent-tint`) outside the fallback-parity contract.
- **Manifest/docs:** manifest now **134 cases — 84 unit, 1 runtime, 49 UI** (#13 added `design-tokens`/`ui-consistency` → 133/83; #14 added `release-tooling` → 134/84; previous plan text miscounted 132/82). Pinned counts synchronized in `README.md`, `docs/testing.md`, `docs/release-ops.md`, `evals/README.md`. Baseline `window.confirm` measured 16 calls across 8 files (plan text previously said 15).

## Scope at a glance

- **23 stylesheets** in `src/styles/` imported from `src/main.tsx`; `theme-coverage.css` stays last and `rtl.css` immediately precedes it.
- **18 Settings categories / 62 sections** (`src/lib/settings-registry.ts`), **36 ModalHost modal kinds** (`ModalHost.tsx`), **9 custom overlays** outside `ModalShell` (Recall, Rewind, Flight Recorder, Spotlight, Quick Capture, Visual Capture, PermissionPrompt, ExtensionDialogHost, ReaderOverlay) plus `MediaLightbox`.
- **Theme engine:** 8 immutable built-in dark themes + strict custom/Nook themes, 25 stored `ThemeColorKey`s, 36 emitted `ThemeTokens` vars, 25 RGB triplets, 69 legacy alias mappings (`theme-spec.ts`, `theme-css.ts`), 15 WCAG contrast checks, 94 variable names required by `theme-coverage`.
- **Current eval coverage:** 134 manifest cases (84 unit, 1 runtime, 49 UI); theme/design-adjacent cases include `design-tokens` (628 checks), `ui-consistency` (792), `theme-coverage` (557), `theme-spec` (452), `themes-backend` (179), `nook-theme`, `native-controls`, `settings-registry` (739) and feature UI cases.

## 1. Token inventory

### Existing tokens (source of truth: `src/styles/tokens.css`, runtime: `theme-css.ts`)

| Purpose | Tokens / notes |
|---|---|
| Surfaces | `--stage`, `--panel`, `--panel-soft`, `--panel-raised`, `--selected`, `--hover`, `--user-bubble`; aliases `--bg`, `--surface`, `--bg-elevated`, `--surface-hover`, `--surface-active`, `--overlay`, `--selection`, `--selected-bg`, `--code-bg`, `--input-bg`; derived `--stage-deep`, `--glass*`, `--modal-bg`, `--toast-bg`, `--deep-input-bg`. `--overlay`/`--selection` currently have zero CSS consumers. |
| Text & contrast | `--text`, `--muted`, `--dim`, `--faint`; aliases `--text-dim`, `--text-faint`; on-color inks `--on-accent`, `--on-danger`, `--on-warning`, `--on-accent-soft`, `--on-primary-gradient`, `--accent-contrast`. `--muted` is runtime-derived (`mix(text, textDim, 0.5)`) and is not a `ThemeColorKey`. |
| Borders & tints | `--hairline`, `--hairline-strong`, `--hairline-soft`, `--border`, `--border-strong`, `--accent-border`, `--soft-tint`, `--accent-tint`, `--error-tint`, `--teal-tint`; RGB channels `--border-rgb`, `--border-strong-rgb`. |
| Accents & brand | `--cobalt`/`--accent`, `--accent-strong`/`--accent-soft`, `--lavender`/`--accent-alt`, `--teal`, `--rose`, `--amber`, `--info` (zero CSS uses); gradients `--glow-cobalt`, `--glow-lavender`, `--primary-gradient`, `--accent-gradient` (zero CSS uses). |
| Semantic states | `--success`→`--teal`, `--error`/`--danger`→`--rose`, `--warning`→`--amber`, `--info`→`--cobalt`, `--error-tint`, `--teal-tint`. No `--success-tint`/`--warning-tint`/`--danger-tint`/`--info-tint` or `--on-success`/`--on-info`. |
| Elevation & glass | `--shadow`, `--shadow-soft`, `--glass`, `--glass-strong`, `--glass-soft`, `--highlight-top`, `--glow-cobalt`, `--glow-lavender`; runtime derives `shadowInk` but exposes no `--shadow-ink`. No elevation levels. |
| Radii | `--radius-sm: 8px`, `--radius: 12px`, `--radius-lg: 18px`, `--radius-xl: 22px` (zero CSS uses for `xl`); emitted from theme geometry and `data-theme-radius` is set but has no CSS consumers. |
| Typography | `--font-sans`, `--font-mono`, local `--font-dyslexia`; root font size 15px + `data-font-scale`. No font-size/weight/line-height tokens. |
| Motion | `--ease: cubic-bezier(0.22, 1, 0.36, 1)` only. No duration/easing scale. |
| Z-index | No tokens; raw values range 3…10100. |
| Layout | `--titlebar-h: 38px`, `--topbar-h: 50px`, `--sidebar-w: 272px`, `--rail-w: 364px`, `--content-max: 780px`, `--thread-max: 780px`; component locals `--ide-editor-*`, `--composer-bottom-pad`, `--u`, `--md-quote-angle`. |
| Code/syntax | `--code-bg`, `--code-text`; highlight.js maps to legacy accent/state tokens directly — no syntax token layer. |
| Nook palette | 14 `--nook-*` vars (primary/secondary/accent/eye + RGB + soft/strong/deep/darker) from `nook-theme.ts`/theme vars; profile palette overrides theme palette on `.app`. Office/companion art still has raw hex in `signature.css`. |
| Theme engine | 25 stored color keys (`THEME_COLOR_KEYS`), geometry (`radiusSm/radius/radiusLg/radiusXl`, `density`), 15 contrast checks, 8 built-ins, 94 required vars in `theme-coverage`, 69 legacy alias mappings. **Do not add stored `ThemeColorKey`s without a versioned migration** — normalization is strict/complete. |

### Hardcoded / one-off debt

| Area | Findings |
|---|---|
| Color literals | 20 of 23 stylesheets have **zero** numeric color literals. Intended: `tokens.css` (62 lines), `signature.css` (≥300 matching lines, art/legacy baseline shadowed by `theme-coverage.css`). `app.css` has 31 lines (28 black/white shadows, 3 dynamic `rgba(var(--nook-*))`). Newer/core sheets are clean but `ide.css`, `spotlight.css`, `routines.css`, `updater.css`, `rtl.css` are not in the current 15-sheet literal scan. |
| Radii | 57 `var(--radius*)` uses vs ≥250 raw `border-radius` lines and ≥150 `999px` pills; top raw-radius files `signature.css`, `secrets-vault.css` (30), `plugins.css` (19), `settings.css` (11), `spotlight.css`/`ide.css` (12 each). Theme `radius` styles only the tokenized subset. |
| Spacing | **No spacing tokens** (`--space*`/`--gap*`). Raw px/rem everywhere; density is selector-specific overrides in `settings-v3.css`. |
| Typography | No type/weight/line-height tokens; ≥300 rem font-size declarations, 26 px sizes in `visual-capture.css`, raw weights 550–800, raw `ui-monospace,…` stack in `secrets-vault.css`. `vision-capture.css` px sizes ignore `data-font-scale`. |
| Motion | Only `--ease`; durations are raw (mostly 120–260ms plus 0.14/0.15/0.2s and 9s/38s/52s ambient loops). Reduced motion is guarded globally in `base.css` plus feature blocks. |
| Z-index | 93 raw declarations; collisions at **1200** (`visual-capture.css` vs `model-router.css`), **1000** (`secrets-vault.css` vs `access-vault.css`) and **340** (toasts vs `plugins.css`). Required ordering: permission overlay 10100 > remote confirm 10050 > theme preview 9000 > reader 350 > toast 340 > modal 300/310 > chrome/topbar/titlebar. |
| Shadows | Raw `box-shadow` colors in `app.css` (28) and `signature.css`; named `white` at `settings.css`; runtime uses derived `shadowInk` that CSS cannot reference. |
| Inline styles | 94 `style={{…}}` occurrences across 25 files; most are dynamic geometry/progress/canvas/theme preview. Smells: repeated `position/inset` in `NookFigure.tsx` (19), hex fallbacks in `ThemeStudio.tsx` (19) duplicating `NOCTURNE_TOKEN_DEFAULTS`; `ContextBreakdown.tsx` (8) bars. |
| Raw component colors | Only 5 files (~75 hex lines): `LogoMark.tsx` (brand art), `VisualCapture.tsx` (annotation/redaction canvas), `TerminalSession.tsx`/`MermaidBlock.tsx` (canvas fallbacks), `ThemeStudio.tsx` (draft/preview fallbacks). First four are legitimate boundary exceptions; `ThemeStudio.tsx` should read defaults from one source. |

### Default vs runtime drift & conflicts (fix/decide in #11)

- **`--border`** is `var(--hairline)` (translucent) in `tokens.css` for default Nocturne, but `themeToCssVars` emits opaque `NOCTURNE_TOKEN_DEFAULTS.border` (`#223a63`) for every non-default theme. `theme-coverage` asserts the runtime value; default Nocturne skips inline vars entirely. Same class of drift: `--accent-border` alpha 0.35 vs 0.45, `--primary-gradient` third stop, `--muted` hardcoded vs derived mix, shadows pure black vs `shadowInk`, `--stage-deep`.
- **Parity test only checks 11 representative keys** (`theme-spec.mjs`) and does not compare full `themeToCssVars(NOCTURNE_TOKEN_DEFAULTS)` against `tokens.css`.
- **Contrast claim mismatch:** `docs/design.md` says ≥7:1 for text/muted/accent/success/error/warning, while `THEME_CONTRAST_CHECKS` has 15 checks with 7:1 only for `text` on bg/surface/panel and 4.5:1 for the rest; `--muted` has no check and is not overridden by high-contrast (`settings-v3.css` overrides only dim/faint/hairlines/borders).
- **Alias families coexist** (`--stage`/`--bg`, `--panel`/`--surface`, `--dim`/`--text-dim`, `--rose`/`--danger`, `--teal`/`--success`, `--amber`/`--warning`, `--on-accent`/`--accent-contrast`, etc.), often mixed inside one file. `--overlay`, `--selection`, `--info`, `--accent-gradient`, `--radius-xl` are mapped but effectively unused.
- **High contrast** overrides only `--dim`, `--faint`, `--text-dim`, `--text-faint`, `--hairline*`, `--border`, `--border-strong`. It misses `--muted`, tints, `--accent-border`, modal/toast surfaces and shadows.
- **Theme geometry:** `ThemeGeometry.density` is never emitted/consumed; `data-theme-radius` has no CSS consumers; glow/backdrop cover narrow selector lists; Nook Office/companion illustration hex is not theme-covered under light themes.

## 2. Canonical token taxonomy & alias policy (for #11)

**Rules**

1. Keep existing semantic names canonical (`--bg`, `--surface*`, `--text*`, `--accent*`, `--success`, `--warning`, `--danger`, `--info`, `--border*`, `--focus-ring`, `--selection`, `--code-*`, `--input-bg`, `--radius*`, `--shadow*`, `--font-*`); no `--color-*` prefix churn in #11.
2. Preserve all **94 required vars**, all **69 legacy alias mappings**, and aliases read by UI evals (`--stage`, `--dim`, `--faint`, `--accent-strong`, `--nook-*`). Additive aliases only; deprecate in docs first, codemod later.
3. New static scales/aliases live in `tokens.css`; theme-derived aliases/RGB triplets live in `theme-spec.ts`/`theme-css.ts`; component-local vars stay local (`--ide-*`, `--composer-*`, `--u`, `--md-quote-angle`, `--font-dyslexia`); Nook namespace stays `--nook-*` scoped to companion/Office.
4. Do not add `ThemeColorKey`s or change strict theme normalization without a versioned migration. Do not put new tokens only in component CSS or coverage CSS — every referenced var must be defined in `tokens.css`/`theme-css.ts` or `theme-coverage` fails.
5. New CSS uses only `var(--…)` or `color-mix(in srgb, var(--…) …, transparent/var(…))`; raw numeric colors, raw `black`/`white` outside documented shadow/overlay mixes, native `<select>`, `scrollbar-width: thin`/`scrollbar-color` and non-logical properties in new sheets are out.

**Alias map (keep both sides in #11)**

| Legacy / current | Canonical target |
|---|---|
| `--stage` | `--bg` |
| `--panel` | `--surface` |
| `--panel-soft` | `--bg-elevated` / purpose-specific `--code-bg`/`--input-bg` |
| `--panel-raised` | `--surface-active` (also `--overlay`) |
| `--hover` | `--surface-hover` |
| `--selected` / `--selected-bg` | `--selection` |
| `--dim` / `--faint` | `--text-dim` / `--text-faint` |
| `--muted` | `--text-muted` (new additive alias, runtime-derived) |
| `--cobalt` | `--accent` (keep `--info` semantic separate) |
| `--lavender` | `--accent-alt` |
| `--accent-strong` | `--accent-soft` |
| `--on-accent` | `--accent-contrast` |
| `--rose` / `--error` | `--danger` |
| `--teal` | `--success` |
| `--amber` | `--warning` |
| `--error-tint` / `--teal-tint` | `--danger-tint` / `--success-tint` (add warning/info tints) |
| `--hairline*` | keep permanently or alias to `--border-subtle*` after deciding `--border` semantics |
| `999px` raw | `--radius-pill` |
| 5–7px raw | `--radius-xs` (candidate 6px) |
| raw `ui-monospace,…` | `--font-mono` |

**Candidate scales** (ratify against the visual matrix before broad codemod; these are proposals, not current facts):

- Spacing: `--space-2xs: 2px`, `--space-xs: 4px`, `--space-sm: 8px`, `--space-md: 12px`, `--space-lg: 16px`, `--space-xl: 24px`, `--space-2xl: 32px` (observed 5/6/9/10/14/18/20px values need mapping or half steps).
- Type: `--text-2xs`…`--text-3xl` in rem, `--leading-tight/normal/relaxed`, `--weight-normal/medium/semibold/bold`; keep user IDE font size px-local.
- Radii: add `--radius-xs` and `--radius-pill`; existing `sm`/`radius`/`lg`/`xl` stay. Emit from theme geometry only if radius style should affect them; otherwise document fixed primitives.
- Motion: `--duration-fast: 120ms`, `--duration-base: 140ms`, `--duration-slow: 180ms`, `--duration-slower: 260ms`; add `--ease-out`/`--ease-in-out` only for observed literals; `--ease` stays the signature curve.
- Elevation: keep existing shadows/glows; add `--shadow-ink` (runtime-derived) so raw shadows can become `color-mix(in srgb, var(--shadow-ink) 48%, transparent)`.
- Z-index layers: `--z-base: 0`, `--z-dropdown: 30`, `--z-sticky: 40`, `--z-popover: 70`, `--z-topbar-popover: 90`, `--z-modal: 300`, `--z-modal-top: 310`, `--z-toast: 340`, `--z-reader: 350`, `--z-select: 360`, `--z-visual-capture`/`--z-model-router` (resolve 1200 collision explicitly), `--z-preview: 9000`, `--z-confirm: 10050`, `--z-permission: 10100`. Keep tested ordering unchanged.
- Syntax: optionally add `--syntax-*` aliases mapped to existing accent/state tokens (no new stored keys) or defer to #12.

**Decision items before coding #11:** (a) make `tokens.css` `--border`/`--border-strong` match `NOCTURNE_TOKEN_DEFAULTS` and move translucent lines to `--hairline*` (recommended for parity; needs visual sign-off); (b) align the contrast docs claim with implemented checks or extend checks to include `--muted`/states; (c) decide whether density becomes token-driven or stays selector overrides; (d) decide `window.confirm` migration vs static baseline.

## 3. Component & primitive map

### Screen / surface inventory

- **App chrome & chat:** TitleBar, TopBar, Sidebar, composer card + Nook companion, Chat message list/thread, TodoStrip, ContextRing/Context modal, Command Deck, Browser panel, Terminal panel, Right rail panels, IDE workbench overlay/window, Swarm panel/board/office, media lightbox, toasts, error banner.
- **Settings:** 18 categories / 62 sections in the large two-column modal (General, Appearance & Themes, Focus & Coach, Language & Region, Chat & Composer, Agent & Delegation, Routines & Automations, Models & Providers, Permissions & Sandbox, Secrets & Vault, Memory & Context, Extensions, Integrations, Editor & IDE, Voice & Speech, Accessibility & Reading, Remote Access, Data, Diagnostics & About); planned shells remain only for future backlog areas.
- **Feature modals/overlays:** 36 ModalHost kinds; 16 files use `ModalShell` (ProviderHub, Doctor, Settings, ThemeStudio, Profiles, FocusSession, Workbench, Inbox, Help, What's New, Onboarding, CommandDeck, Stage, Chronicle, compaction note, panel modals); 9 custom overlays outside `ModalShell` (Recall, Rewind, Flight Recorder, Spotlight, Quick Capture, Visual Capture, PermissionPrompt, ExtensionDialogHost, ReaderOverlay) plus `MediaLightbox`.
- **Responsive:** shared breakpoints in use: 1320/1120/980/900 (shell), 1024/760/600 (settings/features), 1120/960/660 (IDE), max-height 640/700/680 (visual capture/help/accessibility/spotlight). At 1440×920 modal max-height 86vh; at 1024×600 effective ~968×544 and settings modal capped ~516px tall.

### Primitive audit (canonical vs gaps)

| Pattern | Canonical | Gaps / duplication |
|---|---|---|
| Buttons | `.btn`, `.btn-primary`, `.btn-ghost`, `.btn-danger`, `.btn-small`, `.icon-btn` | **`.btn-accent` is used 16× in 11 components but has no CSS rule** (renders bare `.btn`); `Panels.tsx` uses bare `btn btn-small`; feature one-offs (`.composer-send-btn`, `.window-btn`, `.focus-start-btn`, `.quick-capture-*`, `.ide-btn-accent`, etc.) remain feature-specific. |
| Inputs / textareas | `.text-input`, `.text-area`, `.editor-area`, `.modal-search` | ~10 per-feature input skins; duplicated search boxes (`.settings-search`, `.spotlight-search`, `.recall-search-box`, `.help-search`, `.inbox-search`, `.workbench-file-search-wrap`, `.memory-search-row`, `.browser-omnibox`, `.browser-find-bar`). |
| Select | `HarnessSelect` (35 usages/17 files; 14 pinned by `native-controls`) + `ChipSelect` (3 composer uses) + custom dropdown menus | **No default trigger skin** (`.harness-select-trigger` is layout/focus only); each site styles itself; dead `.harness-select` wrapper selector in `model-router.css`; ModelRouter/Routines/Language trigger gaps; second menu implementation `ChipSelect`; no native `<select>` (compliant). |
| Toggles / checkboxes | `.toggle` (mixed `aria-pressed` buttons and `role="switch"`), feature variants `.router-toggle`/`.routine-toggle`/`.voice-toggle`/`.remote-toggle`/`.perm-preset-toggle` | Semantics split (`aria-pressed` vs `role="switch"`), `.toggle span` uses physical `left: 2px`/`translateX(16px)` with **no RTL override**; 7 native checkboxes styled ad hoc; `.vault-env-toggle` native checkbox. |
| Modals / confirmations | `ModalShell` (focus trap/restore/layers), `dialog-focus.ts` (`useDialogFocus`), `ConfirmDialog` (alertdialog, Cancel focus) | Recall/Rewind/FlightRecorder lack Tab trap/focus restore; 7 bespoke alertdialogs duplicate `ConfirmDialog` (vault, router, remote, access-vault, routine, plugin, rewind confirm; Rewind lacks aria-modal/focus trap); Plugins confirm uses custom key handling; direct `.modal-overlay` markup in 9 overlays + Sidebar. |
| Cards / heroes | `.settings-section`, `.stat-card` only | Every feature defines its own hero/card recipe (`.remote-hero/.remote-card`, `.vault-hero`, `.router-hero/.router-rule-card`, `.voice-hero`, `.focus-start-card`, `.plugins-card`, etc.) with repeated gradient/border/padding/radius values. |
| Badges / pills / chips | `.badge`, `.badge-accent`, `.badge-success/warning/error` | Many feature pills/chips (profile, git, swarm, voice status, vault status, updates version, recall tag, inbox pill, focus phase, queue/attachment chips). |
| Tabs / segmented | `.segmented` (pressed buttons) | Real tablists hand-built per screen (settings, memory, git, recall, help, terminal, browser, ide, workbench, flight filters, swarm view switch, visual tabs, office drawer) with mixed `aria-pressed` vs `role=tab` semantics. |
| Empty states | `chat/EmptyState` (chat hero) + local `GitPanel` EmptyState | ≥18 ad-hoc `.modal-empty`/`.panel-empty`/`.rail-empty`/feature-empty variants. |
| Errors / alerts / toasts | `.toasts`/`.toast`, `.error-banner` (global RPC) | Per-feature error classes (~20), inconsistent inline error markup; `role="alert"` on some. |
| Spinners / progress | `Spinner`; only **4** `role="progressbar"` sites (ModelRouter, FocusCoach, TitleBar, Updates) | Other bars are plain divs/inline widths without aria values (`ContextBreakdown`, `Panels`, `SwarmPanel`, `ToolCard`, `UpdatesSettings`). |
| Color / range / native | Native `input[type=color]` (ThemeStudio, NookThemeEditor), `input[type=range]` (compaction, chronicle) | No shared ColorField/RangeField; styles differ; native checkbox/range/color allowed by policy. |
| Code/path/LTR & diff | `.markdown pre/code`, `.code-block`, `.inline-code`, `.tool-output-pre`, `.terminal-output`, `.ide-editor-*`, `.git-diff-*`, `.diff-view`, `.stage-diff` | Four independent diff renderers (unify via styling/tokens only, not DOM); selective RTL `dir=ltr` lists; `.menu-shortcut` uses physical margin/padding-left. |
| Inline styles | 94 `style={{…}}` across 25 files | Mostly dynamic geometry/percent/canvas; smells: repeated NookFigure positioning, ThemeStudio hex fallbacks, ContextBreakdown bar styling. |

### Accessibility / i18n hotspots to fix in #11–#12

1. Focus management: wire `useDialogFocus`/layer stack into Recall, Rewind, Flight Recorder and custom overlays without changing DOM classes; make Rewind confirm a real alertdialog; migrate bespoke alertdialogs to `ConfirmDialog` with class passthrough.
2. TopBar `.context-ring-btn` has `title`/percent only — add `aria-label`.
3. Progress bars without `role="progressbar"`/`aria-valuenow/min/max`; add primitive + migrate.
4. Toggle semantics split and RTL knob; align on a single primitive with `aria-pressed`/switch choice documented.
5. `.menu-shortcut` physical margin/padding-left; new CSS must use logical properties.
6. Newer modals with hardcoded English strings (Stage, Chronicle, Rewind, Flight Recorder, Recall filters, EmptyState/TodoStrip) surface untranslated in 12 locales; decide #12 i18n scope (UI English default is satisfied, parity keys remain 2733).
7. Tiny label fonts (0.61–0.72rem) combined with `--faint`/`--dim`; type scale + contrast rules should cover them.
8. Reduced motion: global guard exists in `base.css` + per-feature blocks; keep JS/canvas animations using the global data attribute/media query pattern.

### Stable class & eval contract inventory (do not rename)

- **Hard source-level:** `native-controls` (no `<select>/<option>`; scrollbar rules; HarnessSelect API/portal/keyboard/14 pinned sites), `theme-coverage` (main.tsx import order, 94 vars, coverage selectors/order/z-order/RTL/reduced-motion), `settings-registry` (18/62 ids/order/icons/shell flags), `visual-context`/`help-backend`/`stt-backend` feature CSS contracts.
- **UI eval selector families:** `.composer-*`, `.chip-select-*`, `.topbar-*`, `.titlebar-*`, `.session-*`, `.todo-strip*`, `.modal-*`, `.settings-*`, `.perm-*`, `.updates-*`, `.voice-*`, `.remote-*`, `.routine-*`, `.router-*`, `.vault-*`, `.access-vault-*`, `.plugins-*`, `.plugin-confirm-dialog`, `.profile-*`, `.nook-*`, `.nook-preset*`, `.nook-color-*`, `.recall-*`, `.rewind-*`, `.flight-*`, `.spotlight-*`, `.quick-capture-*`, `.inbox-*`, `.visual-*`, `.focus-*`, `.ide-*`, `.swarm-*`, `.office-*`, `.nook-office`, `.git-*`, `.browser-*`, `.stage-*`, `.chronicle-*`, `.theme-studio-*`, `.theme-preview-*`, `.help-*`, `.onboarding-*`, `.whats-new-*`, `.reader-*`, `.a11y-*`.
- **Pattern:** new shared primitives must accept/pass through feature class names and keep DOM roles/aria/data attributes that UI evals query.

### Target primitive library & migration order

**Target components:** `Button` (`.btn` + accents/sizes/icon), `HarnessSelect` default skin + `.harness-select` wrapper, `Toggle` + `Checkbox`, `ConfirmDialog` extension (class passthrough), `Field`/`SearchInput`, `Badge`, `Tabs`/`Segmented`, generic `EmptyState`, `ProgressBar`, `Alert`/`InlineError`, `Card`/tokens-only panel styling, `ColorField`, `RangeField`, `LtrText`. Existing `ModalShell`, `dialog-focus`, `Spinner`, `Toasts`, `HarnessSelect` internals stay canonical.

- **P0 (#11, low risk):** fix `.btn-accent` CSS + bare `.btn-small`; add HarnessSelect wrapper/default trigger skin and dead wrapper fix; fix `.toggle` RTL + semantics; add focus trap/layer wiring to Recall/Rewind/Flight and custom overlays (DOM/classes preserved); `.context-ring-btn` aria-label; progressbar aria on plain bars; token additions + alias/high-contrast completeness; ThemeStudio fallbacks read `NOCTURNE_TOKEN_DEFAULTS`.
- **P1 (#11):** extract `EmptyState`, `Field`/`SearchInput`, `Badge`, `Checkbox`, `ColorField`/`RangeField`, `ProgressBar`; migrate settings sections/features while keeping old class aliases; replace repeated NookFigure inline positioning and ThemeStudio hex fallbacks; migrate newer CSS raw radii/type/spacing/monospace stack to tokens in low-risk order (`plugins`, `context-breakdown`, `ide`, `visual-capture`, `secrets-vault`, `access-vault`, `remote`, `accessibility`, `routines`, `voice`, `model-router`, `focus`, `help`, `updater`, `spotlight`, `settings-v3`).
- **P2 (#12):** adopt `ConfirmDialog` for 6 settings alertdialogs + Rewind with class passthrough; consolidate toggle variants; normalize tabs/segmented semantics; unify search boxes visually; prune dead CSS (`.right-rail`, legacy select focus rules) only after grep confirms no consumers/evals.
- **Do not refactor:** `signature.css` art/NookOffice/NookFigure pose animations; Nook state machine; IDE editor internals; Terminal xterm; Mermaid/Markdown pipeline; MediaLightbox; LogoMark; HarnessSelect portal positioning; permission overlay z-order; `theme-coverage.css` last-layer design; any eval-pinned class/count.

## 4. Enforcement & visual matrix plan (for #13)

### Existing coverage and gaps

- **Covered today:** import order pairwise checks, theme var mapping/non-empty, coverage-layer undefined vars, 15-sheet raw palette scan, coverage required selectors, single z-order assertion, 15-check token contrast/audits, 8 built-ins, Forest Terminal recolor, RTL/Arabic/LTR code, 1024×600 fit, reduced motion for Nook/Reader, HarnessSelect/scrollbar contract, settings persistence, native-control absence.
- **Gaps:** full 23-sheet import graph/adjacency; undefined vars outside `theme-coverage.css`; raw color scan missing `ide/spotlight/routines/updater/rtl`; raw TS/TSX color allowlist; spacing/type/radius/duration/z-index token enforcement; full Nocturne parity (`--border`/`--border-strong`+all keys); computed/rendered contrast; light-theme runtime fixture; `window.confirm`/modal primitive consistency; stable contract registry; resting Nook blur/backdrop assertions; visual regression/matrix; stale README manifest counts (129 vs 131 baseline; resolved in #13 to 133).

### `design-tokens` unit eval (proposed, 60s, no Electron/network)

Bundle `theme-spec.ts`/`theme-css.ts` with esbuild as `theme-coverage` does; read CSS/TSX as text, strip comments, use exported constants instead of regex-parsing token values:

1. Exact stylesheet graph: all 23 CSS files imported exactly once in the documented order; `rtl.css` immediately before `theme-coverage.css`; coverage last.
2. Token reference integrity for **all** stylesheets: every `var(--x)` resolves from `tokens.css` + `themeToCssVars(NOCTURNE)` + emitted vars + local declarations + documented dynamic vars, or has a valid fallback; report `file:line — var`.
3. Nocturne parity: all 25 semantic keys + geometry radii vs `tokens.css` (fail or explicitly document the `--border`/hairline exception); alias equivalences (`--surface==--panel`, `--danger==--rose`, etc.).
4. Duplicate/conflicting declarations and alias cycles in `tokens.css`.
5. Raw color policy in CSS: all sheets except `tokens.css`/`signature.css`; reuse palette-literal policy; named `black`/`white` only in documented shadow/overlay `color-mix`; allow transparent/currentColor/color-mix vars.
6. Raw color policy in TS/TSX with allowlist: `theme-spec.ts`, `nook-theme.ts`, `LogoMark.tsx`, `VisualCapture.tsx`, `TerminalSession.tsx`/`MermaidBlock.tsx` only `cssToken("--x", "#hex")` fallback calls, `index.html`; migrate or baseline `ThemeStudio.tsx` fallbacks.
7. Z-index allowlist table enforcing permission > remote confirm > preview > router/visual > reader > toast > modal/top > chrome; new numeric layers must be added to table.
8. Reduced-motion/base guards + resting Nook no `filter`/`backdrop-filter` and no rest-pose `animation`; `.nook-office.is-paused` guard.
9. Contrast contract alignment: either extend `THEME_CONTRAST_CHECKS` (e.g. `muted` at 7:1) and assert ratios, or align docs; `theme-spec` remains owner of color math.

**Manifest:** new unit case → **133 cases (83 unit, 1 runtime, 49 UI)** — plan text previously miscounted 132/82; actual manifest arithmetic is 81+2=83 unit; update pinned counts in `docs/testing.md`, `docs/release-ops.md`, `README.md`, `evals/README.md`. Alternatively fold into `theme-coverage`/`native-controls` if keeping old count is required (named case preferred).

### `ui-consistency` static unit eval (proposed) + optional UI matrix

- **Static unit (60s):** baseline/migrate `window.confirm`/`alert`/`prompt` (measured baseline 16 calls across 8 files; plan text originally said 15), modal/overlay primitive registry, inline style literal ban outside allowlist, stable attribute/class registry (data-theme/color-scheme/density/contrast/focus-mode/reduced-motion/reading attrs etc. referenced by evals), base reduced-motion guard, `index.html` splash allowlist.
- **Optional `ui-consistency-ui` (UI, ~300s, one Electron launch, headless):** 10 core screens (Chat, Settings→Appearance, Theme Studio, Spotlight, Help/Onboarding, IDE, Focus Session, Permission Prompt, Mission Control/Swarm, Visual Capture) × themes (Nocturne, Forest Terminal, light custom fixture saved via `themes.save`), Arabic RTL variants, 1024×600 variants, high-contrast + compact + reduced-motion states. Matrix ~35–45 screenshots default; optional `PI_NOOK_VISUAL_MATRIX=builtins` adds 8 built-ins × 4 screens (~32 more). Artifacts nested under `evals/reports/artifacts/<run-id>/visual-matrix/<screen>__<theme>__<locale>__<viewport>__<state>.png` via `artifactPath`.
- **Gates:** Phase 1 screenshots are diagnostic only; DOM/computed assertions gate (theme vars match active theme, no overflow, zero native selects, zero idle animations, required attrs/classes, reduced-motion/computed contrast/high-contrast diff, RTL/LTR code, zero console errors). Phase 2 optional baseline diff via existing pure-Node `electron/vision.ts comparePngBuffers` with `PI_NOOK_VISUAL_UPDATE`/`PI_NOOK_VISUAL_DIFF`, DSF=1, threshold 24 / ≤1.5% changed, never for embedded browser/desktop capture. No new dependencies; CI stays unit-only (20-min budget, no UI).

## 5. Risks, pitfalls and exception allowlist

- **Parity changes are product-visible:** fixing `--border`, `--accent-border`, `--muted`, gradients or shadow ink changes default Nocturne or other themes; capture visual matrix before/after and update tests deliberately.
- **Broad test coupling:** 557-check `theme-coverage`, 452-check `theme-spec`, 179-check `themes-backend`, 628-check `design-tokens`, 792-check `ui-consistency`, UI computed-var tests (`--stage`, `--dim`, `--faint`, `--accent-strong`, `--nook-*`) fail if legacy names/values are removed; keep aliases.
- **Theme schema:** strict `normalizeThemeTokens` rejects missing/extra keys; never add stored keys without migration.
- **Coverage shadowing:** `theme-coverage.css` is imported last and overrides core selectors; changing `app.css`/feature CSS without checking coverage may have no visible effect; new vars referenced there must be defined.
- **Scale changes:** raw radii/spacing/type do not fit a small scale cleanly; convert px→rem only with font-scale/layout checks; ratify on visual matrix.
- **Contrast:** 15 checks don't cover `--muted`/tints/selection/overlay/code/input; custom light themes and high contrast may reveal failures (especially `--muted` not overridden).
- **Headless/visual limits:** embedded-browser headless screenshots are fixed via native rect `capturePage` + clipped/no-clip CDP fallback (`browser` headless + full UI 49/49 pass); `desktopCapturer`, real desktop capture, TinyASR/whisper.cpp and microphone flows still need a visible desktop/local binaries. Pixel baselines remain optional (diagnostic-only, tolerance/per-platform gating, animations/carets/timestamps determinism).
- **False positives:** 94 inline styles and intentional art/canvas/brand assets need explicit allowlist; distinguish CSS chrome from content/canvas/brand.
- **Manifest/doc counts** are pinned by `release-tooling` (five current markers + manifest integrity); update docs and the eval in the same change when adding cases.
- **Dead CSS cleanup** (`.right-rail`, legacy select focus rules) only after grep + eval-contract verification.

**Exception allowlist for enforcement:** `src/styles/tokens.css` (defaults/aliases), `src/styles/signature.css` (art/legacy baseline; never edited for theme coverage), `index.html` (boot splash), `src/lib/theme-spec.ts` and `src/lib/nook-theme.ts` (seed/default source), `src/components/LogoMark.tsx` (brand SVG), `src/components/VisualCapture.tsx` (annotation/redaction canvas), `TerminalSession.tsx`/`MermaidBlock.tsx` only `cssToken` fallback literals, black/white `rgba()`/`#000`/`#fff` in shadow/overlay alpha only, dynamic data-bound swatches (`NookThemeEditor`, theme preview), dynamic geometry inline styles.

## 6. Key evidence anchors (baseline `f380014`)

- Stylesheet order: `src/main.tsx:8-30`; tokens: `src/styles/tokens.css:5-115`; theme defaults/checks/builtins: `src/lib/theme-spec.ts:44-80,502-517,624-662,818-955,992-1037`; runtime vars: `src/lib/theme-css.ts:64-165,225-251`.
- Coverage contracts: `evals/cases/theme-coverage.mjs:63-92,95-212,214-276,278-359,460`; `native-controls.mjs:26-109`; `theme-spec.mjs:34-44,191-230`; `settings-registry.mjs`; UI computed-var checks in `settings-ui.mjs:1022-1183`, `git-stats-ui.mjs`, `nook-theme.mjs:147-170`.
- Primitive gaps: `.btn` rules `app.css:190-259` vs 16 `.btn-accent` component sites; `HarnessSelect.tsx` + `app.css:6119-6160` + dead `model-router.css:1100-1115`; `.toggle` `app.css:3302-3328`; modal focus `ModalShell.tsx`, `ConfirmDialog.tsx`, `dialog-focus.ts`, `RecallModal.tsx:201-213`, `RewindModal.tsx:281-287`, `FlightRecorderModal.tsx:266-270`; alertdialogs listed in §3.
- Theme/parity: `tokens.css:53-57` vs `theme-spec.ts:641-642`; `theme-css.ts:72,97-165,225-232`; high contrast `settings-v3.css:391-401`; `docs/design.md:3`.
- Visual/artifact plumbing: `evals/lib/electron.mjs:91-96,187-190`; `electron/vision.ts:192-253`; `.github/workflows/evals.yml:11,25,31,33`; known offscreen limits `docs/testing.md:17`.

## 7. Next steps

1. **#11 Normalize tokens & primitives:** decide `--border`/contrast/density/window.confirm items; add full parity test + visual baseline; add token scales/aliases/high-contrast completeness; fix P0 primitives (`.btn-accent`, HarnessSelect skin/wrapper, toggle RTL/semantics, focus traps, aria-label/progressbar, ThemeStudio defaults); migrate newer CSS to tokens in low-risk order.
2. **#12 Normalize components & screens:** extract/migrate P1 primitives with class-preserving aliases; adopt `ConfirmDialog` for bespoke alertdialogs; normalize tabs/segmented/search/empty/error patterns; keep stable hooks and eval contracts; do not touch high-risk art/editor/markdown/terminal code.
3. **#13 Enforcement & visual matrix:** implement `design-tokens` (+ static `ui-consistency` and optional `ui-consistency-ui` matrix), update manifest counts/docs, keep CI unit-only, iterate on real failures before freezing baselines.
