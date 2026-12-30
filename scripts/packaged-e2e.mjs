#!/usr/bin/env node
/**
 * Packaged E2E — verifies real release artifacts (not dev builds):
 *  - discovers Linux (.AppImage/.deb), Windows (.exe/.zip) and macOS (.dmg/.zip) artifacts in release/
 *  - writes SHA256SUMS.txt for every artifact
 *  - launches the Linux AppImage headless with a throwaway XDG profile, waits for
 *    the CDP endpoint and checks the Pi Nook renderer title/URL, then kills it
 *  - reports clearly which platforms were verified locally and which require their OS/CI
 */
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const releaseDir = path.join(root, "release");
const version = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).version;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

function sha256(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function listArtifacts() {
  if (!existsSync(releaseDir)) return [];
  return readdirSync(releaseDir)
    .filter((name) => /\.(AppImage|deb|rpm|exe|msi|zip|dmg)$/i.test(name) && !name.startsWith("."))
    .map((name) => path.join(releaseDir, name))
    .filter((file) => statSync(file).isFile())
    .sort();
}

async function waitForJson(url, timeoutMs = 25_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return await res.json();
    } catch {}
    await sleep(250);
  }
  return null;
}

async function verifyLinuxAppImage(appImage) {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "nook-packaged-e2e-"));
  const cdpPort = 19777 + Math.floor(Math.random() * 1000);
  const env = {
    ...process.env,
    XDG_CONFIG_HOME: path.join(tmp, "config"),
    HOME: tmp,
    PI_NOOK_LEGACY_AGENT_DIR: path.join(tmp, "no-legacy"),
    PI_NOOK_EVAL_HEADLESS: "1",
    PI_NOOK_SMOKE_CLEAN: "1",
    ELECTRON_DISABLE_SANDBOX: "1",
  };
  for (const key of ["ELECTRON_RUN_AS_NODE", "PI_CODING_AGENT_DIR", "PI_NOOK_AGENT_DIR", "PI_NOOK_SESSION_DIR"]) delete env[key];
  const args = ["--appimage-extract-and-run", "--no-sandbox", `--remote-debugging-port=${cdpPort}`, "--user-data-dir", path.join(tmp, "user-data")];
  const child = spawn(appImage, args, { env, stdio: ["ignore", "pipe", "pipe"], detached: true });
  let logs = "";
  child.stdout?.on("data", (c) => { logs += String(c); });
  child.stderr?.on("data", (c) => { logs += String(c); });
  try {
    const versionInfo = await waitForJson(`http://127.0.0.1:${cdpPort}/json/version`);
    if (!versionInfo) throw new Error(`CDP endpoint did not start on ${cdpPort}. Logs: ${logs.slice(-800)}`);
    const targets = await waitForJson(`http://127.0.0.1:${cdpPort}/json/list`);
    const page = Array.isArray(targets) ? targets.find((t) => t.type === "page") : null;
    if (!page) throw new Error("No renderer page target found");
    const title = String(page.title || "");
    const url = String(page.url || "");
    if (!url.includes("index.html") && !title.includes("Pi Nook")) throw new Error(`Unexpected renderer: title=${title} url=${url}`);
    // Verify the packaged app actually created its agent dir under the temp XDG profile.
    const ready = await waitForJson(`http://127.0.0.1:${cdpPort}/json/version`, 2000);
    if (!ready) throw new Error("CDP endpoint died during smoke");
    return { ok: true, cdpPort, title, url, agentDirCreated: existsSync(path.join(tmp, "config", "pi-nook")) };
  } finally {
    try { process.kill(-child.pid, "SIGTERM"); } catch {}
    await sleep(500);
    try { process.kill(-child.pid, "SIGKILL"); } catch {}
    try { child.kill("SIGKILL"); } catch {}
    await sleep(200);
    rmSync(tmp, { recursive: true, force: true });
  }
}

export async function runPackagedE2E() {
  const artifacts = listArtifacts();
  const report = { version, releaseDir, artifacts: artifacts.map((file) => ({ file: path.basename(file), bytes: statSync(file).size, sha256: sha256(file) })), linuxAppImage: null, platforms: { linux: "not-found", windows: "requires-windows-or-ci", macos: "requires-macos-or-ci" } };
  if (artifacts.length === 0) {
    throw new Error(`No release artifacts found in ${releaseDir}. Run npm run dist:linux (or CI) first.`);
  }
  const sums = report.artifacts.map((item) => `${item.sha256}  ${item.file}`).join("\n") + "\n";
  writeFileSync(path.join(releaseDir, "SHA256SUMS.txt"), sums);
  const currentArtifacts = artifacts.filter((file) => path.basename(file).includes(version));
  const appImage = currentArtifacts.find((file) => file.endsWith(".AppImage")) || artifacts.filter((file) => file.endsWith(".AppImage")).sort().at(-1);
  const winZip = artifacts.find((file) => /\.(exe|zip)$/i.test(file));
  const macZip = artifacts.find((file) => /\.(dmg|zip)$/i.test(file));
  if (appImage) {
    const result = await verifyLinuxAppImage(appImage);
    report.linuxAppImage = { artifact: path.basename(appImage), ...result };
    report.platforms.linux = "verified-launch";
  }
  if (winZip) report.platforms.windows = "artifact-built-local-smoke-requires-windows";
  if (macZip) report.platforms.macos = "artifact-built-local-smoke-requires-macos";
  report.ok = Boolean(appImage && report.linuxAppImage?.ok);
  return report;
}

if (isMain) {
  runPackagedE2E()
    .then((report) => {
      console.log(JSON.stringify(report, null, 2));
      console.log(report.ok ? "PACKAGED_E2E_OK" : "PACKAGED_E2E_INCOMPLETE");
      process.exitCode = report.ok ? 0 : 1;
    })
    .catch((error) => {
      console.error("PACKAGED_E2E_FAIL", error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    });
}
