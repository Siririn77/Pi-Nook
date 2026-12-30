import { createJiti } from "jiti";
import { ROOT } from "./paths.mjs";

export function createRepoJiti() {
  return createJiti(import.meta.url, { interopDefault: true, moduleCache: false, alias: { "@": ROOT } });
}

export async function loadRepoModule(relativePath) {
  const jiti = createRepoJiti();
  const full = new URL(`../../${relativePath.replace(/^\/+/, "")}`, import.meta.url).pathname;
  return await jiti.import(full, { default: true });
}

export function makeExtensionRecorder() {
  const hooks = {};
  const commands = {};
  const shortcuts = {};
  const tools = {};
  const entries = [];
  const notices = [];
  const statuses = {};
  const sent = [];
  const pi = {
    on(event, handler) {
      (hooks[event] ||= []).push(handler);
    },
    registerShortcut(key, def) {
      shortcuts[key] = def;
    },
    registerCommand(name, def) {
      commands[name] = def;
    },
    registerTool(def) {
      tools[def.name] = def;
    },
    appendEntry(type, data) {
      entries.push({ type, data });
    },
    sendUserMessage(message) {
      sent.push(message);
    },
  };
  return { hooks, commands, shortcuts, tools, entries, notices, statuses, sent, pi };
}
