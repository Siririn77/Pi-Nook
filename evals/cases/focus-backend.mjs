/**
 * focus-backend — Focus Sessions backend contract:
 * storage `<configRoot>/focus-sessions.json` (0700 dir / 0600 atomic, 1 MB,
 * max 200 history, corrupt fallback), timestamp-based start/pause/resume/
 * finish/stop/break/skip, completed vs abandoned history, restart sweep,
 * today/week/streak stats, validation/path guards/secret rejection and no
 * prompt bodies stored.
 */
import { build } from "../../node_modules/esbuild/lib/main.js";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, chmodSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const assert = (cond, msg) => {
  if (!cond) throw new Error("ASSERT: " + msg);
};
let checks = 0;
const ok = (cond, msg) => {
  assert(cond, msg);
  checks += 1;
};

const tmp = mkdtempSync(path.join(os.tmpdir(), "focus-backend-"));
const bundleFile = path.join(tmp, "focus.mjs");
const configRoot = path.join(tmp, "config", "pi-nook");
const storeFile = path.join(configRoot, "focus-sessions.json");
const modeOf = (file) => statSync(file).mode & 0o777;
const readStore = () => JSON.parse(readFileSync(storeFile, "utf8"));

function expectThrow(fn, code, label, re) {
  let err = null;
  try {
    fn();
  } catch (error) {
    err = error;
  }
  ok(err instanceof Error, "throws: " + label);
  ok(err && err.code === code, `${label} code ${code} (got ${err ? err.code : "none"}: ${err ? err.message : ""})`);
  if (re) ok(err && re.test(err.message), `${label} message matches ${re}: ${err ? err.message : ""}`);
}

const pad = (n) => String(n).padStart(2, "0");
const localDay = (base, deltaDays, hour = 10) => {
  const d = new Date(base);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + deltaDays, hour, 0, 0, 0).getTime();
};
const MIN = 60_000;

