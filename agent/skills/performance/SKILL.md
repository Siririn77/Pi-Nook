---
name: performance
description: Find and fix performance problems with measurement-first profiling, careful optimization and regression verification. Use when the user reports slowness, high CPU/memory, large bundles, slow startup, rendering jank or repeated I/O.
license: MIT
---

# Performance

Measure first, optimize the bottleneck, verify improvement and check for regressions.

## Diagnose

1. **Define the symptom:** operation, input size, environment, expected vs actual timing/memory/CPU; reproduce with a consistent scenario.
2. **Measure before changing:** use available profiling/logging/benchmarks (repo perf/smoke scripts, `time`, Node `--cpu-prof`/`--prof`, browser performance panel, React profiler, bundle analyzer). Capture a baseline number and the hot path.
3. **Find the dominant cost:** don't micro-optimize cold code. Look for repeated I/O/parsing/scans, algorithm complexity, unbounded concurrency/serial awaits, large payloads, unnecessary re-renders, polling, synchronous heavy work on startup/main thread.

## Common wins (in rough order)

- Eliminate redundant work: cache parsed configs by mtime/size, reuse loaded modules, batch IPC/filesystem calls, memoize pure computations with clear invalidation.
- Avoid N+1: single read/query instead of loop; stream where payloads are large; cap file scans (counts/depth) with clear diagnostics.
- Async correctness: parallelize independent awaits (`Promise.all`) but limit concurrency; never block event loop with sync heavy work on hot paths.
- UI rendering: stable keys, memoized components, virtualize long lists, avoid layout thrash (batch DOM reads/writes), CSS transforms/opacity for animation, debounce input.
- Startup: lazy-load non-critical modules, defer heavy discovery, avoid scanning big directories on boot, keep bundled runtime lean.
- Data/network: pagination/limits, compression, caching headers, timeouts, abort controllers.

## Safety and verification

- Never trade correctness, security guards or atomic writes for speed (e.g. don't remove validation/locks).
- Keep behavior and API stable; add/keep tests for cache invalidation and edge cases.
- Re-measure with the same setup; report baseline vs after with concrete numbers and variance (run multiple attempts).
- Run relevant tests/typecheck; check memory/cleanup (no leaked listeners/timers/processes/temp files).
- If the bottleneck is external/unknown, say so and list what instrumentation is needed next.
