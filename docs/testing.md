# Testing and evals

```bash
npm run typecheck
npm run build
npm run eval:unit          # 40 deterministic unit cases
npm run eval:runtime       # runtime smoke
PI_NOOK_EVAL_HEADLESS=1 npm run eval:ui
npm run smoke:rpc          # PI_NOOK_SMOKE_CLEAN=1 node scripts/rpc-smoke.mjs
npm run perf:smoke
npm run eval:modes:real    # live 2-model mode/Sole/Swarm gate (uses local credentials)
```

- Evals are deterministic and use mock providers / temp repos; no paid API calls in `npm run eval`.
- Headless mode (`PI_NOOK_EVAL_HEADLESS=1`) hides/focuses off the window (`offscreen`, no taskbar/notification) so runs do not flicker the desktop or steal focus. Set `PI_NOOK_EVAL_OFFSCREEN=0` to disable offscreen rendering for compositor-sensitive debugging.
- UI evals `browser` and `rich-media` depend on embedded Chromium compositing/lazy media; verify them on a visible display when changing browser/media code (documented in `evals/README.md`).
- `evals/cases/` has targeted cases for modes, prompt/context snapshots, permissions/sandbox, providers, doctor, Settings 2.0, permission prompt, stage, chronicle, vision diff, profiles, background processes and more. See `evals/README.md` for the full manifest.
- `settings-ui` covers Settings 2.0 (two-column layout, six categories, tab keyboard navigation, preserved sections, 1024×600 fit, focus trap); `permission-prompt-ui` covers Permissions & Sandbox editing (modes, tool rules, bash presets + command test, sandbox, dirty/save/reset) and Permission Prompt actions/queue/redaction; `permissions` covers the policy engine, bash parser, store 0600/atomic, session approvals, sandbox argv and path guards; `nook-ui` asserts Nook's bottom anchor stays stable (≤1px) when the composer grows or the queue bar appears.
- Reports land in `evals/reports/` (git-ignored).
- `npm run eval:modes:real` scenarios (12 per model): ask/plan/build awareness + behavior, mid-conversation switches, compaction, restart persistence, Sole guard, Swarm orchestration, tiny negative, fresh-session first-turn matrix for all six Ask/Plan/Build × Sole/Swarm combinations, delegation/mode switch cycles, and natural-language awareness answers (English/Russian). Gate thresholds: awareness ≥ 0.90, behavior ≥ 0.90, Swarm first-action ≥ 0.90, zero Sole leaks/tiny failures. Latest gate: 76/76 steps, awareness 56/56, behavior 12/12, Swarm 2/2.
