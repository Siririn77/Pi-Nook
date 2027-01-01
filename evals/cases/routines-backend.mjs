/**
 * routines-backend — Routines & Automations backend contract:
 * storage `<configRoot>/routines.json` (0700 dir / 0600 atomic, 2 MB, max 50),
 * strict schema v1 (triggers/actions, no unknown fields, no secrets, no
 * shell/exec/network actions), nextRunAt local-time computation, injected
 * runner with sanitized errors, history JSONL redaction/rotation/bounds,
 * manual vs disabled, due-run single/no-overlap/missed skip and scheduler
 * start/stop lifecycle.
 */
import { build } from "../../node_modules/esbuild/lib/main.js";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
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

const tmp = mkdtempSync(path.join(os.tmpdir(), "routines-backend-"));
const bundleFile = path.join(tmp, "routines.mjs");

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

async function expectReject(promise, code, label) {
  let err = null;
  try {
    await promise;
  } catch (error) {
    err = error;
  }
  ok(err instanceof Error && err.code === code, `${label} rejects with ${code} (got ${err ? err.code : "none"}: ${err ? err.message : ""})`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(check, timeout = 1500) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (check()) return true;
    await sleep(10);
  }
  return false;
}

const validTrigger = { type: "interval", intervalMinutes: 30 };
const validAction = { type: "inbox_note", text: "Routine checklist", kind: "task" };

