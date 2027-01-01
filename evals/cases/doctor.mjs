/**
 * doctor — health checks, redaction and safe actions for Pi Nook diagnostics.
 */
import { build } from "../../node_modules/esbuild/lib/main.js";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

await build({
  entryPoints: ["electron/doctor.ts"],
  bundle: true,
  format: "esm",
  outfile: "/tmp/doctor-mod.mjs",
  platform: "node",
});
const mod = await import(pathToFileURL("/tmp/doctor-mod.mjs").href);
const assert = (cond, msg) => { if (!cond) throw new Error("ASSERT: " + msg); };
const tmp = mkdtempSync(path.join(os.tmpdir(), "nook-doctor-"));
const agentDir = path.join(tmp, "agent");
const workspace = path.join(tmp, "workspace");
mkdirSync(agentDir, { recursive: true });
mkdirSync(workspace, { recursive: true });
writeFileSync(path.join(agentDir, "settings.json"), JSON.stringify({ defaultProvider: "openai", defaultModel: "gpt-5.2" }));
writeFileSync(path.join(agentDir, "models.json"), JSON.stringify({ providers: { openai: { models: [{ id: "gpt-5.2" }, { id: "gpt-5.3" }] } } }));
writeFileSync(path.join(agentDir, "auth.json"), JSON.stringify({ openai: { type: "api_key", key: "sk-doctor-secret-123456789" } }));
chmodSync(path.join(agentDir, "auth.json"), 0o600);

const SECRET = "sk-doctor-secret-123456789";
const report = await mod.runDoctor({
  agentDir,
  sessionRoot: path.join(agentDir, "sessions"),
  cwd: workspace,
  version: "9.9.9",
  appInfo: { piRuntime: "embedded", piVersion: "1.12.0", piEntry: "/vendor/pi/dist/bundle/rpc-entry.js" },
  rpc: { running: true, busy: false, compacting: false },
  env: { SHELL: "/bin/bash", PATH: process.env.PATH || "" },
  live: false,
});
assert(report.ok === true, "no errors for healthy config");
assert(report.version === "9.9.9", "version propagated");
assert(report.checks.some((c) => c.id === "runtime" && c.status === "ok"), "runtime check ok");
assert(report.checks.some((c) => c.id === "providers" && c.status === "ok" && c.detail.includes("openai")), "provider check ok");
assert(report.checks.some((c) => c.id === "auth-permissions" && c.status === "ok" && c.detail.includes("600")), "auth permissions ok");
assert(report.checks.some((c) => c.id === "provider-ping" && c.status === "info"), "live check skipped by default");
assert(report.checks.some((c) => c.id === "rpc" && c.status === "ok"), "rpc check");
assert(report.checks.some((c) => c.id === "agent-docs" && (c.status === "ok" || c.status === "info")), "protected docs check");
assert(report.checks.some((c) => c.id === "agent-docs" && c.status === "info" && c.detail.includes("Missing: memory/soul.md") && c.detail.includes("memory/01-user.md") && c.detail.includes("AGENTS.md")), "missing protected docs info mentions canonical paths");
assert(report.checks.some((c) => c.id === "model-registry" && c.status === "ok" && c.detail.includes("listed")), "model registry check");
assert(report.checks.some((c) => c.id === "memory-db" && (c.status === "info" || c.status === "ok")), "memory db check");
assert(report.checks.some((c) => c.id === "verbose-logs" && (c.status === "info" || c.status === "ok")), "verbose logs check");
assert(report.checks.some((c) => c.id === "checkpoints-dir" && (c.status === "info" || c.status === "ok")), "checkpoints dir check");
assert(report.checks.some((c) => c.id === "git" && c.status === "info"), "git info");
assert(!JSON.stringify(report).includes(SECRET), "report never includes raw secret");
const summary = report.summary;
assert(summary.ok + summary.warn + summary.error + summary.info === report.checks.length, "summary counts match");

