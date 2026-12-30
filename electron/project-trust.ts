import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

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
  if (!existsSync(file)) return {};
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, boolean> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (value === true || value === false) out[key] = value;
    }
    return out;
  } catch {
    return {};
  }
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
  const data = readProjectTrust(agentDir);
  const key = canonicalProjectPath(cwd);
  if (trusted === null) {
    delete data[key];
  } else {
    data[key] = trusted;
  }
  const sorted: Record<string, boolean> = {};
  for (const name of Object.keys(data).sort()) sorted[name] = data[name];
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(sorted, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  renameSync(tmp, file);
  return sorted;
}
