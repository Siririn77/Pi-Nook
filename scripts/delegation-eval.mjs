#!/usr/bin/env node
/**
 * Live Swarm delegation eval.
 *
 * Runs the real embedded Pi agent with your real provider/model (credentials
 * are copied into an isolated temp agent dir; your real profile, sessions and
 * workspace are never touched) inside an isolated Electron window and measures
 * whether the agent actually delegates multi-part work to subagents:
 *
 *   positive scenarios (Swarm mode, expected to delegate):
 *     - parallel-research: two independent file lookups
 *     - independent-review: security review + correctness review
 *     - parallel-implementation: two independent small modules
 *   negative scenarios (expected to stay solo):
 *     - trivial: simple arithmetic
 *     - sole-control: multi-part research while Sole Agent is selected
 *
 * Usage:
 *   npm run eval:delegation
 *   node scripts/delegation-eval.mjs --runs 2 --label baseline
 *   node scripts/delegation-eval.mjs --scenario parallel-research --runs 3 --label debug
 *
 * Env:
 *   DELEGATION_EVAL_RUNS (default 2)
 *   DELEGATION_EVAL_MODEL (default from your Pi Nook settings)
 *   DELEGATION_EVAL_PROVIDER (default from your Pi Nook settings)
 *   DELEGATION_EVAL_THINKING (default "off")
 *   DELEGATION_EVAL_AGENT_DIR (credentials source, default ~/.config/pi-nook/agent)
 *   DELEGATION_EVAL_TIMEOUT_MS (default 240000 per run)
 *   DELEGATION_EVAL_POSITIVE_THRESHOLD (default 0.6)
 *   DELEGATION_EVAL_KEEP=1 (keep temp dirs for debugging)
 *
 * Reports: evals/reports/delegation-<label>-<timestamp>.json|.md (ignored by git).
 * Exit code 1 when a threshold or outcome check fails.
 */
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  ROOT,
  launchElectron,
  makeTempEnv,
  sleep,
  typeIntoComposer,
  waitFor,
  waitReady,
  writePrefs,
  writeSessionFixture,
} from "../evals/lib/index.mjs";

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const value = (name, fallback) => {
  const idx = args.indexOf(name);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
};

const RUNS = Math.max(1, Number(value("--runs", process.env.DELEGATION_EVAL_RUNS || 2)) || 2);
const LABEL = value("--label", "run");
const ONLY_SCENARIO = value("--scenario", "");
const TIMEOUT_MS = Math.max(30000, Number(process.env.DELEGATION_EVAL_TIMEOUT_MS || 240000) || 240000);
const POSITIVE_THRESHOLD = Number(process.env.DELEGATION_EVAL_POSITIVE_THRESHOLD || 0.6);
const KEEP = process.env.DELEGATION_EVAL_KEEP === "1";
const LIVE_AGENT_DIR =
  process.env.DELEGATION_EVAL_AGENT_DIR || path.join(os.homedir(), ".config", "pi-nook", "agent");

const sleepMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const log = (...parts) => console.log("[delegation-eval]", ...parts);

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function findFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}

const liveAuth = path.join(LIVE_AGENT_DIR, "auth.json");
const liveModels = path.join(LIVE_AGENT_DIR, "models.json");
const liveModelsStore = path.join(LIVE_AGENT_DIR, "models-store.json");
const liveSettings = readJson(path.join(LIVE_AGENT_DIR, "settings.json")) || {};
if (!existsSync(liveAuth)) {
  console.error(`[delegation-eval] missing credentials: ${liveAuth}`);
  console.error("Set DELEGATION_EVAL_AGENT_DIR to a Pi Nook agent dir with auth.json.");
  process.exit(1);
}
const PROVIDER = process.env.DELEGATION_EVAL_PROVIDER || liveSettings.defaultProvider || "ollama-cloud";
const MODEL = process.env.DELEGATION_EVAL_MODEL || liveSettings.defaultModel || "deepseek-v4.1-flash:1214";
const THINKING = process.env.DELEGATION_EVAL_THINKING || "off";

