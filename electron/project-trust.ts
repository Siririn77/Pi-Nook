import { mkdirSync, realpathSync } from "node:fs";
import path from "node:path";
import { isPlainRecord, readJsonStore, withFileLockSync, writeJsonAtomic } from "./safe-json-store.ts";

/**
 * Project trust for Pi Nook-managed project resources (MCP config, LSP config,
 * project skills). Kept separate from Pi's own trust.json so trusting a project
 * for MCP/LSP does not silently load project extensions into the embedded Pi.
 *
 * Stored in <agentDir>/project-trust.json:
 *   { "/canonical/project/path": true | false }
 * Nearest ancestor decision wins, matching Pi's trust lookup.
 */

export const PROJECT_TRUST_FILE = "project-trust.json";
export const PROJECT_TRUST_MAX_FILE_BYTES = 1024 * 1024;

export function canonicalProjectPath(target: string): string {
  const resolved = path.resolve(target || ".");
  try {
    return realpathSync(resolved);
  } catch {
    return resolved;
  }
}

export function projectTrustFile(agentDir: string): string {
  return path.join(agentDir, PROJECT_TRUST_FILE);
}

export function readProjectTrust(agentDir: string): Record<string, boolean> {
  const file = projectTrustFile(agentDir);
  const result = readJsonStore(file, { maxBytes: PROJECT_TRUST_MAX_FILE_BYTES, validate: isPlainRecord });
  if (result.status !== "ok" || !isPlainRecord(result.raw)) return {};
  const out: Record<string, boolean> = {};
  for (const [key, value] of Object.entries(result.raw)) {
    if (value === true || value === false) out[key] = value;
  }
  return out;
}


export function lookupProjectTrust(agentDir: string, cwd: string): boolean | null {
  const data = readProjectTrust(agentDir);
  let current = canonicalProjectPath(cwd);
  for (let i = 0; i < 64; i += 1) {
    if (typeof data[current] === "boolean") return data[current];
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
  return null;
}

export function isCwdTrusted(agentDir: string, cwd: string): boolean {
  return lookupProjectTrust(agentDir, cwd) === true;
}

export function setProjectTrust(agentDir: string, cwd: string, trusted: boolean | null): Record<string, boolean> {
  const file = projectTrustFile(agentDir);
  const key = canonicalProjectPath(cwd);
  return withFileLockSync(file, () => {
    const data = readProjectTrust(agentDir);
    if (trusted === null) {
      delete data[key];
    } else {
      data[key] = trusted;
    }
    const sorted: Record<string, boolean> = {};
    for (const name of Object.keys(data).sort()) sorted[name] = data[name];
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    writeJsonAtomic(file, sorted, { mode: 0o600, dirMode: 0o700, chmodDir: true });
    return sorted;
  });
}
