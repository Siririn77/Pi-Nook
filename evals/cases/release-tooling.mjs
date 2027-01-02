/**
 * release-tooling — #14 release/CI tooling gate:
 *   1. Manifest integrity: every evals/cases/*.mjs is registered exactly once,
 *      required cases exist, suites/timeouts/env shapes are valid, counts are sound.
 *   2. Docs count sync: the pinned current manifest counts in README.md,
 *      docs/testing.md, docs/release-ops.md, evals/README.md and
 *      docs/design-inventory.md match the computed manifest totals.
 *   3. CI workflow contracts: permissions/concurrency, job/step timeouts,
 *      runtime + perf + UI smoke steps, report uploads on always(), failure
 *      annotations, no hidden continue-on-error or broad process kills.
 *   4. Harness/perf script invariants: PID registry cleanup, failure tails,
 *      Electron launch/reload diagnostics, temp env stripping, dynamic ports,
 *      PERF_ATTEMPTS default 1, watchdog, catch report writes, socket cleanup.
 *   5. Behavioral fixtures: sanitizedEnv stripping/preservation and the CI
 *      annotation script escaping, exit code, summary and warning paths.
 *
 * Standalone Node ESM; no Electron/build/network.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { cases, suites } from "../manifest.mjs";
import { ROOT } from "../lib/paths.mjs";
import { sanitizedEnv } from "../lib/temp.mjs";

let checks = 0;
const failures = [];
const ok = (condition, message) => {
  checks += 1;
  if (!condition) failures.push(message);
  return Boolean(condition);
};

const read = (file) => readFileSync(path.join(ROOT, file), "utf8");
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// ---------------------------------------------------------------------------
// 1. Manifest integrity
// ---------------------------------------------------------------------------
const casesDir = path.join(ROOT, "evals", "cases");
const caseFiles = readdirSync(casesDir)
  .filter((name) => name.endsWith(".mjs"))
  .sort();

ok(Array.isArray(cases) && cases.length > 0, "manifest: cases export is a non-empty array");
ok(
  Array.isArray(suites) && suites.length === 3 && ["unit", "runtime", "ui"].every((suite) => suites.includes(suite)),
  "manifest: suites export lists unit, runtime and ui exactly",
);

const badNames = cases.filter((entry) => typeof entry?.name !== "string" || entry.name.trim() === "");
const badFiles = cases.filter(
  (entry) => typeof entry?.file !== "string" || !/^cases\/[^/]+\.mjs$/.test(entry.file),
);
const allowedSuites = new Set(["unit", "runtime", "ui"]);
const badSuites = cases.filter((entry) => !allowedSuites.has(entry?.suite));
const badTimeouts = cases.filter(
  (entry) => !Number.isFinite(entry?.timeoutMs) || entry.timeoutMs < 1000,
);
const badEnv = cases.filter((entry) => {
  if (entry?.env === undefined) return false;
  if (!entry.env || typeof entry.env !== "object" || Array.isArray(entry.env)) return true;
  return Object.values(entry.env).some((value) => typeof value !== "string");
});

ok(badNames.length === 0, `manifest: every case has a non-empty name (bad: ${JSON.stringify(badNames.map((c) => c?.name))})`);
ok(badFiles.length === 0, `manifest: every case file is cases/<name>.mjs (bad: ${JSON.stringify(badFiles.map((c) => c?.file))})`);
ok(badSuites.length === 0, `manifest: every suite is unit/runtime/ui (bad: ${JSON.stringify(badSuites.map((c) => `${c?.name}:${c?.suite}`))})`);
ok(badTimeouts.length === 0, `manifest: every timeoutMs is finite and >= 1000 (bad: ${JSON.stringify(badTimeouts.map((c) => `${c?.name}:${c?.timeoutMs}`))})`);
ok(badEnv.length === 0, `manifest: env values are strings when env is present (bad: ${JSON.stringify(badEnv.map((c) => c?.name))})`);

const nameCounts = new Map();
const fileCounts = new Map();
for (const entry of cases) {
  if (typeof entry?.name === "string") nameCounts.set(entry.name, (nameCounts.get(entry.name) || 0) + 1);
  if (typeof entry?.file === "string") fileCounts.set(entry.file, (fileCounts.get(entry.file) || 0) + 1);
}
const duplicateNames = [...nameCounts.entries()].filter(([, count]) => count > 1).map(([name]) => name);
const duplicateFiles = [...fileCounts.entries()].filter(([, count]) => count > 1).map(([file]) => file);
ok(duplicateNames.length === 0, `manifest: no duplicate case names (duplicates: ${JSON.stringify(duplicateNames)})`);
ok(duplicateFiles.length === 0, `manifest: no duplicate case files (duplicates: ${JSON.stringify(duplicateFiles)})`);

const registeredFiles = new Set(cases.map((entry) => typeof entry?.file === "string" ? entry.file.replace(/^cases\//, "") : ""));
const actualFiles = new Set(caseFiles);
const registeredButMissing = [...registeredFiles].filter((file) => !existsSync(path.join(casesDir, file)));
const onDiskButUnregistered = caseFiles.filter((file) => !registeredFiles.has(file));
ok(registeredButMissing.length === 0, `manifest: every registered case file exists (missing: ${JSON.stringify(registeredButMissing)})`);
ok(onDiskButUnregistered.length === 0, `manifest: every evals/cases/*.mjs is registered (unregistered: ${JSON.stringify(onDiskButUnregistered)})`);
ok(
  registeredFiles.size === actualFiles.size && cases.length === caseFiles.length,
  `manifest: case count matches files on disk (cases=${cases.length}, registeredFiles=${registeredFiles.size}, files=${caseFiles.length})`,
);

const counts = cases.reduce(
  (acc, entry) => {
    acc.total += 1;
    if (entry?.suite === "unit") acc.unit += 1;
    else if (entry?.suite === "runtime") acc.runtime += 1;
    else if (entry?.suite === "ui") acc.ui += 1;
    return acc;
  },
  { total: 0, unit: 0, runtime: 0, ui: 0 },
);
ok(
  counts.total === counts.unit + counts.runtime + counts.ui,
  `manifest: suite counts sum to total (${JSON.stringify(counts)})`,
);

const byName = new Map(cases.map((entry) => [entry.name, entry]));
for (const required of ["design-tokens", "ui-consistency", "release-tooling", "swarm-runtime"]) {
  ok(byName.has(required), `manifest: required case "${required}" is registered`);
}
const releaseTooling = byName.get("release-tooling");
ok(
  releaseTooling?.file === "cases/release-tooling.mjs" &&
    releaseTooling?.suite === "unit" &&
    releaseTooling?.timeoutMs === 60_000,
  `manifest: release-tooling is a 60s unit case (actual: ${JSON.stringify(releaseTooling)})`,
);

// ---------------------------------------------------------------------------
// 2. Docs current-marker count sync (historical count lines are untouched)
// ---------------------------------------------------------------------------
const docMarkers = [
  {
    file: "README.md",
    label: "README eval manifest marker",
    pattern: /the eval manifest holds \*\*(\d+) cases\*\* — \*\*(\d+) unit, (\d+) runtime, (\d+) UI\*\*/g,
  },
  {
    file: "docs/testing.md",
    label: "docs/testing current manifest line",
    pattern: /The manifest currently holds \*\*(\d+) cases\*\*: (\d+) unit, (\d+) runtime \(`swarm-runtime`\) and (\d+) UI\./g,
  },
  {
    file: "docs/release-ops.md",
    label: "docs/release-ops current manifest phrase",
    pattern: /the current manifest holds \*\*(\d+) cases\*\* \((\d+) unit, (\d+) runtime, (\d+) UI/g,
  },
  {
    file: "evals/README.md",
    label: "evals/README current manifest line",
    pattern: /The manifest currently holds (\d+) cases — (\d+) unit, (\d+) runtime, (\d+) UI/g,
  },
  {
    file: "docs/design-inventory.md",
    label: "docs/design-inventory manifest marker",
    pattern: /manifest now \*\*(\d+) cases — (\d+) unit, (\d+) runtime, (\d+) UI\*\*/g,
  },
];
const expectedCounts = [counts.total, counts.unit, counts.runtime, counts.ui];
let docsSynced = 0;
for (const spec of docMarkers) {
  const text = read(spec.file);
  const matches = [...text.matchAll(spec.pattern)];
  ok(matches.length === 1, `docs count sync: ${spec.label} expected exactly 1 match, found ${matches.length}`);
  if (matches.length !== 1) continue;
  const actualCounts = matches[0].slice(1, 5).map((value) => Number(value));
  const synced = actualCounts.every((value, index) => value === expectedCounts[index]);
  ok(
    synced,
    `docs count sync: ${spec.label} expected [${expectedCounts.join(", ")}] (cases, unit, runtime, ui), found [${actualCounts.join(", ")}]`,
  );
  docsSynced += 1;
}

