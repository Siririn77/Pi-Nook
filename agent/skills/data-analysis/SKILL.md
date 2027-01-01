---
name: data-analysis
description: Analyze datasets, logs, metrics or structured files and produce reproducible findings. Use when the user asks to inspect CSV/JSON/log data, compute statistics, compare cohorts, find anomalies or build a summary with charts/tables.
license: MIT
---

# Data analysis

## Start with the data

1. Locate files/sources and inspect schema + size (`ls -la`, `head`, `wc -l`, `file`); don't load huge files into memory blindly.
2. Check encoding, delimiters, headers, nulls, duplicates, timezone/date formats, units and suspicious sentinel values before computing.
3. Clarify the question/metric and definitions (population, filters, denominator) if ambiguous; state assumptions you make.

## Reproducible computation

- Prefer scripts in a temp dir or a project-appropriate location (don't clutter the repo unless asked) using available runtimes (python3, node, SQL/sqlite3, jq).
- Read inputs immutably; write outputs to a new file; never overwrite source data.
- Show exact filters and calculations; keep intermediate counts to validate (rows in/out, dropped nulls).
- For big data, stream/sample first; use aggregations rather than full dumps; watch memory/time limits.
- Cross-check key numbers with a second method when reasonable (e.g., totals vs group sums); report uncertainty/ranges, not false precision.
- Handle privacy: don't print secrets/PII unnecessarily; redact sensitive columns in outputs and memory.

## Presenting results

- Lead with the answer: 2–5 key findings, then supporting table/chart and method notes.
- Include a concise table with units and sample sizes; if generating charts, use project/workspace-relative images (or Mermaid for simple diagrams) and meaningful captions.
- Distinguish correlation from causation; call out confounders/anomalies and missing data.
- Report limitations and what you did not verify. Keep raw outputs in files and reference paths.

## Verification

Re-check totals/edge cases, rerun the script to confirm reproducibility (deterministic seed if sampling), and ensure no temp files or modifications remain in the workspace unless the user asked for them.
