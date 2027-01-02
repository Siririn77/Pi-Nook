import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export function sanitizedEnv(extra = {}) {
  const env = { ...process.env };
  for (const key of [
    "ELECTRON_RUN_AS_NODE",
    "PI_CODING_AGENT",
    "PI_CODING_AGENT_DIR",
    "PI_CODING_AGENT_SESSION_DIR",
    "PI_MODEL",
    "PI_PROVIDER",
    "PI_REASONING_LEVEL",
    "PI_SESSION_FILE",
    "PI_SESSION_ID",
    "PI_NOOK_AGENT_DIR",
    "PI_NOOK_CONFIG_DIR",
    "PI_NOOK_SESSION_DIR",
    "PI_NOOK_EXTERNAL_PI",
    "PI_DESKTOP_PI_BINARY",
    "NODE_OPTIONS",
    "PI_NOOK_EVAL_CDP_PORT",
    "CDP_PORT",
  ]) {
    delete env[key];
  }
  return { ...env, ...extra };
}

export function makeTempEnv(prefix = "pi-nook-eval-") {
  const tmp = mkdtempSync(path.join(os.tmpdir(), prefix));
  const xdg = path.join(tmp, "config");
  const profile = path.join(tmp, "profile");
  const workspace = path.join(tmp, "workspace");
  const agentDir = path.join(xdg, "pi-nook", "agent");
  const legacyDir = path.join(tmp, "no-legacy");
  mkdirSync(agentDir, { recursive: true });
  mkdirSync(profile, { recursive: true });
  mkdirSync(workspace, { recursive: true });
  const env = sanitizedEnv({
    XDG_CONFIG_HOME: xdg,
    PI_NOOK_LEGACY_AGENT_DIR: legacyDir,
    PI_NOOK_SMOKE_CLEAN: "1",
    PI_NOOK_EVAL_HEADLESS: "1",
  });
  return {
    tmp,
    xdg,
    profile,
    workspace,
    agentDir,
    legacyDir,
    env,
    cleanup() {
      try {
        rmSync(tmp, { recursive: true, force: true });
      } catch {}
    },
  };
}