// ---------------------------------------------------------------------------
// 3. CI workflow contracts (.github/workflows/evals.yml)
// ---------------------------------------------------------------------------
const workflow = read(".github/workflows/evals.yml");
const stripYamlComments = (text) =>
  text
    .split("\n")
    .map((line) => line.replace(/(^|\s)#.*$/, "$1"))
    .join("\n");
const workflowCode = stripYamlComments(workflow);

function topLevelBlock(text, key) {
  const lines = text.split("\n");
  const start = lines.findIndex((line) => new RegExp(`^${escapeRegExp(key)}:(?:\\s|$)`).test(line));
  if (start < 0) return null;
  const inline = lines[start].slice(lines[start].indexOf(":") + 1).trim();
  if (inline) return lines[start];
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === "" || line.trimStart().startsWith("#")) continue;
    if (/^[^\s#]/.test(line)) {
      end = i;
      break;
    }
  }
  return lines.slice(start, end).join("\n");
}

function childBlock(block, key, indent) {
  if (!block) return null;
  const prefix = " ".repeat(indent);
  const lines = block.split("\n");
  const start = lines.findIndex((line) => line.startsWith(`${prefix}${key}:`));
  if (start < 0) return null;
  const inline = lines[start].slice(prefix.length + key.length + 1).trim();
  if (inline) return lines[start];
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === "" || line.trimStart().startsWith("#")) continue;
    const currentIndent = line.match(/^ */)[0].length;
    if (currentIndent <= indent) {
      end = i;
      break;
    }
  }
  return lines.slice(start, end).join("\n");
}

function stepBlocks(job) {
  const lines = (job || "").split("\n");
  const blocks = [];
  let current = null;
  for (const line of lines) {
    if (/^ {6}- /.test(line)) {
      if (current) blocks.push(current.join("\n"));
      current = [line];
    } else if (current) {
      current.push(line);
    }
  }
  if (current) blocks.push(current.join("\n"));
  return blocks;
}

