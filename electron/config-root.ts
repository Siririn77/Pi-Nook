/**
 * Shared Pi Nook config-root resolution.
 *
 * App-wide stores (prefs, themes, locales, plugins, profiles, remote access,
 * local API, updater, STT, IDE) live under the stable app config root:
 *   PI_NOOK_CONFIG_DIR > $XDG_CONFIG_HOME/pi-nook > ~/.config/pi-nook
 *
 * They must never be derived from an arbitrary agent directory. Only the
 * agent data directory itself follows PI_NOOK_AGENT_DIR / prefs.agentDir.
 * Legacy service tests and default layouts use `<config>/pi-nook/agent`, so a
 * base agent dir in that canonical shape keeps resolving to its parent; any
 * other custom agent dir falls back to the stable app config root.
 */
import { homedir } from "node:os";
import path from "node:path";

function envValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const direct = env[name];
  if (typeof direct === "string" && direct.trim()) return direct.trim();
  const lower = name.toLowerCase();
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() !== lower) continue;
    const value = env[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

export function resolvePiNookConfigRoot(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = envValue(env, "PI_NOOK_CONFIG_DIR");
  if (explicit && explicit !== "undefined") return path.resolve(explicit);
  const xdg = envValue(env, "XDG_CONFIG_HOME");
  const base = xdg && xdg !== "undefined" ? path.resolve(xdg) : path.join(homedir(), ".config");
  return path.join(base, "pi-nook");
}

export function resolveServiceConfigRoot(baseAgentDir: string, env: NodeJS.ProcessEnv = process.env): string {
  const explicit = envValue(env, "PI_NOOK_CONFIG_DIR");
  if (explicit && explicit !== "undefined") return path.resolve(explicit);
  const raw = String(baseAgentDir || "").trim();
  if (raw) {
    const resolved = path.resolve(raw);
    if (path.basename(resolved) === "agent" && path.basename(path.dirname(resolved)) === "pi-nook") {
      return path.dirname(resolved);
    }
  }
  return resolvePiNookConfigRoot(env);
}
