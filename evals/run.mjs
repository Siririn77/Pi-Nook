#!/usr/bin/env node
/**
 * Pi Nook eval runner.
 *
 * Usage:
 *   node evals/run.mjs [--suite unit|runtime|ui|all] [--case name[,name]] [--list] [--report] [--json]
 *
 * Reports are written to evals/reports/<timestamp>.json and .md.
 * Artifacts (screenshots) go to evals/reports/artifacts/<run-id>/.
 * Cases run sequentially so vendor/build and Electron single-instance locks never race.
 */
import { spawn } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { cases, suites } from "./manifest.mjs";
import { ROOT } from "./lib/paths.mjs";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const value = (name) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
};
const repeated = (name) => {
  const values = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === name && args[i + 1]) values.push(...args[i + 1].split(",").map((v) => v.trim()).filter(Boolean));
  }
  return values;
};

const reportsDir = path.join(ROOT, "evals", "reports");
mkdirSync(reportsDir, { recursive: true });

function latestReport() {
  const files = readdirSync(reportsDir)
    .filter((name) => /^\d{4}-\d{2}-\d{2}T.*\.json$/.test(name))
    .map((name) => ({ name, file: path.join(reportsDir, name), mtime: statSync(path.join(reportsDir, name)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);
  return files[0] || null;
}

const FAILURE_MARKER_RE = /\b(FAIL|FAILED|TEST_ERROR|ERROR|Error|Exception|timeout|timed out|not ok|killed|signal)\b/i;

function failureTails(result) {
  const stdout = String(result.stdoutTail || "").trim();
  const stderr = String(result.stderrTail || "").trim();
  return {
    stdout,
    stderr,
    stdoutFailed: FAILURE_MARKER_RE.test(stdout),
    stderrFailed: FAILURE_MARKER_RE.test(stderr),
  };
}

function failureTail(result, maxChars = 5000) {
  const { stdout, stderr, stdoutFailed, stderrFailed } = failureTails(result);
  if (!stdout) return stderr.slice(-maxChars);
  if (!stderr) return stdout.slice(-maxChars);
  if (stderrFailed && !stdoutFailed) return stderr.slice(-maxChars);
  if (stdoutFailed && !stderrFailed) return stdout.slice(-maxChars);
  const half = Math.max(400, Math.floor(maxChars / 2));
  return `${stdout.slice(-half)}\n--- stderr ---\n${stderr.slice(-half)}`;
}

function failureReportLines(result, maxLines = 12) {
  const { stdout, stderr, stdoutFailed, stderrFailed } = failureTails(result);
  const lines = [];
  const includeStdout = Boolean(stdout) && (stdoutFailed || !stderrFailed || !stderr);
  const includeStderr = Boolean(stderr) && (stderrFailed || !stdoutFailed || !stdout);
  if (includeStdout) lines.push(...stdout.split("\n").slice(-Math.max(4, maxLines - (includeStderr ? 4 : 0))));
  if (includeStderr) {
    const stderrLines = stderr.split("\n").slice(-(includeStdout ? 4 : maxLines));
    lines.push(...stderrLines.map((line, i) => (i === 0 ? `[stderr] ${line}` : line)));
  }
  return lines.slice(-maxLines);
}

function printReport(report, file) {
  console.log(`\nEval report${file ? ` (${path.relative(ROOT, file)})` : ""}`);
  console.log(`run: ${report.runId} · ${report.durationMs}ms · ${report.totals.passed}/${report.totals.total} passed${report.totals.failed ? ` · ${report.totals.failed} failed` : ""}`);
  for (const result of report.results) {
    const mark = result.status === "passed" ? "PASS" : result.status.toUpperCase();
    console.log(`  [${mark}] ${result.suite.padEnd(7)} ${result.name.padEnd(20)} ${String(result.durationMs).padStart(6)}ms${result.port ? ` :${result.port}` : ""}`);
    if (result.status !== "passed") {
      const tail = failureReportLines(result, 12).join("\n        ");
      if (tail) console.log(`        ${tail}`);
    }
  }
}

function markdownReport(report) {
  const lines = [
    `# Pi Nook eval report — ${report.runId}`,
    "",
    `- Started: ${report.startedAt}`,
    `- Duration: ${report.durationMs} ms`,
    `- Suite: ${report.suite}`,
    `- Result: **${report.totals.passed}/${report.totals.total} passed${report.totals.failed ? `, ${report.totals.failed} failed` : ""}**`,
    "",
    "| Status | Suite | Case | Duration | Port |",
    "| --- | --- | --- | ---: | ---: |",
    ...report.results.map((r) => `| ${r.status} | ${r.suite} | ${r.name} | ${r.durationMs} ms | ${r.port || "-"} |`),
    "",
  ];
  const failed = report.results.filter((r) => r.status !== "passed");
  if (failed.length > 0) {
    lines.push("## Failures", "");
    for (const r of failed) {
      lines.push(`### ${r.name} (${r.status})`, "", "```text", failureTail(r, 5000), "```", "");
    }
  }
  return lines.join("\n");
}

function findFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function readPidRegistry(dir) {
  const pids = [];
  let entries = [];
  try {
    entries = readdirSync(dir);
  } catch {
    return pids;
  }
  for (const name of entries) {
    const match = /^electron-(\d+)\.json$/.exec(name);
    if (!match) continue;
    const filenamePid = Number(match[1]);
    if (!Number.isSafeInteger(filenamePid) || filenamePid <= 1 || filenamePid === process.pid) continue;
    const file = path.join(dir, name);
    try {
      // Only regular files named electron-<pid>.json whose JSON pid matches the filename.
      if (!lstatSync(file).isFile()) continue;
      const data = JSON.parse(readFileSync(file, "utf8"));
      const candidate = data?.pid;
      if (typeof candidate !== "number" || !Number.isSafeInteger(candidate) || candidate !== filenamePid) continue;
      if (candidate <= 1 || candidate === process.pid) continue;
      if (!pids.includes(candidate)) pids.push(candidate);
    } catch {
      // Ignore malformed, unreadable or mismatched registry entries.
    }
  }
  return pids;
}

function pidIsAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code !== "ESRCH";
  }
}

function signalPid(pid, signal) {
  if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid) return false;
  try {
    process.kill(-pid, signal);
    return true;
  } catch {
    // fall through to direct PID fallback (group missing or not a group leader)
  }
  try {
    process.kill(pid, signal);
    return true;
  } catch {
    return false;
  }
}