const stepNamePattern = (name) => new RegExp(`(?:^|\\n)\\s*(?:-\\s*)?name:\\s*${escapeRegExp(name)}\\s*(?=\\n|$)`);
const stepByName = (blocks, name) => blocks.find((block) => stepNamePattern(name).test(block));
const stepIndex = (blocks, name) => blocks.findIndex((block) => stepNamePattern(name).test(block));
const allStepsHaveTimeout = (blocks) =>
  blocks.length > 0 && blocks.every((block) => /^\s+timeout-minutes:\s*[1-9]\d*\s*$/m.test(block));

const permissions = topLevelBlock(workflowCode, "permissions");
ok(Boolean(permissions), "workflow: top-level permissions block exists");
ok(Boolean(permissions) && /^\s+contents:\s*read\s*$/m.test(permissions), "workflow: permissions.contents is read");
ok(Boolean(permissions) && !/\bwrite\b/.test(permissions), "workflow: permissions do not grant write access");

const concurrency = topLevelBlock(workflowCode, "concurrency");
ok(Boolean(concurrency), "workflow: top-level concurrency block exists");
ok(
  Boolean(concurrency) && /group:\s*evals-\$\{\{\s*github\.ref\s*\}\}/.test(concurrency),
  "workflow: concurrency group is evals-${{ github.ref }}",
);
ok(Boolean(concurrency) && /cancel-in-progress:\s*true\b/.test(concurrency), "workflow: concurrency cancel-in-progress is true");

const jobs = topLevelBlock(workflowCode, "jobs");
ok(Boolean(jobs), "workflow: top-level jobs block exists");
ok(Boolean(jobs) && /^ {2}evals:\s*$/m.test(jobs), "workflow: jobs.evals exists");
ok(Boolean(jobs) && /^ {2}ui-smoke:\s*$/m.test(jobs), "workflow: jobs.ui-smoke exists");

const evalsJob = childBlock(jobs, "evals", 2);
const uiSmokeJob = childBlock(jobs, "ui-smoke", 2);
const evalsSteps = stepBlocks(evalsJob);
const uiSmokeSteps = stepBlocks(uiSmokeJob);

ok(Boolean(evalsJob) && /^ {4}runs-on:\s*ubuntu-latest\s*$/m.test(evalsJob), "workflow: evals job runs on ubuntu-latest");
ok(Boolean(evalsJob) && /^ {4}timeout-minutes:\s*20\s*$/m.test(evalsJob), "workflow: evals job timeout-minutes is 20");
ok(allStepsHaveTimeout(evalsSteps), "workflow: every evals step has timeout-minutes");
ok(evalsSteps.length >= 10, `workflow: evals job has all pipeline steps (found ${evalsSteps.length})`);

const typecheckStep = stepByName(evalsSteps, "Typecheck");
const buildStep = stepByName(evalsSteps, "Build");
const unitStep = stepByName(evalsSteps, "Unit evals");
const electronStep = stepByName(evalsSteps, "Ensure Electron binary");
const rpcStep = stepByName(evalsSteps, "Embedded RPC smoke");
const runtimeStep = stepByName(evalsSteps, "Runtime evals");
const perfStep = stepByName(evalsSteps, "Performance smoke");
const uploadStep = stepByName(evalsSteps, "Upload eval reports");
const annotateStep = stepByName(evalsSteps, "Annotate CI failures");

ok(Boolean(typecheckStep) && typecheckStep.includes("npm run typecheck"), "workflow: Typecheck step runs npm run typecheck");
ok(Boolean(buildStep) && buildStep.includes("npm run build"), "workflow: Build step runs npm run build");
ok(Boolean(unitStep) && unitStep.includes("xvfb-run -a npm run eval:unit"), "workflow: Unit evals step runs xvfb-run -a npm run eval:unit");
ok(
  Boolean(electronStep) &&
    electronStep.includes("node_modules/electron/install.js") &&
    electronStep.includes("test -x node_modules/electron/dist/electron"),
  "workflow: Ensure Electron binary step checks/installs the local binary",
);
ok(Boolean(rpcStep) && rpcStep.includes("PI_NOOK_SMOKE_CLEAN=1 npm run smoke:rpc"), "workflow: Embedded RPC smoke step runs clean rpc smoke");
ok(
  Boolean(runtimeStep) && runtimeStep.includes("node evals/run.mjs --case swarm-runtime"),
  "workflow: Runtime evals step runs swarm-runtime",
);
ok(
  Boolean(perfStep) && perfStep.includes("xvfb-run -a npm run perf:smoke"),
  "workflow: Performance smoke step runs xvfb-run -a npm run perf:smoke",
);
ok(Boolean(perfStep) && /PERF_SMOKE_REPORT:\s*perf-report\.json\b/.test(perfStep), "workflow: Performance smoke sets PERF_SMOKE_REPORT");
ok(Boolean(perfStep) && /PERF_ATTEMPTS:\s*"1"/.test(perfStep), 'workflow: Performance smoke sets PERF_ATTEMPTS: "1"');
ok(Boolean(perfStep) && /PERF_PROFILE:\s*ci-xvfb\b/.test(perfStep), "workflow: Performance smoke sets documented PERF_PROFILE: ci-xvfb");
ok(
  Boolean(uploadStep) &&
    /if:\s*always\(\)/.test(uploadStep) &&
    uploadStep.includes("actions/upload-artifact@v4") &&
    /name:\s*eval-reports\s*(?:\n|$)/.test(uploadStep) &&
    uploadStep.includes("evals/reports") &&
    uploadStep.includes("perf-report.json") &&
    /if-no-files-found:\s*ignore\b/.test(uploadStep) &&
    /retention-days:\s*14\b/.test(uploadStep),
  "workflow: Upload eval reports runs always() and uploads evals/reports + perf-report.json",
);
ok(
  Boolean(annotateStep) &&
    evalsSteps.at(-1) === annotateStep &&
    /if:\s*failure\(\)/.test(annotateStep) &&
    annotateStep.includes("node scripts/ci-eval-annotations.mjs") &&
    /timeout-minutes:\s*1\s*$/m.test(annotateStep),
  "workflow: Annotate CI failures is the final failure() step with a 1m timeout",
);
const order = ["Embedded RPC smoke", "Runtime evals", "Performance smoke", "Upload eval reports", "Annotate CI failures"].map(
  (name) => stepIndex(evalsSteps, name),
);
ok(
  order.every((index, position) => index >= 0 && (position === 0 || index > order[position - 1])),
  `workflow: evals step order is RPC smoke -> runtime -> perf -> upload -> annotate (${order.join(", ")})`,
);