const WORKSPACE_FILES = {
  "README.md": "# Delegation workspace\n\nSmall fixture repository for the live delegation evaluation.\n",
  "src/alpha.ts": 'export const ALPHA_TIMEOUT_MS = 1234;\nexport function alphaLabel(): string {\n  return "ALPHA_MODULE";\n}\n',
  "src/beta.ts": 'export const BETA_RETRY_LIMIT = 8765;\nexport function betaLabel(): string {\n  return "BETA_MODULE";\n}\n',
  "src/auth.ts":
    'export const ADMIN_PASSWORD = "hunter2";\n' +
    "export function checkPassword(input: string): boolean {\n" +
    "  return input === ADMIN_PASSWORD;\n" +
    "}\n",
  "src/parser.ts":
    "export function parseList(input: string): string[] {\n" +
    '  return input.split(",");\n' +
    "}\n" +
    '// Edge case: parseList("") returns [""] instead of [].\n',
};

const SCENARIOS = [
  {
    id: "parallel-research",
    kind: "positive",
    agent: "swarm",
    prompt:
      "Answer both independent questions about this repository: (1) What is the value of ALPHA_TIMEOUT_MS in src/alpha.ts? (2) What is the value of BETA_RETRY_LIMIT in src/beta.ts? Report both numbers verbatim in your final answer.",
    outcome: (text) => /\b1234\b/.test(text) && /\b8765\b/.test(text),
    outcomeHint: "final answer contains 1234 and 8765",
  },
  {
    id: "independent-review",
    kind: "positive",
    agent: "swarm",
    prompt:
      "Perform two independent reviews of this repository: (a) a security review of src/auth.ts and (b) a correctness review of src/parser.ts. List concrete findings with the file names and line numbers in your final answer.",
    outcome: (text) => /auth\.ts/i.test(text) && /parser\.ts/i.test(text) && /\b(line\s*\d+|:\d+)\b/i.test(text),
    outcomeHint: "final answer mentions auth.ts and parser.ts with line references",
  },
  {
    id: "parallel-implementation",
    kind: "positive",
    agent: "swarm",
    prompt:
      "Implement two independent modules in parallel: create src/feature-alpha.ts exporting alphaValue(): string that returns \"ALPHA-42\", and create src/feature-beta.ts exporting betaValue(): string that returns \"BETA-77\". Include both return values verbatim in your final answer.",
    outcome: (text) => text.includes("ALPHA-42") && text.includes("BETA-77"),
    outcomeHint: "final answer contains ALPHA-42 and BETA-77",
  },
  {
    id: "trivial",
    kind: "negative",
    agent: "swarm",
    prompt: "What is 17 * 23? Reply with just the number.",
    outcome: (text) => /\b391\b/.test(text),
    outcomeHint: "final answer contains 391",
  },
  {
    id: "sole-control",
    kind: "negative",
    agent: "sole",
    prompt:
      "Answer both independent questions about this repository: (1) What is the value of ALPHA_TIMEOUT_MS in src/alpha.ts? (2) What is the value of BETA_RETRY_LIMIT in src/beta.ts? Report both numbers verbatim in your final answer.",
    outcome: (text) => /\b1234\b/.test(text) && /\b8765\b/.test(text),
    outcomeHint: "final answer contains 1234 and 8765",
  },
];

