---
name: technical-docs
description: Write and update technical documentation such as README, guides, API references, ADRs, CHANGELOG entries, inline comments and migration notes. Use when the user asks for docs, explanations, examples or to sync documentation with code changes.
license: MIT
---

# Technical documentation

Documentation is part of the change: accurate, scannable and grounded in verified behavior.

## Before writing

- Read the code/config/scripts you are documenting; verify commands, option names, defaults, paths and limits. Never document invented flags or behavior.
- Identify the audience and doc type (quickstart, how-to, reference, explanation, changelog). Match existing tone, heading style, terminology and language rules in the repo.
- Check repo constraints: some projects require English docs, specific files to update, or forbid editing docs without request.

## Structure

1. **Lead with the task:** what the reader gets and why, in 1–3 sentences.
2. **Prerequisites & exact commands:** copy-pasteable, correct, tested; note platform differences.
3. **Examples:** minimal working example first, then realistic variations. Show inputs and expected output where helpful.
4. **Reference tables:** options/fields with types, defaults, constraints and security notes.
5. **Limits, errors and troubleshooting:** common failure modes and fixes; what is unsupported.
6. **Security/privacy:** what data is stored/where, secret handling, trust/sandbox caveats.

## Style

- Short sentences, active voice, imperative steps; one idea per paragraph/step.
- Consistent code fences and path notation; avoid screenshots when text suffices.
- No fluff, no marketing superlatives, no duplicate explanations across sections; link instead.
- Keep model-facing prompt material strictly English.
- Don't paste secrets or real API keys in examples; use placeholders like `<your-api-key>`.
- Update stale docs in place and mark deprecated behavior clearly with migration steps.

## Verification

- Re-read the rendered Markdown for broken links/anchors, wrong commands, stale names.
- If commands changed, run them (or dry-run) before documenting.
- Keep docs in sync with code: mention every changed/added option or removed behavior; report files touched and what was verified.