ok(Boolean(uiSmokeJob) && /^ {4}runs-on:\s*ubuntu-latest\s*$/m.test(uiSmokeJob), "workflow: ui-smoke job runs on ubuntu-latest");
ok(Boolean(uiSmokeJob) && /^ {4}timeout-minutes:\s*22\s*$/m.test(uiSmokeJob), "workflow: ui-smoke job timeout-minutes is 22");
ok(allStepsHaveTimeout(uiSmokeSteps), "workflow: every ui-smoke step has timeout-minutes");
ok(uiSmokeSteps.length >= 8, `workflow: ui-smoke job has all pipeline steps (found ${uiSmokeSteps.length})`);

const uiCheckout = stepByName(uiSmokeSteps, "Checkout");
const uiSetup = stepByName(uiSmokeSteps, "Setup Node");
const uiInstall = stepByName(uiSmokeSteps, "Install dependencies");
const uiBuild = stepByName(uiSmokeSteps, "Build");
const uiElectron = stepByName(uiSmokeSteps, "Ensure Electron binary");
const uiRun = stepByName(uiSmokeSteps, "UI smoke evals");
const uiUpload = stepByName(uiSmokeSteps, "Upload UI smoke reports");
const uiAnnotate = stepByName(uiSmokeSteps, "Annotate UI smoke failures");
const uiSelectedCases = ["browser", "onboarding-help-ui", "visual-capture-ui", "settings-ui"];
const uiCommand =
  `xvfb-run -a env PI_NOOK_EVAL_HEADLESS=1 node evals/run.mjs --case ${uiSelectedCases.join(",")}`;

ok(Boolean(uiCheckout) && uiCheckout.includes("actions/checkout@v4"), "workflow: ui-smoke checks out the repository");
ok(
  Boolean(uiSetup) && uiSetup.includes("actions/setup-node@v4") && /cache:\s*npm\b/.test(uiSetup),
  "workflow: ui-smoke setup-node uses npm cache",
);
ok(Boolean(uiInstall) && uiInstall.includes("npm ci"), "workflow: ui-smoke installs dependencies with npm ci");
ok(Boolean(uiBuild) && uiBuild.includes("npm run build"), "workflow: ui-smoke builds renderer/electron");
ok(
  Boolean(uiElectron) &&
    uiElectron.includes("node_modules/electron/install.js") &&
    uiElectron.includes("test -x node_modules/electron/dist/electron"),
  "workflow: ui-smoke ensures the Electron binary",
);
ok(Boolean(uiRun) && uiRun.includes(uiCommand), `workflow: UI smoke evals runs ${uiSelectedCases.join(",")} headlessly`);
ok(
  Boolean(uiRun) &&
    uiSelectedCases.every((name) => new RegExp(`--case[^\\n]*\\b${escapeRegExp(name)}\\b`).test(uiRun)),
  "workflow: UI smoke command covers all four targeted UI cases",
);
const uiRunTimeoutMinutes = (() => {
  const match = uiRun ? /timeout-minutes:\s*(\d+)\s*$/m.exec(uiRun) : null;
  return match ? Number(match[1]) : 0;
})();
const uiSmokeJobTimeoutMinutes = (() => {
  const match = uiSmokeJob ? /^ {4}timeout-minutes:\s*(\d+)\s*$/m.exec(uiSmokeJob) : null;
  return match ? Number(match[1]) : 0;
})();
const uiCaseTimeoutMinutes =
  uiSelectedCases.reduce((sum, name) => sum + (Number(byName.get(name)?.timeoutMs) || 0), 0) / 60_000;
ok(
  Boolean(uiRun) && uiRunTimeoutMinutes >= Math.ceil(uiCaseTimeoutMinutes),
  `workflow: UI smoke evals step timeout (${uiRunTimeoutMinutes}m) covers summed case timeouts (${uiCaseTimeoutMinutes}m)`,
);
ok(
  uiSmokeJobTimeoutMinutes > uiRunTimeoutMinutes && uiRunTimeoutMinutes > 0,
  `workflow: UI smoke job timeout (${uiSmokeJobTimeoutMinutes}m) exceeds step timeout (${uiRunTimeoutMinutes}m)`,
);
ok(
  Boolean(uiUpload) &&
    /if:\s*always\(\)/.test(uiUpload) &&
    uiUpload.includes("actions/upload-artifact@v4") &&
    /name:\s*eval-reports-ui-smoke\s*(?:\n|$)/.test(uiUpload) &&
    uiUpload.includes("evals/reports") &&
    /if-no-files-found:\s*ignore\b/.test(uiUpload) &&
    /retention-days:\s*14\b/.test(uiUpload),
  "workflow: Upload UI smoke reports runs always() with artifact eval-reports-ui-smoke",
);
ok(
  Boolean(uiAnnotate) &&
    uiSmokeSteps.at(-1) === uiAnnotate &&
    /if:\s*failure\(\)/.test(uiAnnotate) &&
    uiAnnotate.includes("node scripts/ci-eval-annotations.mjs") &&
    /timeout-minutes:\s*1\s*$/m.test(uiAnnotate),
  "workflow: Annotate UI smoke failures is the final failure() step",
);