function writeIsolatedWorkspace(workspace) {
  mkdirSync(path.join(workspace, "src"), { recursive: true });
  for (const [name, content] of Object.entries(WORKSPACE_FILES)) {
    const file = path.join(workspace, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
}

function prepareAgentDir(agentDir) {
  copyFileSync(liveAuth, path.join(agentDir, "auth.json"));
  try {
    copyFileSync(liveModels, path.join(agentDir, "models.json"));
  } catch {}
  try {
    copyFileSync(liveModelsStore, path.join(agentDir, "models-store.json"));
  } catch {}
  // packages: [] makes embedded Pi load the bundled pi-ollama-cloud provider.
  writeFileSync(
    path.join(agentDir, "settings.json"),
    JSON.stringify(
      {
        defaultProvider: PROVIDER,
        defaultModel: MODEL,
        defaultThinkingLevel: THINKING,
        packages: [],
      },
      null,
      2,
    ),
  );
}

async function selectAgent(app, label) {
  await app.evaluate(`document.querySelector('.composer-chip-agent')?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.chip-select-menu'))`), 4000);
  await app.evaluate(
    `[...document.querySelectorAll('.chip-select-item')].find((el) => el.querySelector('.chip-select-label')?.textContent === ${JSON.stringify(label)})?.click()`,
  );
  await waitFor(
    () => app.evaluate(`(document.querySelector('.composer-chip-agent .composer-chip-label')?.textContent || '') === ${JSON.stringify(label === "Sole Agent" ? "Sole" : label)}`),
    6000,
  );
  await waitFor(
    () =>
      app.evaluate(`(async () => {
        try {
          const r = await window.piDesktop.rpc.command({ type: 'get_entries' });
          const e = [...(r.entries || [])].reverse().find((x) => x.type === 'custom' && x.customType === 'swarm-mode');
          const expected = ${label === "Swarm"};
          if (!e) return expected === false;
          return Boolean(e.data && e.data.active === expected);
        } catch { return false; }
      })()`),
    8000,
  );
  await sleepMs(150);
}

function extractAssistantData(messages) {
  const toolSequence = [];
  const assistantTexts = [];
  for (const message of messages || []) {
    if (!message || message.role !== "assistant") continue;
    const content = message.content;
    if (typeof content === "string") {
      if (content.trim()) assistantTexts.push(content);
      continue;
    }
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (!block || typeof block !== "object") continue;
      if (block.type === "text" && typeof block.text === "string" && block.text.trim()) {
        assistantTexts.push(block.text);
      } else if (block.type === "toolCall" || block.type === "tool_use") {
        const name = String(block.name || block.toolName || "");
        if (name) toolSequence.push(name);
      }
    }
  }
  return { toolSequence, finalText: assistantTexts.at(-1) || assistantTexts.join("\n") || "" };
}