try {
  await build({ entryPoints: ["electron/routines.ts"], bundle: true, format: "esm", outfile: bundleFile, platform: "node" });
  const routines = await import(pathToFileURL(bundleFile).href);
  const {
    ROUTINES_SCHEMA_VERSION,
    ROUTINES_MAX_ROUTINES,
    ROUTINES_MAX_FILE_BYTES,
    ROUTINES_HISTORY_MAX_ENTRIES,
    ROUTINES_HISTORY_MAX_BYTES,
    ROUTINES_DEFAULT_TICK_MS,
    RoutinesError,
    RoutinesService,
    containsRoutineSecret,
    sanitizeRoutineError,
    routinesFilePath,
    routinesHistoryFilePath,
    computeNextRunAt,
    isRoutineDue,
    listRoutines,
    getRoutine,
    createRoutine,
    updateRoutine,
    setRoutineEnabled,
    deleteRoutine,
    appendRoutineHistory,
    listRoutineHistory,
  } = routines;

  // 1. Constants and path guards.
  ok(ROUTINES_SCHEMA_VERSION === 1, "schema version is 1");
  ok(ROUTINES_MAX_ROUTINES === 50, "max routines is 50");
  ok(ROUTINES_MAX_FILE_BYTES === 2 * 1024 * 1024, "routines.json max is 2 MB");
  ok(ROUTINES_HISTORY_MAX_ENTRIES === 500 && ROUTINES_HISTORY_MAX_BYTES === 512 * 1024, "history bounded 500 entries / 512 KB");
  ok(ROUTINES_DEFAULT_TICK_MS === 30_000, "default scheduler tick is 30s");
  expectThrow(() => routinesFilePath(""), "EINVAL", "empty configRoot rejected");
  expectThrow(() => routinesFilePath("/tmp/bad\0root"), "EINVAL", "NUL configRoot rejected");
  const configRoot = path.join(tmp, "config", "pi-nook");
  ok(routinesFilePath(configRoot) === path.join(configRoot, "routines.json"), "routinesFilePath resolves <configRoot>/routines.json");
  ok(routinesHistoryFilePath(configRoot) === path.join(configRoot, "routines-history.jsonl"), "history path resolves routines-history.jsonl");

  // 2. Empty list + create defaults disabled + storage modes/atomic.
  ok(listRoutines(configRoot).length === 0, "missing store yields empty list");
  const workspace = path.join(tmp, "workspace");
  mkdirSync(workspace, { recursive: true });
  const now0 = Date.parse("2027-01-06T10:00:00.000Z");
  const r1 = createRoutine(configRoot, { name: "  Morning review  ", trigger: validTrigger, action: validAction }, now0);
  ok(/^rtn_[a-z0-9]+$/.test(r1.id), "generated id looks like rtn_<hex>: " + r1.id);
  ok(r1.name === "Morning review" && r1.enabled === false, "name normalized and enabled defaults to false");
  ok(r1.nextRunAt === undefined && r1.lastRunAt === undefined && r1.lastRunStatus === undefined, "new routine has no nextRun/lastRun state");
  ok(r1.action.type === "inbox_note" && r1.action.text === "Routine checklist" && r1.action.kind === "task", "action normalized/stored");
  ok(Number.isFinite(Date.parse(r1.createdAt)) && r1.createdAt === r1.updatedAt, "timestamps ISO");
  const storeFile = routinesFilePath(configRoot);
  ok(existsSync(storeFile), "routines.json created");
  ok((statSync(storeFile).mode & 0o777) === 0o600, "routines.json is 0600");
  ok((statSync(configRoot).mode & 0o777) === 0o700, "configRoot dir is 0700");
  ok(readdirSync(configRoot).every((name) => !name.endsWith(".tmp")), "atomic write leaves no temp files");
  const disk1 = JSON.parse(readFileSync(storeFile, "utf8"));
  ok(disk1.version === 1 && Array.isArray(disk1.routines) && disk1.routines.length === 1, "disk shape {version:1, routines:[]}");
  ok(!("nextRunAt" in disk1.routines[0]) && disk1.routines[0].enabled === false, "disabled routine persisted without nextRunAt");

  expectThrow(() => createRoutine(configRoot, { name: "Nope", trigger: validTrigger, action: validAction, enabled: true }), "ECONFIRM", "create rejects enabled:true");
  expectThrow(() => createRoutine(configRoot, { name: "Bad", trigger: { type: "shell" }, action: validAction }), "EINVAL", "shell trigger rejected", /trigger type/i);
  for (const type of ["shell", "exec", "command", "network", "webhook", "script"]) {
    expectThrow(() => createRoutine(configRoot, { name: "Bad " + type, trigger: validTrigger, action: { type, command: "rm -rf /" } }), "EINVAL", `action type ${type} rejected`, /not supported|action type/i);
  }

  // 3. Strict schema validation: triggers/actions/fields/limits.
  const rDaily = createRoutine(configRoot, { name: "Daily", description: "  Daily summary  ", trigger: { type: "daily", time: "09:30" }, action: { type: "notify", title: "  Hello  ", body: "  Body text  " } }, now0 + 1000);
  ok(rDaily.description === "Daily summary" && rDaily.trigger.type === "daily" && rDaily.trigger.time === "09:30", "daily trigger + description stored");
  ok(rDaily.action.title === "Hello" && rDaily.action.body === "Body text", "notify title/body trimmed");
  const rWeekly = createRoutine(configRoot, { name: "Weekly", trigger: { type: "weekly", days: [5, 1, 3], time: "18:45" }, action: { type: "prompt_session", prompt: "  Summarize today  ", sessionPath: "  /tmp/sessions/a.jsonl  " }, workspace }, now0 + 2000);
  ok(rWeekly.trigger.days.join(",") === "1,3,5" && rWeekly.trigger.time === "18:45", "weekly days sorted/unique");
  ok(rWeekly.action.prompt === "Summarize today" && rWeekly.action.sessionPath === "/tmp/sessions/a.jsonl", "prompt action normalized");
  ok(rWeekly.workspace === workspace, "existing workspace stored normalized");

  expectThrow(() => createRoutine(configRoot, { name: "x", trigger: validTrigger, action: validAction, extra: true }), "EINVAL", "unknown top-level field rejected");
  expectThrow(() => createRoutine(configRoot, { name: "x", trigger: { ...validTrigger, extra: 1 }, action: validAction }), "EINVAL", "unknown trigger field rejected");
  expectThrow(() => createRoutine(configRoot, { name: "x", trigger: validTrigger, action: { ...validAction, extra: 1 } }), "EINVAL", "unknown action field rejected");
  expectThrow(() => createRoutine(configRoot, { name: "", trigger: validTrigger, action: validAction }), "EINVAL", "blank name rejected");
  expectThrow(() => createRoutine(configRoot, { name: "x".repeat(81), trigger: validTrigger, action: validAction }), "EINVAL", "name over 80 rejected");
  expectThrow(() => createRoutine(configRoot, { name: "ok", description: "x".repeat(241), trigger: validTrigger, action: validAction }), "EINVAL", "description over 240 rejected");
  expectThrow(() => createRoutine(configRoot, { name: "ok", trigger: { type: "interval", intervalMinutes: 4 }, action: validAction }), "EINVAL", "interval below 5 rejected");
  expectThrow(() => createRoutine(configRoot, { name: "ok", trigger: { type: "interval", intervalMinutes: 10081 }, action: validAction }), "EINVAL", "interval over 10080 rejected");
  expectThrow(() => createRoutine(configRoot, { name: "ok", trigger: { type: "interval", intervalMinutes: 5.5 }, action: validAction }), "EINVAL", "non-integer interval rejected");
  expectThrow(() => createRoutine(configRoot, { name: "ok", trigger: { type: "daily", time: "9:30" }, action: validAction }), "EINVAL", "daily time must be HH:MM");
  expectThrow(() => createRoutine(configRoot, { name: "ok", trigger: { type: "daily", time: "25:00" }, action: validAction }), "EINVAL", "daily time out of range rejected");
  expectThrow(() => createRoutine(configRoot, { name: "ok", trigger: { type: "weekly", days: [], time: "09:00" }, action: validAction }), "EINVAL", "weekly empty days rejected");
  expectThrow(() => createRoutine(configRoot, { name: "ok", trigger: { type: "weekly", days: [1, 1], time: "09:00" }, action: validAction }), "EINVAL", "weekly duplicate days rejected");
  expectThrow(() => createRoutine(configRoot, { name: "ok", trigger: { type: "weekly", days: [7], time: "09:00" }, action: validAction }), "EINVAL", "weekday 7 rejected");
  expectThrow(() => createRoutine(configRoot, { name: "ok", trigger: validTrigger, action: { type: "prompt_session", prompt: "" } }), "EINVAL", "empty prompt rejected");
  expectThrow(() => createRoutine(configRoot, { name: "ok", trigger: validTrigger, action: { type: "prompt_session", prompt: "x".repeat(8001) } }), "EINVAL", "prompt over 8000 rejected");
  expectThrow(() => createRoutine(configRoot, { name: "ok", trigger: validTrigger, action: { type: "inbox_note", text: "x".repeat(4001) } }), "EINVAL", "inbox text over 4000 rejected");
  expectThrow(() => createRoutine(configRoot, { name: "ok", trigger: validTrigger, action: { type: "inbox_note", text: "ok", kind: "bogus" } }), "EINVAL", "invalid inbox kind rejected");
  expectThrow(() => createRoutine(configRoot, { name: "ok", trigger: validTrigger, action: { type: "notify", title: "x".repeat(121), body: "ok" } }), "EINVAL", "notify title over 120 rejected");
  expectThrow(() => createRoutine(configRoot, { name: "ok", trigger: validTrigger, action: { type: "notify", title: "ok", body: "x".repeat(1001) } }), "EINVAL", "notify body over 1000 rejected");
  expectThrow(() => createRoutine(configRoot, { name: "ok", trigger: validTrigger, action: validAction, workspace: "relative/path" }), "EINVAL", "relative workspace rejected");
  expectThrow(() => createRoutine(configRoot, { name: "ok", trigger: validTrigger, action: validAction, workspace: path.join(tmp, "missing-dir") }), "EINVAL", "non-existing workspace rejected");
  expectThrow(() => createRoutine(configRoot, { name: "ok", trigger: validTrigger, action: { type: "prompt_session", prompt: "ok", sessionPath: "relative.jsonl" } }), "EINVAL", "relative sessionPath rejected");
  const boundary = createRoutine(configRoot, { name: "x".repeat(80), description: "d".repeat(240), trigger: { type: "interval", intervalMinutes: 10080 }, action: { type: "prompt_session", prompt: "p".repeat(8000) } }, now0 + 3000);
  ok(boundary.name.length === 80 && boundary.description.length === 240 && boundary.action.prompt.length === 8000, "exact boundary sizes accepted");
  deleteRoutine(configRoot, boundary.id);

  // 4. Secret rejection (no secrets stored, errors do not echo secret).
  ok(containsRoutineSecret("sk-proj-1234567890abcdef") === true, "containsRoutineSecret detects sk- key");
  ok(containsRoutineSecret("rotate the API key next week") === false, "generic prose not treated as secret");
  const secretSamples = [
    "sk-secret1234567890",
    "ghp_abcdefghijklmnopqrstuvwxyz0123456789",
    "-----BEGIN RSA PRIVATE KEY-----\nabc",
    "authorization: Bearer abcdefghijklmnopqrstuvwxyz012345",
    "password=hunter2hunter2",
  ];
  for (const sample of secretSamples) {
    let err = null;
    try {
      createRoutine(configRoot, { name: "Secret", trigger: validTrigger, action: { type: "inbox_note", text: "note " + sample } });
    } catch (error) {
      err = error;
    }
    ok(err instanceof RoutinesError && err.code === "ESECRET", "secret sample rejected: " + sample.slice(0, 12));
    ok(err && !err.message.includes(sample.slice(0, 12)), "secret error does not echo secret material");
  }
  expectThrow(() => createRoutine(configRoot, { name: "sk-secret1234567890", trigger: validTrigger, action: validAction }), "ESECRET", "secret in name rejected");
  expectThrow(() => createRoutine(configRoot, { name: "ok", description: "token=abcdefghijklmnop", trigger: validTrigger, action: validAction }), "ESECRET", "secret in description rejected");
  expectThrow(() => createRoutine(configRoot, { name: "ok", trigger: validTrigger, action: { type: "notify", title: "ok", body: "Bearer abcdefghijklmnopqrstuvwxyz012345" } }), "ESECRET", "secret in notify body rejected");
  expectThrow(() => createRoutine(configRoot, { name: "ok", trigger: validTrigger, action: { type: "prompt_session", prompt: "sk-secret1234567890" } }), "ESECRET", "secret in prompt rejected");
  const storedText = readFileSync(storeFile, "utf8");
  ok(!secretSamples.some((sample) => storedText.includes(sample)), "no rejected secrets persisted to disk");

  // 5. Update/enable/disable/delete recompute nextRunAt.
  const tEnable = now0 + 5000;
  const enabled = setRoutineEnabled(configRoot, r1.id, true, tEnable);
  ok(enabled.enabled === true, "enable sets enabled=true");
  ok(enabled.nextRunAt === new Date(tEnable + 30 * 60_000).toISOString(), "enable computes interval nextRunAt from clock");
  ok(Date.parse(enabled.updatedAt) > Date.parse(r1.updatedAt), "enable bumps updatedAt");
  const updated = updateRoutine(configRoot, r1.id, { name: "Morning review v2", trigger: { type: "daily", time: "23:59" } }, tEnable + 1000);
  ok(updated.name === "Morning review v2" && updated.enabled === true, "update keeps enabled state");
  ok(Number.isFinite(Date.parse(updated.nextRunAt)) && Date.parse(updated.nextRunAt) > tEnable + 1000, "update recomputes nextRunAt from new trigger");
  expectThrow(() => updateRoutine(configRoot, r1.id, { enabled: false }), "EINVAL", "update cannot toggle enabled (unknown field)");
  expectThrow(() => updateRoutine(configRoot, r1.id, { unknown: 1 }), "EINVAL", "unknown update field rejected");
  expectThrow(() => updateRoutine(configRoot, "rtn_missing", { name: "x" }), "ENOENT", "update missing id");
  expectThrow(() => updateRoutine(configRoot, "../bad", { name: "x" }), "EINVAL", "invalid id rejected");
  const disabled = setRoutineEnabled(configRoot, r1.id, false, tEnable + 2000);
  ok(disabled.enabled === false && disabled.nextRunAt === undefined, "disable clears nextRunAt");
  expectThrow(() => setRoutineEnabled(configRoot, r1.id, "yes"), "EINVAL", "non-boolean enabled rejected");
  expectThrow(() => setRoutineEnabled(configRoot, "rtn_missing", true), "ENOENT", "enable missing id");
  ok(getRoutine(configRoot, r1.id)?.enabled === false, "getRoutine returns stored state");
  ok(getRoutine(configRoot, "rtn_missing") === null, "getRoutine missing returns null");
  const removedDaily = deleteRoutine(configRoot, rDaily.id);
  ok(removedDaily.deleted === true && removedDaily.id === rDaily.id, "delete removes routine");
  ok(deleteRoutine(configRoot, rDaily.id).deleted === false, "delete missing returns deleted=false");

  // 6. computeNextRunAt: interval/daily/weekly in local time.
  const baseMs = Date.parse("2027-01-06T10:00:00.000Z");
  ok(computeNextRunAt({ type: "interval", intervalMinutes: 5 }, baseMs) === new Date(baseMs + 5 * 60_000).toISOString(), "interval nextRunAt exact");
  ok(computeNextRunAt({ type: "interval", intervalMinutes: 10080 }, baseMs) === new Date(baseMs + 10080 * 60_000).toISOString(), "interval max nextRunAt exact");
  // Local wall-clock tests: build expected via local Date components.
  const localBase = new Date(2027, 0, 6, 10, 0, 0, 0); // Wednesday local 10:00
  const dailyLater = computeNextRunAt({ type: "daily", time: "11:30" }, localBase.getTime());
  ok(dailyLater === new Date(2027, 0, 6, 11, 30, 0, 0).toISOString(), "daily later today uses local time");
  const dailyTomorrow = computeNextRunAt({ type: "daily", time: "09:00" }, localBase.getTime());
  ok(dailyTomorrow === new Date(2027, 0, 7, 9, 0, 0, 0).toISOString(), "daily passed time rolls to tomorrow local");
  const dailyExact = computeNextRunAt({ type: "daily", time: "10:00" }, localBase.getTime());
  ok(dailyExact === new Date(2027, 0, 7, 10, 0, 0, 0).toISOString(), "daily equal to now is strictly future (tomorrow)");
  const wedLater = computeNextRunAt({ type: "weekly", days: [3], time: "11:00" }, localBase.getTime());
  ok(wedLater === new Date(2027, 0, 6, 11, 0, 0, 0).toISOString(), "weekly same weekday later today");
  const wedNextWeek = computeNextRunAt({ type: "weekly", days: [3], time: "09:00" }, localBase.getTime());
  ok(wedNextWeek === new Date(2027, 0, 13, 9, 0, 0, 0).toISOString(), "weekly passed time rolls +7 days");
  const friNext = computeNextRunAt({ type: "weekly", days: [1, 3, 5], time: "08:15" }, localBase.getTime());
  ok(friNext === new Date(2027, 0, 8, 8, 15, 0, 0).toISOString(), "weekly picks next selected weekday (Friday)");
  ok(isRoutineDue({ ...r1, enabled: true, nextRunAt: new Date(baseMs).toISOString() }, baseMs) === true, "isRoutineDue true at boundary");
  ok(isRoutineDue({ ...r1, enabled: false, nextRunAt: new Date(baseMs).toISOString() }, baseMs) === false, "disabled routine never due");
  ok(isRoutineDue({ ...r1, enabled: true, nextRunAt: new Date(baseMs + 1000).toISOString() }, baseMs) === false, "future nextRunAt not due");

  // 7. History JSONL: append/redaction/no prompt body/rotation/bounds/filters.
  const hRoot = path.join(tmp, "history", "pi-nook");
  const mkEntry = (i, extra = {}) => ({
    id: `rhe_${String(i).padStart(8, "0")}`,
    routineId: "rtn_abc12345",
    routineName: "Daily digest",
    startedAt: new Date(Date.parse("2027-01-01T00:00:00.000Z") + i * 1000).toISOString(),
    finishedAt: new Date(Date.parse("2027-01-01T00:00:00.000Z") + i * 1000 + 500).toISOString(),
    status: i % 3 === 0 ? "error" : "ok",
    ...(i % 3 === 0 ? { errorCode: "ERUNNER" } : {}),
    meta: { actionType: "inbox_note", chars: 12 },
    ...extra,
  });
  const firstHistory = appendRoutineHistory(hRoot, mkEntry(1));
  ok(firstHistory.id === "rhe_00000001", "history entry appended");
  const hFile = routinesHistoryFilePath(hRoot);
  ok(existsSync(hFile) && (statSync(hFile).mode & 0o777) === 0o600, "history file exists 0600");
  ok((statSync(path.dirname(hFile)).mode & 0o777) === 0o700, "history dir 0700");
  const rawHistory = readFileSync(hFile, "utf8");
  ok(rawHistory.trim().split("\n").length === 1 && !rawHistory.includes("Prompt") && !rawHistory.includes("/tmp/sessions"), "history JSONL stores no prompt/session path");
  // Reject unknown 'error' field (error text never persisted in history).
  expectThrow(() => appendRoutineHistory(hRoot, { ...mkEntry(2), error: "boom" }), "EINVAL", "history rejects error text field");
  expectThrow(() => appendRoutineHistory(hRoot, { ...mkEntry(2), meta: { actionType: "shell" } }), "EINVAL", "history rejects shell actionType");
  expectThrow(() => appendRoutineHistory(hRoot, { ...mkEntry(2), meta: { actionType: "notify", workspace: "password=abcdefghijklmnop" } }), "ESECRET", "history rejects secret workspace");
  expectThrow(() => appendRoutineHistory(hRoot, { ...mkEntry(2), routineName: "sk-secret1234567890" }), "ESECRET", "history rejects secret routine name");
  appendRoutineHistory(hRoot, mkEntry(2, { routineId: "rtn_other99", routineName: "Other", status: "ok", meta: { actionType: "notify", chars: 3, workspace } }));
  const listed = listRoutineHistory(hRoot, {});
  ok(listed.entries.length === 2 && listed.entries[0].id === "rhe_00000002" && listed.entries[1].id === "rhe_00000001", "history list newest-first");
  ok(listRoutineHistory(hRoot, { routineId: "rtn_other99" }).entries.length === 1, "history routineId filter");
  ok(listRoutineHistory(hRoot, { status: "error" }).entries.length === 0, "history status filter");
  ok(listRoutineHistory(hRoot, { limit: 1 }).entries.length === 1 && listRoutineHistory(hRoot, { limit: 1 }).total === 2, "history limit + total");
  expectThrow(() => listRoutineHistory(hRoot, { limit: 0 }), "EINVAL", "history invalid limit rejected");
  expectThrow(() => listRoutineHistory(hRoot, { status: "bogus" }), "EINVAL", "history invalid status rejected");
  expectThrow(() => listRoutineHistory(hRoot, { extra: 1 }), "EINVAL", "history unknown query field rejected");

  // Rotation: > 500 entries rotates to .1 and keeps bounded newest-first list.
  const rotRoot = path.join(tmp, "rotation", "pi-nook");
  for (let i = 0; i < ROUTINES_HISTORY_MAX_ENTRIES + 5; i += 1) {
    appendRoutineHistory(rotRoot, mkEntry(i + 1000));
  }
  const rotFile = routinesHistoryFilePath(rotRoot);
  const rotOld = `${rotFile}.1`;
  ok(existsSync(rotOld), "history rotates to .1 on overflow");
  ok((statSync(rotFile).mode & 0o777) === 0o600 && (statSync(rotOld).mode & 0o777) === 0o600, "current and rotated history are 0600");
  ok(statSync(rotFile).size <= ROUTINES_HISTORY_MAX_BYTES && statSync(rotOld).size <= ROUTINES_HISTORY_MAX_BYTES, "current and rotated history bounded by 512 KB");
  const rotList = listRoutineHistory(rotRoot, { limit: 500 });
  ok(rotList.entries.length === 500 && rotList.total === 500, "bounded list keeps max 500 entries");
  ok(rotList.entries[0].id === mkEntry(1000 + ROUTINES_HISTORY_MAX_ENTRIES + 4).id, "rotated list starts with newest entry");
  ok(new Set(rotList.entries.map((entry) => entry.id)).size === 500, "rotated list has no duplicate ids");
  ok(readFileSync(rotFile, "utf8").trim().split("\n").length <= ROUTINES_HISTORY_MAX_ENTRIES, "current file bounded entries");
  ok(readFileSync(rotOld, "utf8").trim().split("\n").length <= ROUTINES_HISTORY_MAX_ENTRIES, "rotated file bounded entries");

  // 8. Service: injected clock/runner, broadcasts, manual run on disabled, errors/sanitization.
  const sRoot = path.join(tmp, "service", "pi-nook");
  let clock = Date.parse("2027-01-06T10:00:00.000Z");
  const events = [];
  const calls = [];
  let runnerImpl = async (routine, context) => {
    calls.push({ id: routine.id, manual: context.manual });
    return { ok: true, status: "ok" };
  };
  const service = new RoutinesService({
    getConfigRoot: () => sRoot,
    runner: (routine, context) => runnerImpl(routine, context),
    now: () => clock,
    tickIntervalMs: 25,
    broadcast: (channel, payload) => events.push({ channel, payload }),
    autoTickOnStart: false,
  });
  const made = service.create({
    name: "Manual notify",
    trigger: { type: "interval", intervalMinutes: 5 },
    action: { type: "notify", title: "Ping", body: "Scheduled body" },
  });
  ok(made.enabled === false, "service create defaults disabled");
  ok(events.some((e) => e.channel === "routines:changed" && e.payload.reason === "create" && e.payload.id === made.id), "service create broadcasts routines:changed");
  ok(service.list().routines.length === 1 && service.list().schedulerRunning === false, "service list reports routines + scheduler state");

  // Manual run allowed for disabled routine; never enables; audits history.
  const manualResult = await service.runRoutine(made.id, { manual: true });
  ok(manualResult.ok === true && manualResult.status === "ok" && calls.length === 1 && calls[0].manual === true, "manual run executes injected runner");
  ok(manualResult.routine.enabled === false && manualResult.routine.nextRunAt === undefined, "manual run never enables and keeps nextRunAt empty");
  ok(manualResult.routine.lastRunAt === manualResult.startedAt && manualResult.routine.lastRunStatus === "ok", "manual run updates lastRun fields");
  ok(manualResult.entry.meta.actionType === "notify" && manualResult.entry.meta.chars === "Scheduled body".length, "history meta records action type + chars");
  ok(manualResult.entry.meta.sessionPath === undefined && manualResult.entry.meta.workspace === undefined, "history meta omits session path/prompt");
  ok(!JSON.stringify(manualResult.entry).includes("Scheduled body") && !JSON.stringify(manualResult.entry).includes("Ping"), "history entry omits notify title/body");
  const sHistText = readFileSync(routinesHistoryFilePath(sRoot), "utf8");
  ok(!sHistText.includes("Scheduled body") && !sHistText.includes("Ping"), "history on disk contains no message body");
  ok(events.some((e) => e.channel === "routines:changed" && e.payload.reason === "run" && e.payload.status === "ok"), "run broadcasts routines:changed");
  await expectReject(service.runRoutine("rtn_missing"), "ENOENT", "run missing routine");

  // Runner error: sanitize secret + prompt + session path, bound 240.
  const secretPrompt = "Please summarize the private notes carefully";
  const errRoutine = service.create({
    name: "Prompt secret",
    trigger: { type: "daily", time: "11:00" },
    action: { type: "prompt_session", prompt: secretPrompt, sessionPath: "/tmp/private/session.jsonl" },
    workspace,
  });
  const longError = `runner failed: ${secretPrompt} authorization: Bearer abcdefghijklmnopqrstuvwxyz012345 ${"x".repeat(400)}`;
  runnerImpl = async () => {
    throw Object.assign(new Error(longError), { code: "ECUSTOM" });
  };
  const errResult = await service.runRoutine(errRoutine.id, { manual: true });
  ok(errResult.ok === false && errResult.status === "error" && errResult.errorCode === "ECUSTOM", "runner throw becomes error result with code");
  ok(typeof errResult.error === "string" && errResult.error.length <= 240, "error message bounded to 240 chars");
  ok(!errResult.error.includes("sk-secret1234567890") && !errResult.error.includes("abcdefghijklmnopqrstuvwxyz012345"), "error redacts secret material");
  ok(!errResult.error.includes(secretPrompt) && !errResult.error.includes("/tmp/private/session.jsonl"), "error redacts prompt + session path");
  ok(errResult.routine.lastRunStatus === "error" && errResult.routine.lastError === errResult.error, "routine lastError sanitized");
  ok(errResult.entry.status === "error" && errResult.entry.errorCode === "ECUSTOM" && !("error" in errResult.entry), "history error keeps code only, no error text");
  const sHistText2 = readFileSync(routinesHistoryFilePath(sRoot), "utf8");
  ok(!sHistText2.includes("sk-secret1234567890") && !sHistText2.includes("/tmp/private/session.jsonl") && !sHistText2.includes("Please summarize"), "history never stores prompt/session path/secret");
  ok(!sHistText2.includes("runner failed"), "history never stores raw runner error text");
  runnerImpl = async () => ({ ok: false, errorCode: "EINBOX", error: "Inbox is full (max 500 items)" });
  const softErr = await service.runRoutine(made.id, { manual: true });
  ok(softErr.status === "error" && softErr.errorCode === "EINBOX" && /Inbox is full/.test(softErr.error), "runner returned error result honored");
  runnerImpl = async () => ({ status: "skipped", errorCode: "ENOPE" });
  const softSkip = await service.runRoutine(made.id, { manual: true });
  ok(softSkip.ok === false && softSkip.status === "skipped" && softSkip.errorCode === "ENOPE", "runner skipped status honored");

  // 9. Due runs: single per tick, missed skip/no burst, no overlap, enabled-only.
  let dueClock = Date.parse("2027-01-06T12:00:00.000Z");
  const dRoot = path.join(tmp, "due", "pi-nook");
  const dueEvents = [];
  const dueCalls = [];
  const dueRunner = async (routine, context) => {
    dueCalls.push({ id: routine.id, manual: context.manual, at: dueClock });
    return { ok: true, status: "ok" };
  };
  const dueService = new RoutinesService({
    getConfigRoot: () => dRoot,
    runner: (routine, context) => dueRunner(routine, context),
    now: () => dueClock,
    tickIntervalMs: 20,
    broadcast: (channel, payload) => dueEvents.push({ channel, payload }),
    autoTickOnStart: false,
  });
  const dueRoutine = dueService.create({ name: "Every 5", trigger: { type: "interval", intervalMinutes: 5 }, action: { type: "inbox_note", text: "tick note" } });
  const offRoutine = dueService.create({ name: "Off", trigger: { type: "interval", intervalMinutes: 5 }, action: { type: "inbox_note", text: "off note" } });
  dueService.setEnabled(dueRoutine.id, true);
  ok((await dueService.tick()).length === 0 && dueCalls.length === 0, "tick ignores not-yet-due and disabled routines");
  dueClock += 5 * 60_000;
  const firstTick = await dueService.tick();
  ok(firstTick.length === 1 && dueCalls.length === 1 && dueCalls[0].id === dueRoutine.id && dueCalls[0].manual === false, "tick runs due enabled routine once");
  const afterRun = dueService.get(dueRoutine.id);
  ok(afterRun.lastRunStatus === "ok" && Date.parse(afterRun.nextRunAt) === dueClock + 5 * 60_000, "scheduled run recomputes nextRunAt from now");
  ok((await dueService.tick()).length === 0 && dueCalls.length === 1, "immediate second tick does not double-run");
  dueClock += 10 * 5 * 60_000;
  const missedTick = await dueService.tick();
  ok(missedTick.length === 1 && dueCalls.length === 2, "missed intervals run once, no burst");
  const afterMissed = dueService.get(dueRoutine.id);
  ok(Date.parse(afterMissed.nextRunAt) === dueClock + 5 * 60_000, "missed run nextRunAt computed strictly from current clock");
  ok((await dueService.tick()).length === 0 && dueCalls.length === 2, "no catch-up burst after missed gap");
  const dueB = dueService.create({ name: "Every 5 B", trigger: { type: "interval", intervalMinutes: 5 }, action: { type: "notify", title: "B", body: "B body" } });
  dueService.setEnabled(dueB.id, true);
  dueClock += 5 * 60_000;
  const multiTick = await dueService.tick();
  ok(multiTick.length === 2 && dueCalls.length === 4, "each due routine runs exactly once in a tick");
  ok(!dueCalls.some((call) => call.id === offRoutine.id), "disabled routine never runs on tick");
  ok(dueEvents.some((e) => e.channel === "routines:changed" && e.payload.reason === "run" && e.payload.manual === false), "scheduled run broadcasts routines:changed");

  // No overlapping runs: second concurrent call skipped EBUSY and audited.
  const lockRoot = path.join(tmp, "lock", "pi-nook");
  const lockCalls = [];
  let release;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  const lockService = new RoutinesService({
    getConfigRoot: () => lockRoot,
    runner: async (routine, context) => {
      lockCalls.push({ id: routine.id, manual: context.manual });
      if (lockCalls.length === 1) await pending;
      return { ok: true, status: "ok" };
    },
    now: () => clock,
    autoTickOnStart: false,
  });
  const lockRoutine = lockService.create({ name: "Lock", trigger: { type: "interval", intervalMinutes: 5 }, action: { type: "inbox_note", text: "lock note" } });
  const firstRun = lockService.runRoutine(lockRoutine.id, { manual: true });
  ok(await waitFor(() => lockCalls.length === 1), "long-running routine started");
  const overlap = await lockService.runRoutine(lockRoutine.id, { manual: true });
  ok(overlap.ok === false && overlap.status === "skipped" && overlap.errorCode === "EBUSY" && lockCalls.length === 1, "overlapping run is skipped with EBUSY and runner not called twice");
  release();
  const finishedFirst = await firstRun;
  ok(finishedFirst.status === "ok" && lockCalls.length === 1, "first overlapping run completes");
  const lockHist = listRoutineHistory(lockRoot, {}).entries;
  ok(lockHist.some((e) => e.status === "ok") && lockHist.some((e) => e.status === "skipped" && e.errorCode === "EBUSY"), "overlap skip is audited in history");
  ok(lockHist.every((e) => !JSON.stringify(e).includes("lock note")), "history never stores inbox note text");

  // Scheduler start/stop lifecycle: timer runs only while started, unref'd, stops on quit.
  const lifeRoot = path.join(tmp, "life", "pi-nook");
  let lifeClock = Date.parse("2027-01-06T15:00:00.000Z");
  let lifeRuns = 0;
  const lifeService = new RoutinesService({
    getConfigRoot: () => lifeRoot,
    runner: async () => {
      lifeRuns += 1;
      return { ok: true, status: "ok" };
    },
    now: () => lifeClock,
    tickIntervalMs: 20,
    autoTickOnStart: true,
  });
  const lifeRoutine = lifeService.create({ name: "Life", trigger: { type: "interval", intervalMinutes: 5 }, action: { type: "notify", title: "T", body: "life" } });
  lifeService.setEnabled(lifeRoutine.id, true);
  lifeClock += 5 * 60_000;
  lifeService.start();
  ok(lifeService.running === true && lifeService.schedulerRunning === true, "start marks scheduler running");
  ok(await waitFor(() => lifeRuns === 1), "start triggers immediate due tick");
  lifeService.stop();
  ok(lifeService.running === false, "stop marks scheduler stopped");
  for (let i = 0; i < 3; i += 1) lifeClock += 5 * 60_000;
  await sleep(90);
  ok(lifeRuns === 1, "stopped scheduler executes nothing even when routines become due");
  ok(lifeService.list().schedulerRunning === false, "list reports stopped scheduler");
  lifeService.start();
  ok(lifeService.running === true, "restart marks scheduler running again");
  lifeService.stop();

  // 10. Max 50 routines + corrupt/oversized fallback + repair.
  const fullRoot = path.join(tmp, "full", "pi-nook");
  mkdirSync(fullRoot, { recursive: true, mode: 0o700 });
  const seedRoutines = Array.from({ length: 50 }, (_, i) => ({
    id: `rtn_seed${String(i).padStart(4, "0")}`,
    name: `Seed ${i}`,
    enabled: false,
    trigger: { type: "interval", intervalMinutes: 30 },
    action: { type: "inbox_note", text: `seed ${i}` },
    createdAt: new Date(Date.parse("2027-01-01T00:00:00.000Z") + i * 1000).toISOString(),
    updatedAt: new Date(Date.parse("2027-01-01T00:00:00.000Z") + i * 1000).toISOString(),
  }));
  writeFileSync(routinesFilePath(fullRoot), JSON.stringify({ version: 1, routines: seedRoutines }, null, 2) + "\n");
  ok(listRoutines(fullRoot).length === 50, "50 seeded routines load");
  expectThrow(() => createRoutine(fullRoot, { name: "One too many", trigger: validTrigger, action: validAction }), "EFULL", "51st routine rejected", /max 50|limit/i);

  const corruptRoot = path.join(tmp, "corrupt", "pi-nook");
  mkdirSync(corruptRoot, { recursive: true, mode: 0o700 });
  const corruptFile = routinesFilePath(corruptRoot);
  writeFileSync(corruptFile, "{ not json");
  ok(listRoutines(corruptRoot).length === 0, "invalid JSON falls back to empty");
  writeFileSync(corruptFile, JSON.stringify(["not", "object"]));
  ok(listRoutines(corruptRoot).length === 0, "non-object root falls back to empty");
  writeFileSync(corruptFile, JSON.stringify({ version: 99, routines: seedRoutines.slice(0, 1) }));
  ok(listRoutines(corruptRoot).length === 0, "wrong version falls back to empty");
  writeFileSync(corruptFile, JSON.stringify({ version: 1, routines: "nope" }));
  ok(listRoutines(corruptRoot).length === 0, "non-array routines falls back to empty");
  writeFileSync(corruptFile, "x".repeat(ROUTINES_MAX_FILE_BYTES + 10));
  ok(listRoutines(corruptRoot).length === 0, "oversized (>2 MB) file ignored");
  const malformedGood = { ...seedRoutines[0], id: "rtn_good0001", name: "Good entry", workspace };
  writeFileSync(
    corruptFile,
    JSON.stringify({
      version: 1,
      routines: [
        malformedGood,
        { ...malformedGood, id: "rtn_good0001", name: "duplicate" },
        { ...malformedGood, id: "rtn_bad1", action: { type: "shell", command: "rm -rf /" } },
        { ...malformedGood, id: "rtn_bad2", action: { type: "inbox_note", text: "sk-secret1234567890" } },
        { ...malformedGood, id: "rtn_bad3", trigger: { type: "interval", intervalMinutes: 1 } },
        { ...malformedGood, id: "rtn_bad4", enabled: "yes" },
        { ...malformedGood, id: "rtn_bad5", extra: true },
        { ...malformedGood, id: "rtn_bad6", workspace: path.join(tmp, "missing-workspace") },
        { ...malformedGood, id: "../escape" },
        null,
        "string",
        { ...malformedGood, id: "rtn_good0002", name: "Second valid", createdAt: new Date(Date.parse("2027-01-02T00:00:00.000Z")).toISOString(), updatedAt: new Date(Date.parse("2027-01-02T00:00:00.000Z")).toISOString() },
      ],
    }),
  );
  const mixed = listRoutines(corruptRoot);
  ok(mixed.length === 3 && mixed[0].id === "rtn_good0001" && mixed[1].id === "rtn_bad5" && mixed[2].id === "rtn_good0002", "malformed/duplicate/secret entries skipped, unknown future field preserved");
  const repaired = createRoutine(corruptRoot, { name: "After repair", trigger: validTrigger, action: validAction });
  ok(repaired.id.startsWith("rtn_"), "mutation repairs malformed store");
  ok((statSync(corruptFile).mode & 0o777) === 0o600, "repaired store is 0600");
  ok(listRoutines(corruptRoot).length === 4, "valid entries + new routine persisted");
  const rawRepaired = JSON.parse(readFileSync(corruptFile, "utf8"));
  ok(rawRepaired.routines.find((item) => item.id === "rtn_bad5")?.extra === true, "unknown future routine field preserved on rewrite");
  const corruptBackups = readdirSync(corruptRoot).filter((name) => /\.(corrupt|oversized)-/.test(name));
  ok(corruptBackups.length >= 1, "corrupt/oversized routines store quarantined before repair: " + JSON.stringify(corruptBackups));

  // PERSIST-04: a missing workspace skips the routine from list/execution but
  // preserves its raw record across unrelated saves.
  const wsRoot = path.join(tmp, "missing-ws", "pi-nook");
  const tempWorkspace = path.join(tmp, "routine-ws");
  mkdirSync(tempWorkspace, { recursive: true });
  const firstRoutine = createRoutine(wsRoot, { name: "Workspace bound", trigger: validTrigger, action: validAction, workspace: tempWorkspace }, now0);
  rmSync(tempWorkspace, { recursive: true, force: true });
  ok(listRoutines(wsRoot).length === 0, "routine with missing workspace skipped from list");
  const secondRoutine = createRoutine(wsRoot, { name: "Second routine", trigger: validTrigger, action: validAction }, now0 + 1000);
  ok(listRoutines(wsRoot).length === 1 && listRoutines(wsRoot)[0].id === secondRoutine.id, "other routines list normally while missing-workspace entry is skipped");
  const rawAfterMissing = JSON.parse(readFileSync(routinesFilePath(wsRoot), "utf8"));
  const preservedRoutine = rawAfterMissing.routines.find((item) => item.id === firstRoutine.id);
  ok(Boolean(preservedRoutine) && preservedRoutine.name === "Workspace bound" && preservedRoutine.workspace === path.normalize(tempWorkspace), "missing-workspace raw routine record survives unrelated save");
  ok(rawAfterMissing.routines.length === 2, "raw store keeps skipped record alongside active routine");
  const svcMissing = new RoutinesService({ getConfigRoot: () => wsRoot, runner: () => ({ ok: true, status: "ok" }), now: () => now0 + 2000, autoTickOnStart: false });
  let missingRunErr = null;
  try {
    await svcMissing.runRoutine(firstRoutine.id, { manual: true });
  } catch (error) {
    missingRunErr = error;
  }
  ok(missingRunErr && /workspace is unavailable/i.test(missingRunErr.message), "running missing-workspace routine fails with sanitized error: " + (missingRunErr ? missingRunErr.message : "no error"));
  ok(!String(missingRunErr?.message || "").includes(tempWorkspace), "missing-workspace execution error does not leak path");
  mkdirSync(tempWorkspace, { recursive: true });
  ok(listRoutines(wsRoot).some((item) => item.id === firstRoutine.id), "routine returns to list when workspace exists again");

  // History corrupt/oversized fallback.
  const badHistRoot = path.join(tmp, "badhist", "pi-nook");
  mkdirSync(badHistRoot, { recursive: true, mode: 0o700 });
  writeFileSync(routinesHistoryFilePath(badHistRoot), "not json\n{\"broken\":true}\n");
  ok(listRoutineHistory(badHistRoot, {}).entries.length === 0, "corrupt history lines skipped safely");
  writeFileSync(routinesHistoryFilePath(badHistRoot), "x".repeat(ROUTINES_HISTORY_MAX_BYTES + 10));
  ok(listRoutineHistory(badHistRoot, {}).entries.length === 0, "oversized history file ignored");
  appendRoutineHistory(badHistRoot, mkEntry(9001));
  ok(listRoutineHistory(badHistRoot, {}).entries.length === 1, "appending to oversized history starts fresh current file");
  ok(!existsSync(routinesHistoryFilePath(badHistRoot) + ".1"), "oversized history is dropped, not rotated");

  // 11. Source safety checks: backend pure Node; bridge loopback only.
  const src = readFileSync("electron/routines.ts", "utf8");
  ok(!/from\s+["']electron["']/.test(src), "electron/routines.ts does not import electron");
  ok(!/child_process|node:net|node:http|fetch\(/.test(src), "electron/routines.ts has no shell/network usage");
  const bridgeSrc = readFileSync("electron/routines-bridge.ts", "utf8");
  ok(!/from\s+["']electron["']/.test(bridgeSrc), "electron/routines-bridge.ts does not import electron");
  ok(bridgeSrc.includes("127.0.0.1") && bridgeSrc.includes("PROFILE_CHANGED") && bridgeSrc.includes("CONFIRMATION_REQUIRED"), "bridge loopback/profile/confirmation guards present");
  const extSrc = readFileSync("agent/extensions/routines.ts", "utf8");
  ok(extSrc.includes("PI_NOOK_ROUTINES_URL") && extSrc.includes("PI_NOOK_ROUTINES_TOKEN") && extSrc.includes("confirm: true"), "agent extension uses routines bridge env + confirm");
  ok(extSrc.includes("only available inside Pi Nook desktop"), "agent extension standalone error present");
  const swarmSrc = readFileSync("electron/swarm.ts", "utf8");
  ok(swarmSrc.includes('PI_NOOK_ROUTINES_URL: ""') && swarmSrc.includes('PI_NOOK_ROUTINES_TOKEN: ""') && swarmSrc.includes('"--exclude-tools", "routines"'), "swarm subagents zero routines env and exclude routines tool");
  const mainSrc = readFileSync("electron/main.ts", "utf8");
  ok(mainSrc.includes("PI_NOOK_ROUTINES_URL") && mainSrc.includes("new RoutinesBridge") && mainSrc.includes('ipcMain.handle("routines:list"'), "main wires routines bridge/env/IPC");
  ok(mainSrc.includes("routinesService.stop()") && mainSrc.includes("getRoutinesService().start()"), "main starts/stops routines scheduler lifecycle");
  const preloadSrc = readFileSync("electron/preload.ts", "utf8");
  ok(preloadSrc.includes("routines:") && preloadSrc.includes("routines:enable") && preloadSrc.includes("routines:history"), "preload exposes routines bridge");
} catch (error) {
  ok(false, "unexpected error: " + (error && error.stack ? error.stack : error));
} finally {
  try {
    rmSync(tmp, { recursive: true, force: true });
  } catch {}
  console.log(`ROUTINES_BACKEND_OK ${JSON.stringify({ checks })}`);
  if (process.exitCode) process.exit(process.exitCode);
}
