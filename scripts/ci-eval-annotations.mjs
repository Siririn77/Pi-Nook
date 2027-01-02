#!/usr/bin/env node
/**
 * ci-eval-annotations — surface failed eval cases and performance smoke checks
 * as GitHub Actions annotations and a concise job step summary.
 *
 * Best-effort diagnostics: missing or corrupt reports never fail the CI step.
 * Reads evals/reports/latest.json (falling back to the newest timestamped
 * report) and perf-report.json from the repository working directory.
 */
import { appendFileSync, existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const root = process.cwd();
const reportsDir = path.join(root, "evals", "reports");
const latestPath = path.join(reportsDir, "latest.json");
const perfPath = path.join(root, "perf-report.json");
const summaryFile = process.env.GITHUB_STEP_SUMMARY || "";
const MAX_MESSAGE = 4000;
const TAIL_CHARS = 1500;

function readJson(file) {
  try {
    if (!existsSync(file)) return null;
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function escapeData(value) {
  return String(value ?? "")
    .replace(/%/g, "%25")
    .replace(/\r/g, "%0D")
    .replace(/\n/g, "%0A");
}

function escapeProperty(value) {
  return escapeData(value).replace(/:/g, "%3A").replace(/,/g, "%2C");
}

function combinedTail(result) {
  const stdout = String(result?.stdoutTail || "").trim();
  const stderr = String(result?.stderrTail || "").trim();
  const parts = [];
  if (stdout) parts.push(stdout);
  if (stderr) parts.push(`--- stderr ---\n${stderr}`);
  const combined = parts.join("\n");
  // Eval output often ends with verbose Electron/bridge logs after the actual
  // FAIL/stack lines; pick failure-relevant lines (with a little context) first
  // so annotations show the actionable cause instead of unrelated trailing logs.
  const lines = combined.split(/\r?\n/);
  const picked = [];
  const seen = new Set();
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^(?:FAIL\b|BROWSER_?FAIL|BROWSER_UI_FAIL|EVAL_FAILED|SCREENSHOT_DIAGNOSTIC|\[onboarding\] launching)|\bwaitFor timeout\b|\bTypeError\b|\bAssertionError\b|\bError:\s|\[eval\] ✘/i.test(line)) {
      const start = Math.max(0, i - 1);
      const end = Math.min(lines.length, i + 3);
      for (let j = start; j < end; j += 1) {
        const key = `${j}`;
        if (!seen.has(key)) {
          seen.add(key);
          picked.push(lines[j]);
        }
      }
    }
  }
  const focused = picked.join("\n").trim();
  const source = focused || combined;
  return source.length > TAIL_CHARS ? source.slice(-TAIL_CHARS) : source;
}

function newestReport() {
  try {
    const candidates = readdirSync(reportsDir)
      .filter((name) => /^\d{4}-\d{2}-\d{2}T.*\.json$/.test(name))
      .map((name) => {
        const file = path.join(reportsDir, name);
        let mtime = 0;
        try {
          mtime = statSync(file).mtimeMs;
        } catch {}
        return { file, mtime };
      })
      .sort((a, b) => b.mtime - a.mtime);
    for (const { file } of candidates) {
      const report = readJson(file);
      if (report && typeof report === "object" && Array.isArray(report.results)) return report;
    }
  } catch {}
  return null;
}

function summarizeExternalLoad(load) {
  if (!load || typeof load !== "object") return String(load);
  const parts = [];
  if (Array.isArray(load.loadavg)) parts.push(`loadavg=[${load.loadavg.join(", ")}]`);
  if (load.cores !== undefined) parts.push(`cores=${load.cores}`);
  if (load.freeMemPct !== undefined) parts.push(`freeMemPct=${load.freeMemPct}`);
  if (Array.isArray(load.topCpuProcesses) && load.topCpuProcesses.length > 0) {
    const top = load.topCpuProcesses
      .slice(0, 3)
      .map((entry) => `${entry?.cmd || "unknown"} (${entry?.cpuPct ?? "?"}%)`)
      .join(", ");
    parts.push(`topCpu=[${top}]`);
  }
  if (parts.length === 0) return JSON.stringify(load).slice(0, 500);
  return parts.join("; ");
}

function markdownTail(result) {
  const tail = combinedTail(result)
    .replace(/[\r\n]+/g, " ")
    .replace(/\|/g, "\\|")
    .trim();
  const clipped = tail.length > 300 ? `...${tail.slice(-300)}` : tail;
  return clipped || "(no output tail)";
}

const summary = [];
const report = (() => {
  const latest = readJson(latestPath);
  if (latest && Array.isArray(latest.results)) return latest;
  return newestReport();
})();

try {
  if (!report) {
    console.log("::warning title=Eval annotations::No eval report found");
    summary.push("## CI failure annotations", "", "- Eval report: not found");
  } else {
    const results = Array.isArray(report.results) ? report.results : [];
    const failedResults = results.filter((result) => !result || result.status !== "passed");
    const totals = report.totals && typeof report.totals === "object" ? report.totals : {};
    const totalFailed = Number.isFinite(Number(totals.failed)) ? Number(totals.failed) : failedResults.length;
    const totalCount = Number.isFinite(Number(totals.total)) ? Number(totals.total) : results.length;
    const totalPassed = Number.isFinite(Number(totals.passed)) ? Number(totals.passed) : results.length - failedResults.length;
    summary.push("## CI failure annotations", "");
    summary.push(`- Eval report: \`${report.runId || "unknown"}\` — **${totalPassed}/${totalCount} passed**, **${totalFailed} failed**`);
    if (failedResults.length > 0) {
      summary.push("", "| Case | Suite | Status | Tail |", "| --- | --- | --- | --- |");
      for (const result of failedResults) {
        const name = String(result?.name || "unknown");
        const status = String(result?.status || "failed");
        const suite = String(result?.suite || "unknown");
        const rawMessage = combinedTail(result) || "No output tail captured.";
        const message = escapeData(rawMessage.slice(0, MAX_MESSAGE));
        console.log(`::error title=Eval ${escapeProperty(name)} (${escapeProperty(status)})::${message}`);
        summary.push(`| \`${name}\` | ${suite} | ${status} | ${markdownTail(result)} |`);
      }
    } else {
      summary.push("", "- No failed eval cases.");
    }
  }

  const perf = readJson(perfPath);
  if (perf && typeof perf === "object") {
    const failedChecks = Array.isArray(perf.failedChecks) ? perf.failedChecks.map(String) : [];
    if (perf.ok !== true || failedChecks.length > 0 || perf.error || perf.timedOut === true) {
      const parts = [];
      parts.push(`failed: ${failedChecks.length > 0 ? failedChecks.join(", ") : "ok is not true"}`);
      if (perf.error) parts.push(`error: ${perf.error}`);
      if (perf.timedOut === true) parts.push("timedOut: true");
      if (perf.profile) parts.push(`profile: ${perf.profile}`);
      const streamFrames = perf.metrics?.stream?.frames;
      const scrollFrames = perf.metrics?.scroll?.frames;
      if (streamFrames) parts.push(`stream max=${streamFrames.max}ms p95=${streamFrames.p95}ms over50=${streamFrames.over50} frames=${streamFrames.frames} longtasks=${perf.metrics?.stream?.longtaskCount ?? "?"}`);
      const streamPerf = perf.metrics?.stream?.perf;
      if (streamPerf) parts.push(`stream task=${Math.round(Number(streamPerf.TaskDuration) || 0)}ms script=${Math.round(Number(streamPerf.ScriptDuration) || 0)}ms layout=${streamPerf.LayoutCount ?? "?"}`);
      if (scrollFrames) parts.push(`scroll max=${scrollFrames.max}ms over50=${scrollFrames.over50} frames=${scrollFrames.frames} longtasks=${perf.metrics?.scroll?.longtaskCount ?? "?"}`);
      if (perf.metrics?.typing) parts.push(`typing max=${perf.metrics.typing.frames?.max ?? "?"}ms longtasks=${perf.metrics.typing.longtaskCount ?? "?"}`);
      const idle = perf.metrics?.idle;
      if (idle) parts.push(`idle cpu renderer=${idle.cpu?.renderer ?? "?"}% gpu=${idle.cpu?.gpu ?? "?"}% main=${idle.cpu?.main ?? "?"}% animations=${idle.runningAnimations ?? "?"}`);
      if (perf.externalLoad) parts.push(`externalLoad: ${summarizeExternalLoad(perf.externalLoad)}`);
      const evalFailed = report?.totals && Number.isFinite(Number(report.totals.failed)) ? Number(report.totals.failed) : 0;
      if (evalFailed > 0) parts.push(`eval failures: ${evalFailed}`);
      const annotation = escapeData(parts.join("; ").slice(0, MAX_MESSAGE));
      console.log(`::error title=Performance smoke::${annotation}`);
      summary.push("", "### Performance smoke failed", "");
      summary.push(`- failedChecks: ${failedChecks.length > 0 ? failedChecks.map((check) => `\`${check}\``).join(", ") : "(none reported)"}`);
      if (perf.error) summary.push(`- error: ${String(perf.error).replace(/[\r\n]+/g, " ").slice(0, 600)}`);
      if (perf.timedOut === true) summary.push("- timedOut: true");
      if (perf.externalLoad) summary.push(`- externalLoad: ${summarizeExternalLoad(perf.externalLoad)}`);
    }
  } else {
    const results = report && Array.isArray(report.results) ? report.results : null;
    const evalFailed = results
      ? Number.isFinite(Number(report.totals?.failed))
        ? Number(report.totals.failed)
        : results.filter((result) => !result || result.status !== "passed").length
      : 1;
    if (report && evalFailed === 0 && !existsSync(perfPath)) {
      console.log("::warning title=Performance smoke::No perf-report.json found");
      summary.push("", "### Performance smoke report missing", "", "- No `perf-report.json` was produced although eval cases passed.");
    }
  }

  if (summaryFile && summary.length > 0) {
    try {
      appendFileSync(summaryFile, `${summary.join("\n")}\n`);
    } catch {}
  }
} catch (error) {
  try {
    console.log(`::warning title=Eval annotations::${escapeData(error?.message || String(error))}`);
  } catch {}
}

process.exitCode = 0;