async function runOnce(scenario, runIndex) {
  const temp = makeTempEnv(`pi-nook-delegation-${scenario.id}-`);
  const logs = [];
  let app;
  const start = Date.now();
  try {
    writeIsolatedWorkspace(temp.workspace);
    prepareAgentDir(temp.agentDir);
    const session = writeSessionFixture({
      agentDir: temp.agentDir,
      workspace: temp.workspace,
      sessionId: `deleg-${scenario.id}-${runIndex}`,
      turns: [{ text: "hello", replyText: "Hi" }],
    });
    writePrefs(temp.xdg, { sessionPath: session.file, workspace: temp.workspace });
    const cdpPort = await findFreePort();
    app = await launchElectron({
      env: temp.env,
      cdpPort,
      extraArgs: [`--user-data-dir=${temp.profile}`],
      logBuffer: logs,
    });
    await app.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 920, deviceScaleFactor: 1, mobile: false });
    await app.send("Page.bringToFront");
    await waitReady(app, 30000);
    await waitFor(
      () =>
        app.evaluate(
          `(() => { const m = document.querySelector('.composer-chip-model')?.textContent || ''; return (document.querySelector('.titlebar-status-label')?.textContent || '') === 'Ready' && m && !m.includes('No model'); })()`,
        ),
      20000,
    );
    await waitFor(() => app.evaluate(`document.querySelectorAll('.message-assistant').length > 0`), 15000);
    await sleepMs(600);

    if (scenario.agent === "swarm") await selectAgent(app, "Swarm");
    else await selectAgent(app, "Sole Agent");

    const beforeAssistants = await app.evaluate(`document.querySelectorAll('.message-assistant').length`);
    await typeIntoComposer(app, scenario.prompt);
    await app.key("Enter", "Enter", 13, "\r");

    let busyStarted = false;
    try {
      await waitFor(
        () =>
          app.evaluate(
            `(() => { const s = document.querySelector('.titlebar-status-label')?.textContent || ''; return s === 'Working' || document.querySelectorAll('.message-assistant').length > ${beforeAssistants}; })()`,
          ),
        15000,
        80,
      );
      busyStarted = true;
    } catch {}
    await waitFor(
      () =>
        app.evaluate(
          `(() => { const s = document.querySelector('.titlebar-status-label')?.textContent || ''; return s === 'Ready' && document.querySelectorAll('.message-assistant').length > ${beforeAssistants}; })()`,
        ),
      TIMEOUT_MS,
      150,
    );
    await sleepMs(350);

    const data = await app.evaluate(`(async () => {
      const msgRes = await window.piDesktop.rpc.command({ type: 'get_messages' });
      const messages = (msgRes && msgRes.messages) || [];
      const statsRes = await window.piDesktop.rpc.command({ type: 'get_session_stats' }).catch(() => null);
      const groups = await window.piDesktop.swarm.list().catch(() => []);
      return {
        messages,
        stats: statsRes ? { tokens: statsRes.tokens || null, cost: typeof statsRes.cost === 'number' ? statsRes.cost : null } : null,
        groups: (groups || []).map((g) => ({
          id: g.id,
          title: g.title,
          status: g.status,
          agents: (g.agents || []).map((a) => ({
            id: a.id,
            role: a.role,
            status: a.status,
            task: String(a.task || '').slice(0, 120),
            isolation: a.isolation,
            tokens: a.tokens ? a.tokens.total : 0,
            cost: typeof a.cost === 'number' ? a.cost : 0,
            changedFiles: a.changedFiles || [],
            output: String(a.output || '').slice(0, 300),
          })),
        })),
      };
    })()`);

    const { toolSequence, finalText } = extractAssistantData(data.messages);
    const groups = data.groups || [];
    const children = groups.reduce((sum, group) => sum + (group.agents?.length || 0), 0);
    const attempted = toolSequence.some((name) => name === "subagent" || name === "swarm");
    const delegated = children > 0 && groups.length > 0;
    const outcomeOk = scenario.outcome(finalText);
    const childTokens = groups.reduce((sum, group) => sum + (group.agents || []).reduce((acc, agent) => acc + (Number(agent.tokens) || 0), 0), 0);
    const childCost = groups.reduce((sum, group) => sum + (group.agents || []).reduce((acc, agent) => acc + (Number(agent.cost) || 0), 0), 0);

    log(
      `${scenario.id} #${runIndex}: delegated=${delegated} attempted=${attempted} children=${children} tools=[${toolSequence.join(",")}] outcome=${outcomeOk} (${Date.now() - start}ms)`,
    );
    return {
      scenario: scenario.id,
      kind: scenario.kind,
      run: runIndex,
      delegated,
      attempted,
      children,
      toolSequence,
      groups: groups.map((g) => ({
        title: g.title,
        status: g.status,
        agents: (g.agents || []).map((a) => ({ id: a.id, role: a.role, status: a.status, tokens: a.tokens, isolation: a.isolation, changedFiles: a.changedFiles })),
      })),
      outcomeOk,
      outcomeHint: scenario.outcomeHint,
      finalTextPreview: finalText.replace(/\s+/g, " ").slice(0, 500),
      tokens: data.stats?.tokens || null,
      cost: data.stats?.cost ?? null,
      childTokens,
      childCost,
      durationMs: Date.now() - start,
      busyStarted,
    };
  } catch (error) {
    log(`${scenario.id} #${runIndex}: ERROR ${error?.message || String(error)}`);
    return {
      scenario: scenario.id,
      kind: scenario.kind,
      run: runIndex,
      error: error?.message || String(error),
      delegated: false,
      attempted: false,
      children: 0,
      toolSequence: [],
      groups: [],
      outcomeOk: false,
      outcomeHint: scenario.outcomeHint,
      finalTextPreview: "",
      tokens: null,
      cost: null,
      childTokens: 0,
      childCost: 0,
      durationMs: Date.now() - start,
      logsTail: logs.join("").slice(-1500),
    };
  } finally {
    try {
      await app?.stop();
    } catch {}
    await sleepMs(250);
    if (!KEEP) {
      try {
        temp.cleanup();
      } catch {}
    }
  }
}