// Protected docs: canonical Profiles v2 paths are ok without legacy root mirrors
const canonicalDir = path.join(tmp, "agent-canonical-docs");
mkdirSync(path.join(canonicalDir, "memory"), { recursive: true });
writeFileSync(path.join(canonicalDir, "settings.json"), JSON.stringify({ defaultProvider: "openai", defaultModel: "gpt-5.2" }));
writeFileSync(path.join(canonicalDir, "memory", "soul.md"), "# Soul\n\nCanonical core.\n");
writeFileSync(path.join(canonicalDir, "memory", "01-user.md"), "# User\n\nCanonical profile.\n");
writeFileSync(path.join(canonicalDir, "AGENTS.md"), "# Agent Working Notes\n");
const runDoctorFor = (dir) => mod.runDoctor({
  agentDir: dir,
  sessionRoot: path.join(dir, "sessions"),
  cwd: workspace,
  appInfo: { piRuntime: "embedded" },
  env: { SHELL: "/bin/bash", PATH: process.env.PATH || "" },
  live: false,
});
const canonicalDocs = (await runDoctorFor(canonicalDir)).checks.find((c) => c.id === "agent-docs");
assert(canonicalDocs.status === "ok", "canonical memory docs ok without legacy root mirrors");
assert(canonicalDocs.detail.includes("Canonical present: memory/soul.md, memory/01-user.md, AGENTS.md"), "canonical docs detail lists canonical paths");
assert(!canonicalDocs.detail.includes("Canonical missing"), "canonical docs detail reports no canonical missing docs");

// Canonical paths take precedence over legacy root mirrors
writeFileSync(path.join(canonicalDir, "soul.md"), "# Stale legacy root mirror\n");
const precedenceDocs = (await runDoctorFor(canonicalDir)).checks.find((c) => c.id === "agent-docs");
assert(precedenceDocs.status === "ok" && !precedenceDocs.detail.includes("legacy soul.md"), "canonical path takes precedence over legacy root mirror");

// Protected docs: legacy-only root mirrors still pass
const legacyDir = path.join(tmp, "agent-legacy-docs");
mkdirSync(legacyDir, { recursive: true });
writeFileSync(path.join(legacyDir, "settings.json"), JSON.stringify({ defaultProvider: "openai", defaultModel: "gpt-5.2" }));
writeFileSync(path.join(legacyDir, "soul.md"), "# Soul\n\nLegacy core.\n");
writeFileSync(path.join(legacyDir, "01-user.md"), "# User\n\nLegacy profile.\n");
writeFileSync(path.join(legacyDir, "AGENTS.md"), "# Agent Working Notes\n");
const legacyDocs = (await runDoctorFor(legacyDir)).checks.find((c) => c.id === "agent-docs");
assert(legacyDocs.status === "ok", "legacy lower-case root docs still ok");
assert(legacyDocs.detail.includes("memory/soul.md (legacy soul.md present)") && legacyDocs.detail.includes("memory/01-user.md (legacy 01-user.md present)"), "legacy lower-case fallback detail");

const legacyUpperDir = path.join(tmp, "agent-legacy-upper-docs");
mkdirSync(legacyUpperDir, { recursive: true });
writeFileSync(path.join(legacyUpperDir, "settings.json"), JSON.stringify({ defaultProvider: "openai", defaultModel: "gpt-5.2" }));
writeFileSync(path.join(legacyUpperDir, "SOUL.md"), "# Soul\n\nLegacy upper core.\n");
writeFileSync(path.join(legacyUpperDir, "USER.md"), "# User\n\nLegacy upper profile.\n");
writeFileSync(path.join(legacyUpperDir, "AGENTS.md"), "# Agent Working Notes\n");
const legacyUpperDocs = (await runDoctorFor(legacyUpperDir)).checks.find((c) => c.id === "agent-docs");
assert(legacyUpperDocs.status === "ok", "legacy upper-case root docs still ok");
assert(legacyUpperDocs.detail.includes("SOUL.md present") && legacyUpperDocs.detail.includes("USER.md present"), "legacy upper-case fallback detail");

// Permissions warning
chmodSync(path.join(agentDir, "auth.json"), 0o644);
const warnReport = await mod.runDoctor({ agentDir, cwd: workspace, appInfo: { piRuntime: "embedded" }, env: { SHELL: "/bin/bash", PATH: process.env.PATH || "" }, live: false });
assert(warnReport.checks.find((c) => c.id === "auth-permissions").status === "warn", "loose auth permissions warned");