async function cleanupPidRegistry(pidDir) {
  const pids = readPidRegistry(pidDir).filter((pid) => pidIsAlive(pid));
  const termTargets = [];
  for (const pid of pids) {
    if (signalPid(pid, "SIGTERM")) termTargets.push(pid);
  }
  if (termTargets.length > 0) {
    const start = Date.now();
    while (Date.now() - start < 500 && termTargets.some((pid) => pidIsAlive(pid))) await sleep(50);
    for (const pid of termTargets) {
      if (pidIsAlive(pid)) signalPid(pid, "SIGKILL");
    }
    const killStart = Date.now();
    while (Date.now() - killStart < 300 && termTargets.some((pid) => pidIsAlive(pid))) await sleep(50);
  }
  try {
    rmSync(pidDir, { recursive: true, force: true });
  } catch {}
  try {
    const parent = path.dirname(pidDir);
    if (readdirSync(parent).length === 0) rmdirSync(parent);
  } catch {}
}

async function runCase(entry, index, runId) {
  const started = Date.now();
  const file = path.join(ROOT, "evals", entry.file);
  if (!existsSync(file)) {
    return { entry, status: "failed", durationMs: 0, exitCode: -1, port: null, stdout: "", stderr: `Case file missing: ${entry.file}`, timedOut: false };
  }
  let port = null;
  let pidDir = null;
  let stdout = "";
  let stderr = "";
  let timedOut = false;
  try {
    port = await findFreePort();
    const artifacts = path.join(reportsDir, "artifacts", runId);
    mkdirSync(artifacts, { recursive: true });
    pidDir = path.join(
      artifacts,
      "pids",
      `${String(index + 1).padStart(2, "0")}-${entry.name.replace(/[^A-Za-z0-9._-]+/g, "_")}`,
    );
    mkdirSync(pidDir, { recursive: true });
    const env = {
      ...process.env,
      PI_NOOK_EVAL_ROOT: ROOT,
      PI_NOOK_EVAL_CDP_PORT: String(port),
      CDP_PORT: String(port),
      PI_NOOK_EVAL_ARTIFACTS: artifacts,
      PI_NOOK_EVAL_PID_DIR: pidDir,
      PI_NOOK_EVAL_HEADLESS: "1",
      ...(entry.env || {}),
    };
    for (const key of ["ELECTRON_RUN_AS_NODE"]) delete env[key];
    return await new Promise((resolve) => {
      const child = spawn(process.execPath, [file], { cwd: ROOT, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
      let settled = false;
      let cleanupPromise = null;
      let timer = null;
      const runCleanup = () => {
        if (!cleanupPromise) cleanupPromise = cleanupPidRegistry(pidDir);
        return cleanupPromise;
      };
      const settle = (result) => {
        if (settled) return;
        settled = true;
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        resolve(result);
      };
      const capture = (chunk, target) => {
        if (target === "stdout") stdout += chunk;
        else stderr += chunk;
      };
      child.stdout?.on("data", (chunk) => {
        capture(chunk.toString(), "stdout");
        process.stdout.write(String(chunk));
      });
      child.stderr?.on("data", (chunk) => {
        capture(chunk.toString(), "stderr");
        process.stderr.write(String(chunk));
      });
      const killCaseGroup = (signal) => {
        if (!child.pid) return;
        try {
          process.kill(-child.pid, signal);
        } catch {
          try {
            child.kill(signal);
          } catch {}
        }
      };
      const finish = (result) => {
        runCleanup()
          .catch(() => {})
          .finally(() => settle(result));
      };
      timer = setTimeout(() => {
        timedOut = true;
        killCaseGroup("SIGKILL");
        finish({
          entry,
          status: "timeout",
          durationMs: Date.now() - started,
          exitCode: child.exitCode,
          port,
          stdout,
          stderr,
          timedOut: true,
        });
      }, entry.timeoutMs || 180_000);
      child.once("close", (code) => {
        clearTimeout(timer);
        timer = null;
        finish({
          entry,
          status: code === 0 && !timedOut ? "passed" : timedOut ? "timeout" : "failed",
          durationMs: Date.now() - started,
          exitCode: code,
          port,
          stdout,
          stderr,
          timedOut,
        });
      });
      child.once("error", (error) => {
        clearTimeout(timer);
        timer = null;
        finish({
          entry,
          status: "failed",
          durationMs: Date.now() - started,
          exitCode: -1,
          port,
          stdout,
          stderr: `${stderr}${stderr ? "\n" : ""}${error?.message || error}`,
          timedOut: false,
        });
      });
    });
  } catch (error) {
    if (pidDir) {
      try {
        await cleanupPidRegistry(pidDir);
      } catch {}
    }
    return {
      entry,
      status: "failed",
      durationMs: Date.now() - started,
      exitCode: -1,
      port,
      stdout,
      stderr: `${stderr}${stderr ? "\n" : ""}setup error: ${error?.message || error}`,
      timedOut,
    };
  }
}

async function main() {
  if (flag("--list")) {
    for (const entry of cases) console.log(`${entry.suite.padEnd(7)} ${entry.name.padEnd(20)} ${entry.file}${entry.env ? ` env=${JSON.stringify(entry.env)}` : ""}`);
    return;
  }
  if (flag("--report")) {
    const latest = latestReport();
    if (!latest) {
      console.error("No eval report found yet. Run `npm run eval` first.");
      process.exit(1);
    }
    const report = JSON.parse(readFileSync(latest.file, "utf8"));
    if (flag("--json")) console.log(JSON.stringify(report, null, 2));
    else printReport(report, latest.file);
    process.exit(report.totals.failed > 0 ? 1 : 0);
  }

  const suiteArg = value("--suite") || (flag("--unit") ? "unit" : flag("--ui") ? "ui" : "all");
  const selectedCases = repeated("--case");
  let entries = cases;
  if (suiteArg !== "all") {
    if (!suites.includes(suiteArg)) {
      console.error(`Unknown suite "${suiteArg}". Choose: all, ${suites.join(", ")}`);
      process.exit(2);
    }
    entries = entries.filter((entry) => entry.suite === suiteArg);
  }
  if (selectedCases.length > 0) {
    const known = new Set(cases.map((entry) => entry.name));
    const unknown = selectedCases.filter((name) => !known.has(name));
    if (unknown.length > 0) {
      console.error(`Unknown case(s): ${unknown.join(", ")}. Use --list to see available cases.`);
      process.exit(2);
    }
    entries = entries.filter((entry) => selectedCases.includes(entry.name));
  }
  if (entries.length === 0) {
    console.error("No eval cases selected.");
    process.exit(2);
  }
  if (!existsSync(path.join(ROOT, "dist-electron", "main.mjs")) || !existsSync(path.join(ROOT, "dist", "index.html"))) {
    console.error("Build artifacts are missing. Run `npm run build` before eval UI/runtime cases.");
  }

  const startedAt = new Date();
  const runId = startedAt.toISOString().replace(/[:.]/g, "-");
  const runStart = Date.now();
  console.log(`[eval] run ${runId} · suite=${suiteArg} · ${entries.length} case(s)`);
  const results = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    console.log(`\n[eval] ▶ ${entry.name} (${entry.suite}) [${i + 1}/${entries.length}]`);
    const result = await runCase(entry, i, runId);
    console.log(`[eval] ${result.status === "passed" ? "✔" : "✘"} ${entry.name} · ${result.durationMs}ms`);
    results.push({
      name: entry.name,
      suite: entry.suite,
      file: entry.file,
      status: result.status,
      durationMs: result.durationMs,
      exitCode: result.exitCode,
      port: result.port,
      timedOut: result.timedOut,
      stdoutTail: result.stdout.slice(-12_000),
      stderrTail: result.stderr.slice(-12_000),
    });
  }
  const finishedAt = new Date();
  const report = {
    runId,
    root: ROOT,
    suite: suiteArg,
    startedAt: startedAt.toISOString(),
    finishedAt: finishedAt.toISOString(),
    durationMs: Date.now() - runStart,
    totals: {
      total: results.length,
      passed: results.filter((r) => r.status === "passed").length,
      failed: results.filter((r) => r.status !== "passed").length,
    },
    results,
  };
  const jsonFile = path.join(reportsDir, `${runId}.json`);
  const mdFile = path.join(reportsDir, `${runId}.md`);
  writeFileSync(jsonFile, JSON.stringify(report, null, 2) + "\n");
  writeFileSync(mdFile, markdownReport(report) + "\n");
  writeFileSync(path.join(reportsDir, "latest.json"), JSON.stringify(report, null, 2) + "\n");
  writeFileSync(path.join(reportsDir, "latest.md"), markdownReport(report) + "\n");
  printReport(report, jsonFile);
  console.log(`\n[eval] reports: ${path.relative(ROOT, jsonFile)}, ${path.relative(ROOT, mdFile)}`);
  process.exit(report.totals.failed > 0 ? 1 : 0);
}

main().catch((error) => {
  console.error("[eval] fatal:", error?.stack || error);
  process.exit(1);
});