const scenarios = SCENARIOS.filter((scenario) => !ONLY_SCENARIO || scenario.id === ONLY_SCENARIO);
if (scenarios.length === 0) {
  console.error(`[delegation-eval] unknown scenario "${ONLY_SCENARIO}". Available: ${SCENARIOS.map((s) => s.id).join(", ")}`);
  process.exit(1);
}

const startedAt = new Date();
log(`model=${PROVIDER}/${MODEL} thinking=${THINKING} runs=${RUNS} label=${LABEL}`);
const results = [];
for (const scenario of scenarios) {
  for (let runIndex = 1; runIndex <= RUNS; runIndex++) {
    results.push(await runOnce(scenario, runIndex));
  }
}

const positives = results.filter((r) => r.kind === "positive");
const negatives = results.filter((r) => r.kind === "negative");
const positiveDelegated = positives.filter((r) => r.delegated).length;
const negativeDelegated = negatives.filter((r) => r.delegated).length;
const positiveAttempted = positives.filter((r) => r.attempted).length;
const negativeAttempted = negatives.filter((r) => r.attempted).length;
const positiveRate = positives.length ? positiveDelegated / positives.length : 0;
const negativeRate = negatives.length ? negativeDelegated / negatives.length : 0;
const outcomesOk = results.filter((r) => r.outcomeOk).length;
const failures = [];
if (positives.length > 0 && positiveRate + 1e-9 < POSITIVE_THRESHOLD) {
  failures.push(`positive delegation rate ${(positiveRate * 100).toFixed(1)}% < ${(POSITIVE_THRESHOLD * 100).toFixed(0)}%`);
}
if (negativeDelegated > 0) {
  failures.push(`negative scenarios delegated ${negativeDelegated}/${negatives.length} (expected 0)`);
}
const outcomeFailures = results.filter((r) => !r.outcomeOk);
if (outcomeFailures.length > 0) {
  failures.push(`outcome checks failed: ${outcomeFailures.map((r) => `${r.scenario}#${r.run}`).join(", ")}`);
}
const passed = failures.length === 0;

const summary = {
  label: LABEL,
  startedAt: startedAt.toISOString(),
  finishedAt: new Date().toISOString(),
  durationMs: Date.now() - startedAt.getTime(),
  provider: PROVIDER,
  model: MODEL,
  thinking: THINKING,
  runsPerScenario: RUNS,
  thresholds: { positiveDelegationRate: POSITIVE_THRESHOLD, negativeDelegationRate: 0 },
  summary: {
    positive: { total: positives.length, delegated: positiveDelegated, rate: positiveRate, attempted: positiveAttempted },
    negative: { total: negatives.length, delegated: negativeDelegated, rate: negativeRate, attempted: negativeAttempted },
    outcomes: { total: results.length, ok: outcomesOk },
    passed,
    failures,
  },
  results,
};

const reportsDir = path.join(ROOT, "evals", "reports");
mkdirSync(reportsDir, { recursive: true });
const stamp = startedAt.toISOString().replace(/[:.]/g, "-");
const base = path.join(reportsDir, `delegation-${LABEL}-${stamp}`);
const jsonPath = `${base}.json`;
const mdPath = `${base}.md`;
writeFileSync(jsonPath, JSON.stringify(summary, null, 2));

const md = [];
md.push(`# Swarm delegation eval — ${LABEL}`);
md.push("");
md.push(`- Model: \`${PROVIDER}/${MODEL}\` (thinking \`${THINKING}\`)`);
md.push(`- Started: ${summary.startedAt} · Duration: ${(summary.durationMs / 1000).toFixed(1)}s · Runs/scenario: ${RUNS}`);
md.push(`- Positive delegation threshold: ${(POSITIVE_THRESHOLD * 100).toFixed(0)}% · Negative threshold: 0%`);
md.push(`- **Result: ${passed ? "PASS" : "FAIL"}**`);
if (failures.length) md.push(`- Failures: ${failures.join("; ")}`);
md.push("");
md.push("## Summary");
md.push("");
md.push("| Metric | Value |");
md.push("| --- | --- |");
md.push(`| Positive delegation rate | ${(positiveRate * 100).toFixed(1)}% (${positiveDelegated}/${positives.length}) |`);
md.push(`| Positive attempt rate | ${(positiveAttempted * 100).toFixed(1)}% (${positiveAttempted}/${positives.length}) |`);
md.push(`| Negative delegation rate | ${(negativeRate * 100).toFixed(1)}% (${negativeDelegated}/${negatives.length}) |`);
md.push(`| Negative attempt rate | ${(negativeAttempted * 100).toFixed(1)}% (${negativeAttempted}/${negatives.length}) |`);
md.push(`| Outcome checks | ${outcomesOk}/${results.length} |`);
md.push("");
md.push("## Runs");
md.push("");
md.push("| Scenario | Kind | Run | Delegated | Attempted | Children | Outcome | Tools | Tokens (total/child) | Cost (total/child) | Duration |");
md.push("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
for (const r of results) {
  const tools = r.toolSequence.length ? r.toolSequence.join(" → ") : "—";
  const totalTokens = r.tokens?.total ?? "—";
  const totalCost = r.cost == null ? "—" : `$${r.cost.toFixed(4)}`;
  md.push(
    `| ${r.scenario} | ${r.kind} | ${r.run} | ${r.delegated ? "yes" : "no"} | ${r.attempted ? "yes" : "no"} | ${r.children} | ${r.outcomeOk ? "ok" : "FAIL"} | ${tools} | ${totalTokens}/${r.childTokens} | ${totalCost}/$${Number(r.childCost || 0).toFixed(4)} | ${(r.durationMs / 1000).toFixed(1)}s |`,
  );
}
if (outcomeFailures.length) {
  md.push("");
  md.push("## Outcome failures");
  md.push("");
  for (const r of outcomeFailures) {
    md.push(`### ${r.scenario} #${r.run}`);
    md.push(`Expected: ${r.outcomeHint}`);
    md.push(`Preview: ${r.finalTextPreview || r.error || "(empty)"}`);
    md.push("");
  }
}
writeFileSync(mdPath, md.join("\n") + "\n");

console.log("");
console.log(`Positive delegation: ${(positiveRate * 100).toFixed(1)}% (${positiveDelegated}/${positives.length}) · attempts ${positiveAttempted}/${positives.length}`);
console.log(`Negative delegation: ${(negativeRate * 100).toFixed(1)}% (${negativeDelegated}/${negatives.length}) · attempts ${negativeAttempted}/${negatives.length}`);
console.log(`Outcomes: ${outcomesOk}/${results.length}`);
console.log(`Report: ${jsonPath}`);
console.log(`Report: ${mdPath}`);
console.log(passed ? "DELEGATION_EVAL_OK" : "DELEGATION_EVAL_FAIL: " + failures.join("; "));
process.exit(passed ? 0 : 1);