// Missing runtime + bad JSON + no providers -> clear errors/warnings
const badDir = path.join(tmp, "bad-agent");
mkdirSync(badDir, { recursive: true });
writeFileSync(path.join(badDir, "settings.json"), "{not json");
const badReport = await mod.runDoctor({ agentDir: badDir, cwd: path.join(tmp, "missing-workspace"), appInfo: { piRuntime: "missing" }, env: { SHELL: "/nope/shell", PATH: "" }, live: false });
assert(badReport.ok === false, "bad report not ok");
assert(badReport.checks.some((c) => c.id === "runtime" && c.status === "error"), "missing runtime error");
assert(badReport.checks.some((c) => c.id === "settings-json" && c.status === "error" && c.action === "agentDir"), "invalid JSON error with action");
assert(badReport.checks.some((c) => c.id === "workspace" && c.status === "error"), "missing workspace error");
assert(badReport.checks.some((c) => c.id === "providers" && c.status === "warn" && c.action === "providers"), "no providers warning");

// Live provider ping with mock fetch
const fetchImpl = async () => new Response(JSON.stringify({ data: [{ id: "gpt-5.2" }] }), { status: 200 });
const liveReport = await mod.runDoctor({
  agentDir,
  cwd: workspace,
  appInfo: { piRuntime: "embedded" },
  env: { SHELL: "/bin/bash", PATH: process.env.PATH || "" },
  live: true,
  fetchImpl,
});
const ping = liveReport.checks.find((c) => c.id === "provider-ping");
assert(ping.status === "ok" && /Reachable/.test(ping.detail), "live provider ping ok");

// Live ping failure redacts echoed secret
const failFetch = async () => new Response(JSON.stringify({ error: `invalid ${SECRET}` }), { status: 401, statusText: "Unauthorized" });
const failReport = await mod.runDoctor({
  agentDir,
  cwd: workspace,
  appInfo: { piRuntime: "embedded" },
  env: { SHELL: "/bin/bash", PATH: process.env.PATH || "" },
  live: true,
  fetchImpl: failFetch,
});
const failPing = failReport.checks.find((c) => c.id === "provider-ping");
assert(failPing.status === "error", "live ping failure error");
assert(!JSON.stringify(failReport).includes(SECRET), "live failure redacts secret");
const text = mod.redactDoctorReport(failReport);
assert(typeof text === "string" && !text.includes(SECRET) && text.includes("provider-ping"), "report text redacted and serializable");

// PROV-2: unresolved $VAR custom endpoint is unconfigured and Doctor warns; keyless custom stays configured.
const missingEnvDir = path.join(tmp, "agent-missing-env");
mkdirSync(missingEnvDir, { recursive: true });
writeFileSync(path.join(missingEnvDir, "settings.json"), JSON.stringify({ defaultProvider: "custom-missing", defaultModel: "m" }));
writeFileSync(
  path.join(missingEnvDir, "models.json"),
  JSON.stringify({ providers: { "custom-missing": { baseUrl: "https://api.missing.example/v1", apiKey: "$MISSING_KEY", models: [{ id: "m" }] } } }),
);
const missingReport = await mod.runDoctor({
  agentDir: missingEnvDir,
  cwd: workspace,
  appInfo: { piRuntime: "embedded" },
  env: { SHELL: "/bin/bash", PATH: process.env.PATH || "" },
  live: false,
});
const missingProviderCheck = missingReport.checks.find((c) => c.id === "providers");
assert(missingProviderCheck.status === "warn" && /MISSING_KEY/.test(missingProviderCheck.detail) && /MISSING_KEY/.test(missingProviderCheck.hint || ""), "missing $VAR env makes Doctor warn with env var hint");
assert(!missingReport.checks.some((c) => c.id === "default-model" && c.status === "ok"), "unconfigured $VAR default provider is not reported as healthy default");
const keylessDir = path.join(tmp, "agent-keyless");
mkdirSync(keylessDir, { recursive: true });
writeFileSync(path.join(keylessDir, "settings.json"), JSON.stringify({ defaultProvider: "custom-keyless", defaultModel: "k" }));
writeFileSync(
  path.join(keylessDir, "models.json"),
  JSON.stringify({ providers: { "custom-keyless": { baseUrl: "https://api.keyless.example/v1", models: [{ id: "k" }] } } }),
);
const keylessReport = await mod.runDoctor({
  agentDir: keylessDir,
  cwd: workspace,
  appInfo: { piRuntime: "embedded" },
  env: { SHELL: "/bin/bash", PATH: process.env.PATH || "" },
  live: false,
});
const keylessCheck = keylessReport.checks.find((c) => c.id === "providers");
assert(keylessCheck.status === "ok" && /custom-keyless/.test(keylessCheck.detail), "keyless custom endpoint stays configured and Doctor ok");
console.log("DOCTOR_OK");
process.exit(0);
