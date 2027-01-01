/**
 * next-action — pure Focus Coach Next Action engine contract:
 * scenario ranking/priority, stable ids, dedupe/caps (1 hero + 3 alternates),
 * blocked/in-progress/pending todos, tool errors, permission prompts, plan
 * steps, active swarm, inbox tasks, git review, focus start, idle fallback,
 * dismiss/snooze cooldowns, busy/compacting/active-focus quiet rules, safe
 * text truncation and secret redaction.
 */
import { build } from "../../node_modules/esbuild/lib/main.js";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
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

const tmp = mkdtempSync(path.join(os.tmpdir(), "next-action-unit-"));
const bundleFile = path.join(tmp, "next-action.mjs");

try {
  const source = readFileSync("src/lib/next-action.ts", "utf8");
  ok(!/from\s+["'](?:node:|electron|react|react-dom)/.test(source), "next-action.ts has no Node/Electron/React imports");
  ok(!/\bwindow\.|\bdocument\.|\brequire\(/.test(source), "next-action.ts does not touch DOM/globals directly");

  await build({ entryPoints: ["src/lib/next-action.ts"], bundle: true, format: "esm", outfile: bundleFile, platform: "node" });
  const na = await import(pathToFileURL(bundleFile).href);
  const {
    NEXT_ACTION_MAX_ALTERNATES,
    NEXT_ACTION_DEFAULT_COOLDOWN_MS,
    NEXT_ACTION_TITLE_MAX,
    NEXT_ACTION_REASON_MAX,
    NEXT_ACTION_DETAIL_MAX,
    NEXT_ACTION_PROMPT_MAX,
    buildNextActions,
    primaryNextAction,
    sanitizeNextActionText,
    redactNextActionSecrets,
    stableNextActionHash,
    extractPlanSteps,
  } = na;

  ok(NEXT_ACTION_MAX_ALTERNATES === 3, "max alternates constant is 3");
  ok(NEXT_ACTION_DEFAULT_COOLDOWN_MS === 30 * 60 * 1000, "default snooze cooldown is 30 minutes");
  ok(NEXT_ACTION_TITLE_MAX < NEXT_ACTION_REASON_MAX && NEXT_ACTION_REASON_MAX < NEXT_ACTION_PROMPT_MAX, "text caps increase by field");

  // 1. Safe text helpers.
  ok(redactNextActionSecrets("token sk-1234567890abcdef1234567890 and ok") === "token [redacted] and ok", "redacts sk- secrets");
  ok(redactNextActionSecrets("Authorization: Bearer abcdefghijklmnopqrstuvwxyz123456") === "Authorization: [redacted]", "redacts bearer tokens");
  ok(redactNextActionSecrets("api_key=1234567890abcdef") === "[redacted]", "redacts api_key assignments");
  ok(!redactNextActionSecrets("-----BEGIN RSA PRIVATE KEY----- abc").includes("PRIVATE KEY"), "redacts private key blocks");
  ok(redactNextActionSecrets("Rotate the API key later") === "Rotate the API key later", "generic prose about keys stays readable");
  const longText = "word ".repeat(200);
  const truncated = sanitizeNextActionText(longText, 60);
  ok(truncated.length <= 60 && truncated.endsWith("…"), "truncates long text with ellipsis");
  ok(sanitizeNextActionText("  a\n\tb\u0000c  ", 50) === "a b c", "collapses newlines/control chars");
  ok(sanitizeNextActionText(undefined, 20) === "", "undefined becomes empty string");

  // 2. Plan step extraction.
  const steps = extractPlanSteps("# Plan\n- [x] Done step\n- [ ] Open step\n1. Numbered step\n* Bullet step\nnot a step");
  ok(steps.length === 4, "extractPlanSteps parses checkbox/numbered/bullet lines: " + JSON.stringify(steps));
  ok(steps[0].done === true && steps[1].done === false && steps[1].text === "Open step" && steps[2].text === "Numbered step" && steps[3].text === "Bullet step", "extractPlanSteps marks checkbox done and strips markers");
  ok(extractPlanSteps("").length === 0 && extractPlanSteps(null).length === 0, "empty plan yields no steps");

  // 3. Idle scenario -> focus start hero + idle alternate.
  const idle = buildNextActions({ now: 1000, sessionStatus: "idle" });
  ok(idle.length === 2 && idle[0].kind === "focus_start" && idle[0].actionKind === "start_focus", "idle hero suggests starting a focus session: " + JSON.stringify(idle[0]));
  ok(idle[1].kind === "idle" && idle[1].actionKind === "focus_composer" && idle[1].prompt, "idle fallback is a composer prompt alternate");
  ok(primaryNextAction({ now: 1000 }).id === idle[0].id, "primaryNextAction returns the hero");
  ok(idle[0].priority > idle[1].priority, "focus_start outranks idle fallback");

  // 4. Todo ranking: blocked > in_progress > pending; stable ids; itemId.
  const todos = [
    { id: 1, title: "Finished task", status: "done", details: "done details" },
    { id: 2, title: "Pending second", status: "pending", details: "pending details" },
    { id: 3, title: "Blocked task", status: "blocked", details: "waiting on API access" },
    { id: 4, title: "Current work", status: "in_progress", details: "halfway there" },
    { id: 5, title: "Pending third", status: "pending" },
  ];
  const todoActions = buildNextActions({ now: 1000, todoItems: todos, sessionId: "s1" });
  ok(todoActions[0].kind === "blocked_todo" && todoActions[0].itemId === "3" && todoActions[0].priority === 85, "blocked todo is hero with stable id/itemId");
  ok(todoActions[0].id === "todo:blocked:3" && todoActions[0].sessionId === "s1", "blocked todo id is stable and sessionId propagated");
  ok(/Unblock: Blocked task/.test(todoActions[0].title) && /waiting on API access/.test(todoActions[0].reason), "blocked todo title/reason include safe details");
  ok(todoActions[0].prompt && /Resume the blocked task/.test(todoActions[0].prompt), "blocked todo carries a resume/fix prompt");
  ok(todoActions[1].kind === "in_progress_todo" && todoActions[1].itemId === "4" && todoActions[1].actionKind === "focus_composer", "in_progress todo is second");
  ok(/Continue/.test(todoActions[1].prompt || ""), "in_progress prompt continues the task");
  ok(todoActions[2].kind === "pending_todo" && todoActions[2].itemId === "2", "pending todo follows");
  ok(todoActions.length === 4 && todoActions.filter((a) => a.kind === "pending_todo").length === 2, "capped to 1 hero + 3 alternates (two pending tasks fit)");
  ok(new Set(todoActions.map((a) => a.id)).size === todoActions.length, "action ids are unique/deduped");
  const todoAgain = buildNextActions({ now: 1000, todoItems: todos.slice().reverse(), sessionId: "s1" });
  ok(todoAgain[0].id === "todo:blocked:3", "ids stay stable across input order");
  ok(todoAgain.length <= 4, "never more than 4 actions");

  // 5. Tool error outranks todo work, prompt safe and truncated.
  const errorActions = buildNextActions({
    now: 1000,
    lastToolError: { toolName: "bash", message: "Command failed: ENOENT missing file sk-1234567890abcdef1234567890 " + "x".repeat(400) },
    todoItems: todos,
  });
  ok(errorActions[0].kind === "tool_error" && errorActions[0].actionKind === "focus_composer", "tool error is hero ahead of todos");
  ok(/Fix failed bash tool/.test(errorActions[0].title), "tool error title names the tool");
  ok(!errorActions[0].reason.includes("sk-1234567890abcdef") && !errorActions[0].prompt.includes("sk-1234567890abcdef"), "tool error redacts secrets in reason/prompt");
  ok(errorActions[0].reason.length <= NEXT_ACTION_REASON_MAX && errorActions[0].prompt.length <= NEXT_ACTION_PROMPT_MAX, "tool error text is bounded");
  ok(errorActions[0].id.startsWith("tool_error:bash:"), "tool error id is stable and safe: " + errorActions[0].id);
  ok(!errorActions[0].id.includes("sk-"), "tool error id has no secret fragment");

  // 6. Permission prompt is highest priority.
  const permActions = buildNextActions({
    now: 1000,
    sessionStatus: "awaiting_permission",
    permissionRequest: { id: "req-1", toolName: "bash", summary: "rm -rf build" },
    lastToolError: { toolName: "bash", message: "boom" },
    todoItems: todos,
  });
  ok(permActions[0].kind === "awaiting_permission" && permActions[0].actionKind === "open_permissions" && permActions[0].priority === 100, "awaiting permission ranks first");
  ok(/Approve bash permission request/.test(permActions[0].title) && /rm -rf build/.test(permActions[0].reason), "permission title/reason carry tool + summary");
  ok(permActions[0].id === "permission:req-1", "permission id stable");

  // 7. Plan steps, swarm, inbox, git.
  const planActions = buildNextActions({
    now: 1000,
    planSteps: [{ text: "Done", done: true }, { text: "Build engine", status: "pending" }, { text: "Write tests", status: "in_progress" }],
    planTitle: "Step 19",
  });
  ok(planActions[0].kind === "plan_step" && /Write tests/.test(planActions[0].title), "in-progress plan step preferred first: " + JSON.stringify(planActions[0]));
  ok(/Step 3 of “Step 19”/.test(planActions[0].reason), "plan step reason includes step number and plan title");
  ok(/Continue with the next plan step: Write tests/.test(planActions[0].prompt || ""), "plan step prompt ready for composer");
  const reviewPlan = buildNextActions({ now: 1000, planActive: true, planTitle: "Migration" });
  ok(reviewPlan.some((a) => a.kind === "plan_step" && a.actionKind === "open_plan"), "plan without steps offers open_plan review");

  const swarmActions = buildNextActions({ now: 1000, swarm: { status: "running", runningAgents: 2, groupId: "g1", title: "Refactor" } });
  ok(swarmActions[0].kind === "active_swarm" && swarmActions[0].actionKind === "open_swarm" && swarmActions[0].itemId === "g1", "active swarm suggestion opens swarm");
  ok(/2 agents running on Refactor/.test(swarmActions[0].reason), "swarm reason reports running agents");
  const swarmDecision = buildNextActions({ now: 1000, swarm: { status: "running", awaitingDecision: 1, groupId: "g1" }, todoItems: todos });
  ok(swarmDecision[0].kind === "active_swarm" && /Resolve 1 swarm decision/.test(swarmDecision[0].title) && swarmDecision[0].priority === 88, "awaiting swarm decision outranks blocked todo");
  ok(swarmDecision[1].kind === "blocked_todo", "blocked todo follows swarm decision");

  const inboxActions = buildNextActions({
    now: 1000,
    inboxOpenTasks: [
      { id: "i1", text: "Write release notes", kind: "task" },
      { id: "i2", text: "Done task", kind: "task", done: true },
      { id: "i3", text: "Note item", kind: "note" },
      { id: "i4", text: "Archived task", kind: "task", archived: true },
    ],
  });
  ok(inboxActions[0].kind === "inbox_task" && inboxActions[0].actionKind === "open_inbox" && inboxActions[0].itemId === "i1", "open inbox task suggested");
  ok(/Write release notes/.test(inboxActions[0].title) && /Write release notes/.test(inboxActions[0].reason), "inbox task text included");
  ok(!inboxActions.some((a) => a.itemId === "i2" || a.itemId === "i3" || a.itemId === "i4"), "done/archived/note inbox items ignored");

  const gitActions = buildNextActions({ now: 1000, git: { dirty: true, changedFiles: 3, additions: 12, deletions: 4, branch: "main" } });
  ok(gitActions[0].kind === "review_git" && gitActions[0].actionKind === "open_git" && /Review 3 changed files/.test(gitActions[0].title), "dirty git suggests review");
  ok(/main \(\+12 -4\)/.test(gitActions[0].reason), "git reason includes branch and stats");
  ok(gitActions.some((a) => a.kind === "focus_start"), "focus start remains as alternate when only git state exists");

  // 8. Dismiss / snooze.
  const full = buildNextActions({ now: 1000, todoItems: todos, lastToolError: { toolName: "bash", message: "boom" } });
  const heroId = full[0].id;
  const dismissed = buildNextActions({ now: 1000, todoItems: todos, lastToolError: { toolName: "bash", message: "boom" }, dismissedIds: [heroId] });
  ok(dismissed[0].id !== heroId && dismissed[0].kind === "blocked_todo", "dismissed hero is removed and next candidate promoted");
  ok(!dismissed.some((a) => a.id === heroId), "dismissed id absent");
  const snoozed = buildNextActions({ now: 1000, todoItems: todos, lastToolError: { toolName: "bash", message: "boom" }, snoozedUntil: { [heroId]: 2000 } });
  ok(snoozed[0].id !== heroId, "snoozed id hidden before snooze expiry");
  const afterSnooze = buildNextActions({ now: 2500, todoItems: todos, lastToolError: { toolName: "bash", message: "boom" }, snoozedUntil: { [heroId]: 2000 } });
  ok(afterSnooze[0].id === heroId, "snoozed id returns after expiry");
  const cooldown = buildNextActions({ now: 2000, todoItems: todos, lastToolError: { toolName: "bash", message: "boom" }, snoozedAt: { [heroId]: 1000 }, cooldownMs: 5000 });
  ok(cooldown[0].id !== heroId, "snoozedAt hidden during cooldown");
  const cooldownOver = buildNextActions({ now: 7000, todoItems: todos, lastToolError: { toolName: "bash", message: "boom" }, snoozedAt: { [heroId]: 1000 }, cooldownMs: 5000 });
  ok(cooldownOver[0].id === heroId, "snoozedAt returns after cooldown");
  const allDismissed = buildNextActions({
    now: 1000,
    todoItems: todos,
    dismissedIds: ["todo:blocked:3", "todo:in_progress:4", "todo:pending:2", "todo:pending:5", "idle:next", "focus:start"],
  });
  ok(allDismissed.length === 0 && primaryNextAction({ now: 1000, dismissedIds: ["idle:next", "focus:start"] }) === null, "dismissing every candidate hides the coach");

  // 9. Quiet rules: busy, compacting, active focus, allowDuringBusy reduction.
  ok(buildNextActions({ now: 1000, busy: true, todoItems: todos }).length === 0, "busy session hides suggestions by default");
  ok(buildNextActions({ now: 1000, sessionStatus: "busy", todoItems: todos, lastToolError: { toolName: "bash", message: "boom" } }).length === 0, "busy status does not interrupt with urgent-looking suggestions");
  ok(buildNextActions({ now: 1000, compacting: true, todoItems: todos, allowDuringBusy: true }).length === 0, "compacting always hides suggestions");
  ok(buildNextActions({ now: 1000, activeFocus: { active: true, phase: "focus", remainingMs: 1000 }, todoItems: todos }).length === 0, "active focus hides next actions");
  ok(buildNextActions({ now: 1000, activeFocus: { active: true, phase: "short_break" }, todoItems: todos }).length === 0, "break phase stays quiet too");
  const busyAllowed = buildNextActions({ now: 1000, sessionStatus: "busy", allowDuringBusy: true, todoItems: todos, lastToolError: { toolName: "bash", message: "boom" } });
  ok(busyAllowed.length === 2 && busyAllowed[0].kind === "in_progress_todo" && busyAllowed[1].kind === "pending_todo", "allowDuringBusy keeps only gentle WIP suggestions and reduces cap: " + JSON.stringify(busyAllowed.map((a) => a.kind)));
  ok(!busyAllowed.some((a) => a.kind === "tool_error" || a.kind === "blocked_todo"), "busy allowed excludes error/blocked interrupts");

  // 10. maxAlternates + deterministic output + caps.
  const oneOnly = buildNextActions({ now: 1000, todoItems: todos, maxAlternates: 0 });
  ok(oneOnly.length === 1, "maxAlternates 0 yields only the hero");
  const many = buildNextActions({ now: 1000, todoItems: todos, maxAlternates: 99 });
  ok(many.length === 4, "maxAlternates clamped to 3 alternates (4 total)");
  const stableA = JSON.stringify(buildNextActions({ now: 1000, todoItems: todos, inboxOpenTasks: [{ id: "i1", text: "Task" }] }));
  const stableB = JSON.stringify(buildNextActions({ now: 1000, todoItems: todos, inboxOpenTasks: [{ id: "i1", text: "Task" }] }));
  ok(stableA === stableB, "buildNextActions is deterministic for the same snapshot");
  ok(typeof stableNextActionHash("abc") === "string" && stableNextActionHash("abc") === stableNextActionHash("abc") && stableNextActionHash("abc").length === 8, "hash helper is stable 8 hex chars");
  ok(buildNextActions({ now: 1000, todoItems: [{ id: 9, title: "  ", status: "pending" }] }).every((a) => a.title.length > 0), "blank titles never produce blank actions");
  ok(many.every((a) => a.title.length <= NEXT_ACTION_TITLE_MAX && a.reason.length <= NEXT_ACTION_REASON_MAX && (!a.detail || a.detail.length <= NEXT_ACTION_DETAIL_MAX)), "all fields respect length caps");

  // 11. No secret leaks across any action field.
  const leak = buildNextActions({
    now: 1000,
    todoItems: [{ id: 1, title: "Rotate api_key=1234567890abcdef", status: "blocked", details: "Bearer abcdefghijklmnopqrstuvwxyz123456" }],
    inboxOpenTasks: [{ id: "i", text: "sk-1234567890abcdef1234567890", kind: "task" }],
    git: { dirty: true, branch: "feature/sk-1234567890abcdef1234567890" },
  });
  const serialized = JSON.stringify(leak);
  ok(!serialized.includes("sk-1234567890abcdef1234567890") && !serialized.includes("1234567890abcdef") && !serialized.includes("abcdefghijklmnopqrstuvwxyz123456"), "no secret material leaks in any Next Action field/id");
  ok(leak.every((a) => typeof a.id === "string" && a.id.length <= 100 && !a.id.includes(" ")), "ids are short slug-safe strings");

  console.log(`NEXT_ACTION_OK ${checks} checks`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