try {
  await build({ entryPoints: ["electron/focus.ts"], bundle: true, format: "esm", outfile: bundleFile, platform: "node" });
  const focus = await import(pathToFileURL(bundleFile).href);
  const {
    FOCUS_SCHEMA_VERSION,
    FOCUS_MAX_HISTORY,
    FOCUS_MAX_FILE_BYTES,
    FOCUS_MIN_MINUTES,
    FOCUS_MAX_MINUTES,
    FOCUS_DEFAULT_MINUTES,
    FOCUS_DEFAULT_BREAK_MINUTES,
    FocusError,
    containsFocusSecret,
    focusFilePath,
    viewActive,
    computeFocusStats,
    getFocusSnapshot,
    getFocusStats,
    sweepExpiredFocus,
    startFocus,
    pauseFocus,
    resumeFocus,
    finishFocus,
    stopFocus,
    startBreak,
    skipBreak,
    clearFocusHistory,
    listFocusHistory,
  } = focus;

  // 1. Constants + path guards.
  ok(FOCUS_SCHEMA_VERSION === 1, "schema version is 1");
  ok(FOCUS_MAX_HISTORY === 200, "max history is 200");
  ok(FOCUS_MAX_FILE_BYTES === 1024 * 1024, "store max is 1 MB");
  ok(FOCUS_MIN_MINUTES === 5 && FOCUS_MAX_MINUTES === 180 && FOCUS_DEFAULT_MINUTES === 25, "focus minutes bounds 5..180 default 25");
  ok(FOCUS_DEFAULT_BREAK_MINUTES === 5, "default break is 5 minutes");
  expectThrow(() => focusFilePath(""), "EINVAL", "empty configRoot rejected");
  expectThrow(() => focusFilePath("/tmp/bad\0root"), "EINVAL", "NUL configRoot rejected");
  ok(focusFilePath(configRoot) === storeFile, "focusFilePath resolves <configRoot>/focus-sessions.json");
  ok(containsFocusSecret("sk-1234567890abcdef1234567890") && !containsFocusSecret("Focus on the release notes"), "secret detector matches tokens, allows prose");

  // 2. Empty state + start defaults + storage modes.
  const empty = getFocusSnapshot(configRoot, 1000);
  ok(empty.active === null && empty.history.length === 0 && empty.stats.totalSessions === 0, "missing store reads as empty");
  const base = new Date(2027, 0, 6, 10, 0, 0, 0).getTime(); // local Wednesday 2027-01-06 10:00
  const started = startFocus(configRoot, { label: "  Deep work  ", plannedMinutes: 25 }, base);
  ok(started.active && /^foc_[a-z0-9]+$/.test(started.active.id), "generated id looks like foc_<hex>");
  ok(started.active.label === "Deep work" && started.active.plannedMinutes === 25 && started.active.breakMinutes === 5, "label trimmed and defaults applied");
  ok(started.active.startedAt === base && started.active.endsAt === base + 25 * MIN && started.active.pausedTotalMs === 0 && started.active.phase === "focus", "timestamps stored");
  ok(started.active.remainingMs === 25 * MIN && started.active.paused === false && started.active.expired === false, "derived view exposes remaining/total");
  ok(existsSync(storeFile), "focus-sessions.json created");
  ok(modeOf(storeFile) === 0o600, "focus-sessions.json is 0600");
  ok(modeOf(configRoot) === 0o700, "configRoot dir is 0700");
  ok(readdirSync(configRoot).every((name) => !name.endsWith(".tmp")), "atomic write leaves no temp files");
  const disk = readStore();
  ok(disk.version === 1 && disk.active && disk.active.id === started.active.id && Array.isArray(disk.history) && disk.history.length === 0, "disk shape {version:1, active, history:[]}");
  expectThrow(() => startFocus(configRoot, {}, base + 1000), "EBUSY", "second start while active is EBUSY");

  // 3. Validation: minutes, unknown fields, paths, secrets, types.
  const validationRoot = path.join(tmp, "validation-config");
  for (const [label, input, re] of [
    ["low minutes", { plannedMinutes: 4 }, /plannedMinutes/],
    ["high minutes", { plannedMinutes: 181 }, /plannedMinutes/],
    ["fractional minutes", { plannedMinutes: 25.5 }, /plannedMinutes/],
    ["string minutes", { plannedMinutes: "25" }, /plannedMinutes/],
    ["low break", { breakMinutes: 0 }, /breakMinutes/],
    ["high break", { breakMinutes: 61 }, /breakMinutes/],
    ["unknown key", { prompt: "secret prompt body" }, /Unknown focus start field/],
    ["unknown label type", { label: 42 }, /label must be a string/],
    ["relative path", { sessionPath: "relative/session.jsonl" }, /absolute path/],
    ["parent path", { sessionPath: "/tmp/../etc/passwd" }, /parent segments/],
    ["secret label", { label: "api_key=1234567890abcdef" }, /must not contain secrets/],
    ["secret path", { sessionPath: "/tmp/sk-1234567890abcdef1234567890/x" }, /must not contain secrets/],
    ["non-object input", null, /must be an object/],
  ]) {
    expectThrow(() => startFocus(validationRoot, input, base), label.includes("secret") ? "ESECRET" : "EINVAL", label, re);
  }
  ok(getFocusSnapshot(validationRoot, base).active === null && !existsSync(path.join(validationRoot, "focus-sessions.json")), "rejected start never writes storage");
  // Unknown fields are rejected on break input too.
  expectThrow(() => startBreak(validationRoot, { prompt: "nope" }, base), "EINVAL", "unknown break field rejected");
  // stop the original active session from section 2.
  stopFocus(configRoot, base);
  ok(getFocusSnapshot(configRoot, base).active === null, "cleanup stopped active session after validation cases");

  // 4. Start/pause/resume timestamp behavior.
  const cleanRoot = path.join(tmp, "clean-config");
  const s1 = startFocus(cleanRoot, { label: "Write docs", plannedMinutes: 25, breakMinutes: 5 }, base);
  const activeId = s1.active.id;
  const paused = pauseFocus(cleanRoot, base + 10 * MIN);
  ok(paused.active.paused === true && paused.active.remainingMs === 15 * MIN && paused.active.elapsedMs === 10 * MIN, "pause freezes remaining and elapsed");
  ok(JSON.parse(readFileSync(path.join(cleanRoot, "focus-sessions.json"), "utf8")).active.pausedAt === base + 10 * MIN, "pausedAt stored");
  const stillPaused = pauseFocus(cleanRoot, base + 14 * MIN);
  ok(stillPaused.active.pausedAt === base + 10 * MIN && stillPaused.active.remainingMs === 15 * MIN, "second pause is a no-op (no drift while paused)");
  const resumed = resumeFocus(cleanRoot, base + 20 * MIN);
  ok(resumed.active.paused === false && resumed.active.endsAt === base + 35 * MIN && resumed.active.pausedTotalMs === 10 * MIN, "resume shifts endsAt by paused duration");
  ok(resumed.active.remainingMs === 15 * MIN && resumed.active.expired === false, "remaining continues after resume");
  ok(resumeFocus(cleanRoot, base + 21 * MIN).active.endsAt === base + 35 * MIN, "resume while running is a no-op");
  const finished = finishFocus(cleanRoot, {}, base + 35 * MIN);
  ok(finished.finalized && finished.finalized.id === activeId && finished.completed === true, "finish returns finalized entry");
  ok(finished.finalized.actualMinutes === 25 && finished.finalized.plannedMinutes === 25, "completed session actual equals planned after pause/resume");
  const snap = getFocusSnapshot(cleanRoot, base + 36 * MIN);
  ok(snap.active === null, "finish clears active");
  ok(snap.history.length === 1 && snap.history[0].id === activeId, "history keeps session id");
  ok(snap.history[0].breakMinutes === 5 && snap.history[0].phase === "focus" && snap.history[0].label === "Write docs", "history carries label/break/phase");
  ok(modeOf(path.join(cleanRoot, "focus-sessions.json")) === 0o600 && modeOf(cleanRoot) === 0o700, "clean store modes 0700/0600");

  // 5. Finish early (completed) vs stop (abandoned).
  const early = startFocus(cleanRoot, { label: "Early" }, base + 60 * MIN);
  const earlyDone = finishFocus(cleanRoot, { completed: true }, base + 67 * MIN);
  ok(earlyDone.completed === true && earlyDone.finalized.completed === true && earlyDone.finalized.actualMinutes === 7, "finish early records actual minutes and completed=true");
  const abandoned = startFocus(cleanRoot, { label: "Abandoned" }, base + 80 * MIN);
  const stopped = stopFocus(cleanRoot, base + 83 * MIN);
  ok(stopped.completed === false && stopped.finalized.completed === false && stopped.finalized.actualMinutes === 3, "stop records abandoned with actual minutes");
  ok(stopped.finalized.id === abandoned.active.id, "stop finalizes the active session id");
  ok(stopFocus(cleanRoot, base + 90 * MIN).finalized === null, "stop while idle is a no-op");
  expectThrow(() => pauseFocus(cleanRoot, base + 90 * MIN), "ENOENT", "pause without active throws ENOENT");
  expectThrow(() => resumeFocus(cleanRoot, base + 90 * MIN), "ENOENT", "resume without active throws ENOENT");
  expectThrow(() => finishFocus(cleanRoot, {}, base + 90 * MIN), "ENOENT", "finish without active throws ENOENT");
  expectThrow(() => finishFocus(cleanRoot, { completed: "yes" }, base), "EINVAL", "finish completed must be boolean");

  // 6. Break flow: finish focus -> start break -> pause/resume/finish -> skipBreak.
  const breakRoot = path.join(tmp, "break-config");
  startFocus(breakRoot, { label: "Deep work", plannedMinutes: 25 }, base);
  const focusFinished = finishFocus(breakRoot, {}, base + 25 * MIN);
  ok(focusFinished.finalized.phase === "focus" && focusFinished.completed === true && focusFinished.breakMinutes === 5, "finish focus suggests 5-min break");
  ok(focusFinished.active === null, "finish focus leaves no active session until break starts");
  const breakStarted = startBreak(breakRoot, { label: "Deep work", breakMinutes: 5 }, base + 25 * MIN);
  ok(breakStarted.active.phase === "short_break" && breakStarted.active.plannedMinutes === 5 && breakStarted.active.endsAt === base + 30 * MIN, "startBreak creates short_break active");
  const breakPaused = pauseFocus(breakRoot, base + 26 * MIN);
  ok(breakPaused.active.paused && breakPaused.active.remainingMs === 4 * MIN, "break pauses with frozen remaining");
  const breakResumed = resumeFocus(breakRoot, base + 28 * MIN);
  ok(breakResumed.active.endsAt === base + 32 * MIN && breakResumed.active.pausedTotalMs === 2 * MIN, "break resumes and shifts endsAt");
  expectThrow(() => startFocus(breakRoot, {}, base + 29 * MIN), "EBUSY", "cannot start focus while break active");
  const breakFinished = finishFocus(breakRoot, {}, base + 32 * MIN);
  ok(breakFinished.finalized.phase === "short_break" && breakFinished.finalized.completed === true && breakFinished.finalized.breakMinutes === 5, "break finish records break entry");
  ok(breakFinished.finalized.actualMinutes === 5, "break actual minutes 5");
  const longBreak = startBreak(breakRoot, { long: true, breakMinutes: 15 }, base + 40 * MIN);
  ok(longBreak.active.phase === "long_break" && longBreak.active.plannedMinutes === 15, "long break phase supported");
  const skipped = skipBreak(breakRoot, base + 41 * MIN);
  ok(skipped.active === null && skipped.finalized === null, "skipBreak clears active break without history");
  ok(getFocusHistoryCount(breakRoot) === 2, "skipBreak adds no history entry");
  function getFocusHistoryCount(root) {
    return getFocusSnapshot(root, base + 45 * MIN).history.length;
  }
  const skipIdle = skipBreak(breakRoot, base + 46 * MIN);
  ok(skipIdle.active === null && skipIdle.finalized === null, "skipBreak while idle is a no-op");

  // 7. Restart / sweep expired active -> completed; start auto-finalizes expired.
  const restartRoot = path.join(tmp, "restart-config");
  startFocus(restartRoot, { label: "Restart me", plannedMinutes: 15 }, base);
  const beforeSweep = getFocusSnapshot(restartRoot, base + 15 * MIN);
  ok(beforeSweep.active && beforeSweep.active.expired === true && beforeSweep.active.remainingMs === 0, "expired active is reported before sweep");
  const swept = sweepExpiredFocus(restartRoot, base + 20 * MIN);
  ok(swept.finalized && swept.finalized.completed === true && swept.finalized.actualMinutes === 15 && swept.active === null, "sweepExpiredFocus finalizes expired focus as completed");
  ok(sweepExpiredFocus(restartRoot, base + 21 * MIN).finalized === null, "second sweep is a no-op");
  startFocus(restartRoot, { label: "Expired then new", plannedMinutes: 10 }, base + 30 * MIN);
  const startedAfterExpiry = startFocus(restartRoot, { label: "New session", plannedMinutes: 10 }, base + 45 * MIN);
  ok(startedAfterExpiry.finalized && startedAfterExpiry.finalized.label === "Expired then new" && startedAfterExpiry.finalized.completed === true, "start auto-finalizes an expired active session as completed");
  ok(startedAfterExpiry.active && startedAfterExpiry.active.label === "New session", "new session starts after expired finalize");
  // Paused active is never swept/expired.
  pauseFocus(restartRoot, base + 50 * MIN);
  const pausedSweep = sweepExpiredFocus(restartRoot, base + 500 * MIN);
  ok(pausedSweep.finalized === null && pausedSweep.active && pausedSweep.active.paused, "paused active session survives sweep");
  stopFocus(restartRoot, base + 500 * MIN);

  // PERSIST-08: expired sessions swept/auto-finalized after downtime end at
  // endsAt (not reopen wall-clock), keeping day/streak attribution correct.
  {
    const boundaryRoot = path.join(tmp, "boundary-config");
    const lateStart = new Date(2027, 0, 6, 23, 30, 0, 0).getTime();
    const lateEnds = lateStart + 25 * MIN; // 23:55 same local day
    const nextMorning = new Date(2027, 0, 7, 9, 0, 0, 0).getTime();
    startFocus(boundaryRoot, { label: "Late", plannedMinutes: 25 }, lateStart);
    const boundarySweep = sweepExpiredFocus(boundaryRoot, nextMorning);
    ok(boundarySweep.finalized && boundarySweep.finalized.completed === true, "day-boundary sweep finalizes expired session");
    ok(boundarySweep.finalized.endedAt === lateEnds && boundarySweep.finalized.endedAt < nextMorning, "expired sweep uses scheduled endsAt not reopen wall-clock: " + boundarySweep.finalized.endedAt);
    const boundarySnapshot = getFocusSnapshot(boundaryRoot, nextMorning);
    ok(boundarySnapshot.history[0].endedAt === lateEnds, "history stores actual end timestamp after sweep");
    ok(boundarySnapshot.stats.todaySessions === 0 && boundarySnapshot.stats.todayMinutes === 0, "session attributed to ending day, not reopen day");
    ok(boundarySnapshot.stats.weekSessions === 1 && boundarySnapshot.stats.streakDays === 1, "week/streak count session on ending day: " + JSON.stringify(boundarySnapshot.stats));
    const endDayStats = getFocusStats(boundaryRoot, { now: lateEnds });
    ok(endDayStats.todaySessions === 1 && endDayStats.todayMinutes === 25, "ending day stats include completed session");

    const autoRoot = path.join(tmp, "boundary-auto-config");
    startFocus(autoRoot, { label: "Auto late", plannedMinutes: 25 }, lateStart);
    const autoRes = startFocus(autoRoot, { label: "Morning", plannedMinutes: 10 }, nextMorning);
    ok(autoRes.finalized && autoRes.finalized.endedAt === lateEnds, "start auto-finalize uses scheduled endsAt: " + autoRes.finalized?.endedAt);
    const autoSnap = getFocusSnapshot(autoRoot, nextMorning);
    ok(autoSnap.stats.todaySessions === 0 && autoSnap.stats.streakDays === 1, "auto-finalized session attributed to ending day");

    const earlyRoot = path.join(tmp, "boundary-early-config");
    startFocus(earlyRoot, { label: "Early", plannedMinutes: 25 }, base);
    const earlyFinish = finishFocus(earlyRoot, { completed: true }, base + 7 * MIN);
    ok(earlyFinish.finalized.endedAt === base + 7 * MIN, "explicit early finish keeps actual finish timestamp");
  }

  // 8. Stats: today/week/streak/abandoned.
  const statsNow = new Date(2027, 0, 6, 18, 0, 0, 0).getTime(); // Wed 2027-01-06 18:00 local
  const statsRoot = path.join(tmp, "stats-config");
  // Helper: run completed session ending at specific time (25 min).
  const runSession = (endMs, minutes, completed = true) => {
    const startMs = endMs - minutes * MIN;
    startFocus(statsRoot, { plannedMinutes: minutes }, startMs);
    if (completed) finishFocus(statsRoot, {}, endMs);
    else stopFocus(statsRoot, endMs);
  };
  runSession(localDay(statsNow, -2, 12), 25); // Mon (week start Jan 4)
  runSession(localDay(statsNow, -1, 12), 25); // Tue
  runSession(localDay(statsNow, 0, 9), 25); // today
  runSession(localDay(statsNow, 0, 10), 15); // today
  runSession(localDay(statsNow, 0, 11), 10, false); // abandoned today
  const stats = getFocusStats(statsRoot, { now: statsNow });
  ok(stats.totalSessions === 4 && stats.totalMinutes === 90, `total sessions/minutes (${stats.totalSessions}/${stats.totalMinutes})`);
  ok(stats.todaySessions === 2 && stats.todayMinutes === 40, `today sessions/minutes (${stats.todaySessions}/${stats.todayMinutes})`);
  ok(stats.weekSessions === 4 && stats.weekMinutes === 90, `week sessions/minutes (${stats.weekSessions}/${stats.weekMinutes})`);
  ok(stats.streakDays === 3, `streak counts today + previous 2 days (${stats.streakDays})`);
  ok(stats.abandoned === 1 && stats.abandonedToday === 1, "abandoned count tracked");
  // Streak when today has no session but yesterday + day before do.
  const streakYesterday = getFocusStats(statsRoot, { now: localDay(statsNow, 1, 9) });
  ok(streakYesterday.streakDays === 3, `streak carries from yesterday when today empty (${streakYesterday.streakDays})`);
  const streakBroken = getFocusStats(statsRoot, { now: localDay(statsNow, 2, 9) });
  ok(streakBroken.streakDays === 0, "streak breaks after a missing day");
  // Week boundary: next Monday excludes previous week's sessions.
  const nextMonday = localDay(statsNow, 5, 9); // 2027-01-11 Monday
  const nextWeekStats = getFocusStats(statsRoot, { now: nextMonday });
  ok(nextWeekStats.weekSessions === 0 && nextWeekStats.todaySessions === 0 && nextWeekStats.totalSessions === 4, "new week/day windows exclude older sessions");
  ok(stats.now === statsNow && getFocusStats(statsRoot).now > 0, "stats include injected now and default clock");
  const computed = computeFocusStats([], statsNow);
  ok(computed.streakDays === 0 && computed.totalMinutes === 0, "computeFocusStats empty history zeroed");

  // 9. History cap 200 + clear + list limit.
  const capRoot = path.join(tmp, "cap-config");
  const capStart = new Date(2027, 1, 1, 9, 0, 0, 0).getTime();
  for (let i = 0; i < 205; i += 1) {
    const t = capStart + i * 60 * MIN;
    startFocus(capRoot, { label: `Session ${i}`, plannedMinutes: 5 }, t);
    finishFocus(capRoot, { completed: true }, t + 5 * MIN);
  }
  const capSnap = getFocusSnapshot(capRoot, capStart + 300 * 60 * MIN);
  ok(capSnap.history.length === 200, `history capped at 200 (${capSnap.history.length})`);
  ok(capSnap.history[0].label === "Session 204" && capSnap.history[199].label === "Session 5", "newest-first history keeps most recent 200");
  ok(new Set(capSnap.history.map((e) => e.id)).size === 200, "history ids unique");
  const capDisk = JSON.parse(readFileSync(path.join(capRoot, "focus-sessions.json"), "utf8"));
  ok(capDisk.history.length === 200 && Buffer.byteLength(readFileSync(path.join(capRoot, "focus-sessions.json"), "utf8")) <= FOCUS_MAX_FILE_BYTES, "bounded file <= 1 MB");
  ok(listFocusHistory(capRoot, { limit: 10 }).entries.length === 10, "listFocusHistory respects limit");
  expectThrow(() => listFocusHistory(capRoot, { limit: 0 }), "EINVAL", "history limit must be positive");
  const cleared = clearFocusHistory(capRoot, capStart + 301 * 60 * MIN);
  ok(cleared.history.length === 0 && cleared.stats.totalSessions === 0, "clearFocusHistory empties history and stats");
  ok(startFocus(capRoot, { label: "Keep active" }, capStart + 302 * 60 * MIN).active !== null, "can start after clear");
  clearFocusHistory(capRoot, capStart + 303 * 60 * MIN);
  ok(getFocusSnapshot(capRoot, capStart + 304 * 60 * MIN).active?.label === "Keep active", "clearFocusHistory keeps active session");
  stopFocus(capRoot, capStart + 305 * 60 * MIN);

  // 10. Corrupt/oversized/malformed fallback + lenient entry parsing.
  const corruptRoot = path.join(tmp, "corrupt-config");
  mkdirSync(corruptRoot, { recursive: true, mode: 0o700 });
  const corruptFile = path.join(corruptRoot, "focus-sessions.json");
  writeFileSync(corruptFile, "{not valid json", { encoding: "utf8", mode: 0o600 });
  ok(getFocusSnapshot(corruptRoot, base).active === null && getFocusSnapshot(corruptRoot, base).history.length === 0, "corrupt JSON falls back to empty");
  writeFileSync(corruptFile, "[]", { encoding: "utf8", mode: 0o600 });
  ok(getFocusSnapshot(corruptRoot, base).history.length === 0, "array JSON falls back to empty");
  writeFileSync(corruptFile, JSON.stringify({ version: 99, active: { id: "x" }, history: [{ id: "h" }] }), { encoding: "utf8", mode: 0o600 });
  ok(getFocusSnapshot(corruptRoot, base).history.length === 0, "wrong version falls back to empty");
  writeFileSync(
    corruptFile,
    JSON.stringify({
      version: 1,
      active: { id: "bad id!", phase: "focus" },
      history: [
        { id: "h1", startedAt: base, endedAt: base + MIN, plannedMinutes: 25, actualMinutes: 1, completed: true, phase: "focus", label: "Good" },
        { id: "h2", startedAt: "nope", endedAt: base, plannedMinutes: 25, actualMinutes: 1, completed: true, phase: "focus" },
        { id: "h3", startedAt: base, endedAt: base + MIN, plannedMinutes: 25, actualMinutes: 1, completed: true, phase: "focus", label: "sk-1234567890abcdef1234567890" },
        { id: "h1", startedAt: base, endedAt: base + MIN, plannedMinutes: 25, actualMinutes: 1, completed: true, phase: "focus" },
      ],
    }),
    { encoding: "utf8", mode: 0o600 },
  );
  const lenient = getFocusSnapshot(corruptRoot, base + 2 * MIN);
  ok(lenient.active === null, "malformed active ignored");
  ok(lenient.history.length === 1 && lenient.history[0].id === "h1" && lenient.history[0].label === "Good", "malformed/secret/duplicate history entries skipped");
  // Oversized file ignored without reading/crashing.
  writeFileSync(corruptFile, "x".repeat(FOCUS_MAX_FILE_BYTES + 10), { encoding: "utf8", mode: 0o600 });
  ok(getFocusSnapshot(corruptRoot, base).history.length === 0, "oversized file ignored");
  chmodSync(corruptFile, 0o600);

  // 11. No prompt bodies / secrets stored in active or history.
  const safeRoot = path.join(tmp, "safe-config");
  startFocus(safeRoot, { label: "Plan session", taskId: "task-42" }, base);
  finishFocus(safeRoot, {}, base + 5 * MIN);
  const safeText = readFileSync(path.join(safeRoot, "focus-sessions.json"), "utf8");
  ok(/task-42/.test(safeText), "metadata ids persisted");
  ok(!/prompt|messages/i.test(safeText), "no prompt/message body fields in store");
  ok(getFocusSnapshot(safeRoot, base + 6 * MIN).history[0].taskId === "task-42", "taskId round-trip");

  console.log(`FOCUS_BACKEND_OK ${checks} checks`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