ok(!/continue-on-error\s*:\s*true\b/.test(workflowCode), "workflow: no continue-on-error: true hides failures");
ok(!/\bpkill\b|\bkillall\b/.test(workflowCode), "workflow: no broad pkill/killall");
ok(!/git\s+push\b/.test(workflowCode), "workflow: no git push");
const builderConfig = read("electron-builder.yml");
const afterPackPath = path.join(ROOT, "scripts", "after-pack.cjs");
const afterPackSource = existsSync(afterPackPath) ? read("scripts/after-pack.cjs") : "";
ok(
  /^afterPack:\s*scripts\/after-pack\.cjs\s*$/m.test(builderConfig),
  "electron-builder: registers afterPack package.json resource copy hook",
);
ok(
  !/^\s*-\s*from:\s*\.\s*$/m.test(builderConfig) && !/^\s*-\s*from:\s*package\.json\s*$/m.test(builderConfig),
  "electron-builder: does not expose root package.json as extraResources (would exclude it from app.asar)",
);
ok(
  existsSync(afterPackPath) &&
    afterPackSource.includes("package.json") &&
    afterPackSource.includes("resources") &&
    afterPackSource.includes("writeFileSync"),
  "scripts/after-pack.cjs: copies package.json into packaged resources",
);
ok(!/secrets\./.test(workflowCode), "workflow: no repository secrets referenced by evals CI");
ok(!/\becho\b[^\n]*(?:\$\{\{|secret|token|password|api[_-]?key)/i.test(workflowCode), "workflow: no secret echo");

const annotationPath = path.join(ROOT, "scripts", "ci-eval-annotations.mjs");
ok(existsSync(annotationPath), "scripts/ci-eval-annotations.mjs exists");
const annotationSource = existsSync(annotationPath) ? read("scripts/ci-eval-annotations.mjs") : "";
ok(annotationSource.includes("::error"), "ci-eval-annotations: emits ::error workflow commands");
ok(annotationSource.includes("GITHUB_STEP_SUMMARY"), "ci-eval-annotations: appends to GITHUB_STEP_SUMMARY");
ok(
  annotationSource.includes("%25") && annotationSource.includes("%0D") && annotationSource.includes("%0A"),
  "ci-eval-annotations: escapes %, CR and LF for workflow commands",
);
ok(
  /from\s+["']node:(?:fs|path)["']/.test(annotationSource) &&
    !/from\s+["'](?!node:)/.test(annotationSource) &&
    !/\brequire\s*\(/.test(annotationSource),
  "ci-eval-annotations: standalone, imports only node:fs/node:path",
);
ok(
  /process\.exitCode\s*=\s*0\b/.test(annotationSource) &&
    !/process\.exit\(\s*0\s*\)/.test(annotationSource) &&
    !/process\.exit\(\s*1\s*\)/.test(annotationSource),
  "ci-eval-annotations: sets process.exitCode = 0 without forcing process.exit(0)",
);
ok(
  annotationSource.includes("perf.ok !== true") &&
    /failedChecks\.length\s*>\s*0/.test(annotationSource) &&
    annotationSource.includes("perf.error") &&
    /perf\.timedOut\s*===\s*true/.test(annotationSource),
  "ci-eval-annotations: perf annotation triggers on ok!==true, failedChecks, error or timedOut",
);
ok(
  annotationSource.includes("/^\\d{4}-\\d{2}-\\d{2}T.*\\.json$/") &&
    annotationSource.includes("Array.isArray(report.results)"),
  "ci-eval-annotations: newestReport only considers valid timestamped eval reports",
);
ok(
  /escapeData\(\s*rawMessage\.slice\(0,\s*MAX_MESSAGE\)\s*\)/.test(annotationSource) &&
    /escapeData\(\s*parts\.join\("; "\)\.slice\(0,\s*MAX_MESSAGE\)\s*\)/.test(annotationSource) &&
    !/escapeData\(rawMessage\)\.slice\(0,\s*MAX_MESSAGE\)/.test(annotationSource),
  "ci-eval-annotations: slices raw messages before escapeData escaping",
);
ok(
  annotationSource.includes("::warning title=Performance smoke::No perf-report.json found") &&
    /evalFailed === 0/.test(annotationSource),
  "ci-eval-annotations: warns about missing perf-report.json only when eval cases passed",
);
ok(
  annotationSource.includes("perf-report.json") &&
    annotationSource.includes("failedChecks") &&
    annotationSource.includes("externalLoad") &&
    annotationSource.includes("Eval annotations"),
  "ci-eval-annotations: handles perf-report.json failedChecks/externalLoad and missing-report warning",
);

// ---------------------------------------------------------------------------
// 4. Harness / perf script invariants (static source checks)
// ---------------------------------------------------------------------------
const runSource = read("evals/run.mjs");
ok(runSource.includes("PI_NOOK_EVAL_PID_DIR"), "evals/run.mjs: passes PI_NOOK_EVAL_PID_DIR to cases");
ok(
  /function cleanupPidRegistry\b/.test(runSource) &&
    /cleanupPidRegistry\(pidDir\)/.test(runSource) &&
    /readPidRegistry\b/.test(runSource),
  "evals/run.mjs: cleans up the per-case PID registry",
);
ok(
  /process\.kill\(-child\.pid/.test(runSource) &&
    /killCaseGroup\("SIGKILL"\)/.test(runSource) &&
    /\btimedOut\b/.test(runSource),
  "evals/run.mjs: timeout kills the detached case process group",
);
ok(
  /function failureTails\b/.test(runSource) &&
    /\bfailureTail\b/.test(runSource) &&
    /stdoutTail/.test(runSource) &&
    /stderrTail/.test(runSource),
  "evals/run.mjs: combines stdout/stderr failure tails for reports",
);

const electronSource = read("evals/lib/electron.mjs");
ok(/export\s+function\s+findFreePort\b/.test(electronSource), "evals/lib/electron.mjs: exports findFreePort");
ok(/export\s+async\s+function\s+reloadAndWaitReady\b/.test(electronSource), "evals/lib/electron.mjs: exports reloadAndWaitReady");
ok(
  electronSource.includes("PI_NOOK_EVAL_PID_DIR") &&
    /electron-\$\{child\.pid\}\.json/.test(electronSource) &&
    /removePidRegistry\b/.test(electronSource),
  "evals/lib/electron.mjs: registers/removes Electron PIDs in PI_NOOK_EVAL_PID_DIR",
);
ok(
  /describeWaitReadyState\b/.test(electronSource) &&
    /waitReady (?:failed|timeout)/.test(electronSource) &&
    electronSource.includes("titlebar data attributes"),
  "evals/lib/electron.mjs: waitReady failures include page/status diagnostics",
);
ok(
  /performance\.timeOrigin/.test(electronSource) &&
    /preTimeOrigin/.test(electronSource) &&
    /did not complete reload/.test(electronSource),
  "evals/lib/electron.mjs: reloadAndWaitReady waits for a fresh performance.timeOrigin and complete readyState",
);
ok(
  /CDP WebSocket open timeout/.test(electronSource) && /clearTimeout\(timer\)/.test(electronSource),
  "evals/lib/electron.mjs: connectCdp bounds WebSocket open and clears its timer",
);
ok(
  /lstatSync\(file\)\.isFile\(\)/.test(runSource) &&
    /candidate !== filenamePid/.test(runSource) &&
    /candidate <= 1 \|\| candidate === process\.pid/.test(runSource),
  "evals/run.mjs: PID registry only trusts regular electron-<pid>.json files with matching JSON pid and never targets pid<=1/self",
);

const tempSource = read("evals/lib/temp.mjs");
ok(
  /function sanitizedEnv\b/.test(tempSource) &&
    /["']PI_NOOK_CONFIG_DIR["']/.test(tempSource) &&
    /delete env\[key\]/.test(tempSource),
  "evals/lib/temp.mjs: sanitizedEnv strips PI_NOOK_CONFIG_DIR",
);
const savedEnv = {};
const poisonEnv = {
  PI_NOOK_CONFIG_DIR: "/tmp/pi-nook-should-strip-config",
  PI_CODING_AGENT_DIR: "/tmp/pi-nook-should-strip-agent",
  ELECTRON_RUN_AS_NODE: "1",
  NODE_OPTIONS: "--stack-size=9999",
  PI_NOOK_EVAL_CDP_PORT: "65530",
  CDP_PORT: "65530",
};
for (const [key, value] of Object.entries(poisonEnv)) {
  savedEnv[key] = process.env[key];
  process.env[key] = value;
}
let sanitized = null;
try {
  sanitized = sanitizedEnv({ XDG_CONFIG_HOME: "/tmp/pi-nook-xdg-override", PI_NOOK_TEST_EXTRA: "keep-extra" });
} finally {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}
ok(
  Boolean(sanitized) && Object.keys(poisonEnv).every((key) => sanitized[key] === undefined),
  "evals/lib/temp.mjs: sanitizedEnv strips PI_NOOK_CONFIG_DIR, PI_CODING_AGENT_DIR, ELECTRON_RUN_AS_NODE, NODE_OPTIONS and CDP port vars",
);
ok(
  sanitized?.XDG_CONFIG_HOME === "/tmp/pi-nook-xdg-override" && sanitized?.PI_NOOK_TEST_EXTRA === "keep-extra",
  "evals/lib/temp.mjs: sanitizedEnv preserves caller extra env (XDG_CONFIG_HOME + custom keys)",
);

const perfSource = read("scripts/perf-smoke.mjs");
ok(
  /function findFreePort\b/.test(perfSource) && /await findFreePort\(\)/.test(perfSource),
  "scripts/perf-smoke.mjs: uses a dynamic free CDP port",
);
ok(
  /process\.env\.PERF_ATTEMPTS\s*\|\|\s*1/.test(perfSource) &&
    !/process\.env\.PERF_ATTEMPTS\s*\|\|\s*2/.test(perfSource),
  "scripts/perf-smoke.mjs: defaults PERF_ATTEMPTS to 1 (no hidden || 2 retry)",
);
ok(
  /PERF_TIMEOUT_MS/.test(perfSource) &&
    /watchdogTimer\b/.test(perfSource) &&
    /watchdogTriggered\b/.test(perfSource),
  "scripts/perf-smoke.mjs: has a PERF_TIMEOUT_MS watchdog",
);
const finalCatch = perfSource.lastIndexOf("} catch (error) {");
ok(
  finalCatch >= 0 && /writeReportFile\s*\(/.test(perfSource.slice(finalCatch, finalCatch + 1500)),
  "scripts/perf-smoke.mjs: writes a JSON report in the main catch block",
);
ok(/closeAllConnections\?\.\(\)/.test(perfSource), "scripts/perf-smoke.mjs: mock server closes keep-alive connections");
ok(
  /durationMetricKeys|TaskDuration/.test(perfSource) &&
    /delta \* 1000/.test(perfSource) &&
    /perf metric missing or non-numeric/.test(perfSource),
  "scripts/perf-smoke.mjs: diffMetrics converts duration metrics to milliseconds and rejects missing/NaN metrics",
);
ok(
  /child\.once\("error"/.test(perfSource) && /getExitInfo/.test(perfSource) && /CDP WebSocket open timeout/.test(perfSource),
  "scripts/perf-smoke.mjs: Electron spawn errors fail fast and CDP WebSocket open is bounded",
);
ok(!/continue-on-error/i.test(perfSource), "scripts/perf-smoke.mjs: no continue-on-error/eval skip");
ok(!/process\.env\.PERF_ATTEMPTS\s*\|\|\s*2/.test(perfSource), "scripts/perf-smoke.mjs: no legacy PERF_ATTEMPTS fallback of 2");
ok(
  /process\.env\.PERF_PROFILE\s*\|\|\s*"default"/.test(perfSource) && perfSource.includes("ci-xvfb") && perfSource.includes("profile: perfProfile"),
  "scripts/perf-smoke.mjs: supports explicit ci-xvfb profile and records profile in report",
);

const mockProviderSource = read("evals/lib/mock-provider.mjs");
ok(/closeAllConnections\?\.\(\)/.test(mockProviderSource), "evals/lib/mock-provider.mjs: close() calls server.closeAllConnections()");
const fixtureServerSource = read("evals/lib/fixture-server.mjs");
ok(
  /closeAllConnections\?\.\(\)/.test(fixtureServerSource) && /closeAllConnections:\s*\(\)\s*=>/.test(fixtureServerSource),
  "evals/lib/fixture-server.mjs: close() calls server.closeAllConnections() and exposes closeAllConnections",
);

const browserSource = read("electron/browser.ts");
const mainSource = read("electron/main.ts");
ok(
  !mainSource.includes("globalShortcut") &&
    !mainSource.includes("registerQuickCaptureShortcut") &&
    !mainSource.includes("quickCaptureShortcutStatus") &&
    !mainSource.includes("CommandOrControl+Shift+Space"),
  "electron/main.ts: registers no OS-global shortcut and exposes no quickCapture shortcut status (in-app Quick Capture only)",
);
ok(
  /function withTimeout\b/.test(browserSource) &&
    /SCREENSHOT_NATIVE_TIMEOUT_MS/.test(browserSource) &&
    /pngDimensions\(png\)/.test(browserSource) &&
    /clearTimeout\(timer\)/.test(browserSource),
  "electron/browser.ts: screenshot native/viewport waits are bounded, PNG IHDR dimensions align native/CDP results and CDP timers are cleared",
);
const browserCaseSource = read("evals/cases/browser.mjs");
ok(
  browserCaseSource.includes("89504e470d0a1a0a") &&
    browserCaseSource.includes("screenshot dimensions match PNG IHDR") &&
    browserCaseSource.includes(".browser-history-menu"),
  "evals/cases/browser.mjs: screenshot assertions check full PNG signature and IHDR dimensions",
);
const richMediaSource = read("evals/cases/rich-media.mjs");
ok(
  /await findFreePort\(\)/.test(richMediaSource) && !/EVAL_CDP_PORT\s*\+/.test(richMediaSource),
  "evals/cases/rich-media.mjs: uses a dynamically allocated CDP port",
);

const packageJson = JSON.parse(read("package.json"));
for (const script of ["eval:unit", "eval:ui", "eval:runtime", "perf:smoke", "smoke:rpc", "release:gate"]) {
  ok(
    Boolean(packageJson?.scripts && typeof packageJson.scripts[script] === "string" && packageJson.scripts[script].trim()),
    `package.json: scripts.${script} exists`,
  );
}

// ---------------------------------------------------------------------------
// 5. Behavioral fixtures: CI annotation script (fast, no Electron/build/network)
// ---------------------------------------------------------------------------
const fixtureRoot = mkdtempSync(path.join(os.tmpdir(), "pi-nook-release-tooling-"));
try {
  if (existsSync(annotationPath)) {
    const failedDir = path.join(fixtureRoot, "failed");
    const failedReportsDir = path.join(failedDir, "evals", "reports");
    mkdirSync(failedReportsDir, { recursive: true });
    const summaryPath = path.join(failedDir, "summary.md");
    const rawTail = "first line 100% done | pipe\nsecond line: colon detail";
    writeFileSync(
      path.join(failedReportsDir, "latest.json"),
      JSON.stringify({
        runId: "2027-01-02T00-00-00-000Z",
        suite: "unit",
        totals: { total: 1, passed: 0, failed: 1 },
        results: [
          {
            name: "fixture-case",
            suite: "unit",
            status: "failed",
            durationMs: 12,
            exitCode: 1,
            stdoutTail: rawTail,
            stderrTail: "",
            timedOut: false,
          },
        ],
      }),
    );
    writeFileSync(
      path.join(failedDir, "perf-report.json"),
      JSON.stringify({
        ok: false,
        failedChecks: ["streamTaskDuration", "consoleClean"],
        error: "boom: 50% failure\nsecond line",
        timedOut: true,
        externalLoad: {
          loadavg: [1.2, 0.9, 0.5],
          cores: 8,
          freeMemPct: 42.5,
          topCpuProcesses: [{ cmd: "chrome --type=renderer", cpuPct: 12.3 }],
        },
      }),
    );
    const failedRun = spawnSync(process.execPath, [annotationPath], {
      cwd: failedDir,
      env: { ...process.env, GITHUB_STEP_SUMMARY: summaryPath },
      encoding: "utf8",
    });
    const failedStdout = String(failedRun.stdout || "");
    const stdoutLines = failedStdout.split("\n");
    const evalLine = stdoutLines.find((line) => line.startsWith("::error title=Eval "));
    const perfLine = stdoutLines.find((line) => line.startsWith("::error title=Performance smoke::"));
    ok(failedRun.status === 0, `ci-eval-annotations fixture: failed-report run exits 0 (status=${failedRun.status})`);
    ok(
      evalLine ===
        "::error title=Eval fixture-case (failed)::first line 100%25 done | pipe%0Asecond line: colon detail",
      `ci-eval-annotations fixture: Eval annotation escapes % and newlines without raw line breaks (got: ${String(evalLine).slice(0, 200)})`,
    );
    ok(
      Boolean(perfLine) &&
        perfLine.includes("streamTaskDuration") &&
        perfLine.includes("consoleClean") &&
        perfLine.includes("boom: 50%25 failure%0Asecond line") &&
        perfLine.includes("timedOut: true") &&
        perfLine.includes("externalLoad: loadavg=[1.2, 0.9, 0.5]"),
      "ci-eval-annotations fixture: Performance smoke annotation includes failedChecks, error, timedOut and externalLoad with escaping",
    );
    ok(
      !stdoutLines.includes("second line: colon detail") &&
        !stdoutLines.some((line) => line.endsWith("second line")),
      "ci-eval-annotations fixture: raw fixture newlines are not emitted as separate output lines",
    );
    const summaryText = existsSync(summaryPath) ? readFileSync(summaryPath, "utf8") : "";
    ok(
      summaryText.includes("## CI failure annotations") &&
        summaryText.includes("fixture-case") &&
        summaryText.includes("100% done \\| pipe") &&
        summaryText.includes("### Performance smoke failed") &&
        summaryText.includes("streamTaskDuration") &&
        summaryText.includes("timedOut: true"),
      "ci-eval-annotations fixture: appends escaped summary to GITHUB_STEP_SUMMARY",
    );

    const missingDir = path.join(fixtureRoot, "missing");
    const missingReportsDir = path.join(missingDir, "evals", "reports");
    mkdirSync(missingReportsDir, { recursive: true });
    const missingSummary = path.join(missingDir, "summary.md");
    const missingRun = spawnSync(process.execPath, [annotationPath], {
      cwd: missingDir,
      env: { ...process.env, GITHUB_STEP_SUMMARY: missingSummary },
      encoding: "utf8",
    });
    ok(missingRun.status === 0, `ci-eval-annotations fixture: missing-report run exits 0 (status=${missingRun.status})`);
    ok(
      String(missingRun.stdout || "").includes("::warning title=Eval annotations::No eval report found"),
      "ci-eval-annotations fixture: missing report emits warning instead of failing",
    );

    const perfMissingDir = path.join(fixtureRoot, "perf-missing");
    const perfMissingReports = path.join(perfMissingDir, "evals", "reports");
    mkdirSync(perfMissingReports, { recursive: true });
    writeFileSync(
      path.join(perfMissingReports, "2027-01-02T00-00-00-000Z.json"),
      JSON.stringify({
        runId: "timestamped-run",
        suite: "unit",
        totals: { total: 1, passed: 1, failed: 0 },
        results: [{ name: "timestamped-case", suite: "unit", status: "passed", durationMs: 5, exitCode: 0, timedOut: false }],
      }),
    );
    // Newer non-timestamped JSON reports must be ignored by newestReport().
    writeFileSync(
      path.join(perfMissingReports, "debug-noise.json"),
      JSON.stringify({ runId: "noise-run", results: [{ name: "noise", suite: "unit", status: "failed" }] }),
    );
    const perfMissingSummary = path.join(perfMissingDir, "summary.md");
    const perfMissingRun = spawnSync(process.execPath, [annotationPath], {
      cwd: perfMissingDir,
      env: { ...process.env, GITHUB_STEP_SUMMARY: perfMissingSummary },
      encoding: "utf8",
    });
    const perfMissingOut = String(perfMissingRun.stdout || "");
    const perfMissingSummaryText = existsSync(perfMissingSummary) ? readFileSync(perfMissingSummary, "utf8") : "";
    ok(perfMissingRun.status === 0, `ci-eval-annotations fixture: missing perf-report run exits 0 (status=${perfMissingRun.status})`);
    ok(
      perfMissingOut.includes("::warning title=Performance smoke::No perf-report.json found") &&
        perfMissingSummaryText.includes("timestamped-run") &&
        !perfMissingSummaryText.includes("noise-run") &&
        !perfMissingOut.includes("No eval report found"),
      "ci-eval-annotations fixture: warns on missing perf-report when eval passed and ignores non-timestamped reports",
    );
  }
} finally {
  rmSync(fixtureRoot, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// Summary / exit
// ---------------------------------------------------------------------------
const summary = {
  checks,
  manifest: counts,
  docsSynced,
  workflowJobs: ["evals", "ui-smoke"],
  workflowStepTimeouts: [...evalsSteps, ...uiSmokeSteps].length,
};
if (failures.length > 0) {
  console.error(`RELEASE_TOOLING_FAIL ${JSON.stringify({ checks, failures: failures.length })}`);
  for (const failure of failures) console.error(`FAIL ${failure}`);
  process.exitCode = 1;
} else {
  console.log(`RELEASE_TOOLING_OK ${JSON.stringify(summary)}`);
}
