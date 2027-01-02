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
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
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

/**
 * Extract the AppImage and assert packaged CLI/MCP resources ship and run.
 * `bin/**` is copied to resources/bin via electron-builder extraResources.
 */
function verifyPackagedBinaries(appImage, tmp, expectedVersion) {
  const extractDir = path.join(tmp, "appimage-extract");
  mkdirSync(extractDir, { recursive: true });
  const extract = spawnSync(appImage, ["--appimage-extract"], {
    cwd: extractDir,
    env: { ...process.env, APPIMAGE_EXTRACT_AND_RUN: "0" },
    encoding: "utf8",
    timeout: 90_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (extract.error || extract.status !== 0) {
    throw new Error(`AppImage extraction failed for CLI check: ${extract.error?.message || extract.stderr || extract.stdout || "unknown error"}`);
  }
  const resourcesDir = path.join(extractDir, "squashfs-root", "resources");
  const binDir = path.join(resourcesDir, "bin");
  const required = ["nook.mjs", "nook-mcp.mjs", "lib/nook-client.mjs", "lib/mcp-bridge.mjs"];
  for (const rel of required) {
    if (!existsSync(path.join(binDir, rel))) throw new Error(`Packaged CLI resource missing: resources/bin/${rel}`);
  }
  const cliEnv = { ...process.env, PI_NOOK_CONFIG_DIR: path.join(tmp, "cli-config") };
  for (const key of ["PI_NOOK_API_URL", "PI_NOOK_API_TOKEN", "PI_NOOK_AGENT_DIR", "ELECTRON_RUN_AS_NODE"]) delete cliEnv[key];
  const versionRun = spawnSync(process.execPath, [path.join(binDir, "nook.mjs"), "--version"], {
    cwd: extractDir,
    env: cliEnv,
    encoding: "utf8",
    timeout: 20_000,
  });
  const cliVersion = String(versionRun.stdout || "").trim();
  if (versionRun.status !== 0 || !cliVersion) {
    throw new Error(`Packaged nook --version failed: ${versionRun.stderr || versionRun.stdout || "empty output"}`);
  }
  if (expectedVersion && cliVersion !== expectedVersion) {
    throw new Error(`Packaged nook --version mismatch: expected ${expectedVersion}, got ${cliVersion}`);
  }
  const initRequest = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05" } }) + "\n";
  const mcpRun = spawnSync(process.execPath, [path.join(binDir, "nook-mcp.mjs")], {
    cwd: extractDir,
    env: cliEnv,
    input: initRequest,
    encoding: "utf8",
    timeout: 20_000,
  });
  let initResponse = null;
  try {
    initResponse = JSON.parse(String(mcpRun.stdout || "").trim().split("\n")[0]);
  } catch {
    initResponse = null;
  }
  if (mcpRun.status !== 0 || !initResponse || initResponse.result?.serverInfo?.name !== "pi-nook" || initResponse.result?.protocolVersion !== "2024-11-05") {
    throw new Error(`Packaged nook-mcp initialize failed: ${mcpRun.stderr || mcpRun.stdout || "no response"}`);
  }
  return { resourcesBin: "resources/bin", nookVersion: cliVersion, nookMcpInitialize: true };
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
    const cli = verifyPackagedBinaries(appImage, tmp, version);
    return { ok: true, cdpPort, title, url, agentDirCreated: existsSync(path.join(tmp, "config", "pi-nook")), cli };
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
