import { createJiti } from "../../node_modules/jiti/lib/jiti.mjs";
const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
const mod = await jiti.import(new URL("../../agent/extensions/chat-control.ts", import.meta.url).pathname, { default: true });
const extension = mod.default ?? mod;

const commands = {};
const appends = [];
const pi = {
  registerCommand(name, def) { commands[name] = def; },
  appendEntry(type, data) { appends.push({ type, data }); },
};
extension(pi);
const assert = (cond, msg) => { if (!cond) throw new Error("ASSERT: " + msg); };
const makeEntry = (id, parentId, role, text = id) => ({
  type: "message",
  id,
  parentId,
  message: { role, content: [{ type: "text", text }] },
});

const branch = [
  makeEntry("u1", null, "user", "one"),
  makeEntry("a1", "u1", "assistant", "reply one"),
  makeEntry("t1", "a1", "toolResult", "tool"),
  makeEntry("u2", "t1", "user", "two"),
  makeEntry("a2", "u2", "assistant", "reply two"),
  makeEntry("u3", "a2", "user", "three"),
  makeEntry("a3", "u3", "assistant", "reply three"),
];
let navigations = [];
let leaf = "a3";
let idle = true;
const ctx = {
  isIdle: () => idle,
  ui: { notify() {} },
  navigateTree: async (targetId, options) => {
    if (!idle) throw new Error("Agent is streaming");
    navigations.push({ targetId, options });
    return { cancelled: false };
  },
  sessionManager: {
    getBranch: () => branch,
    getLeafId: () => leaf,
  },
};
const cmd = commands["nook-message"];
assert(cmd, "command registered");

// edit-user resolves ordinal from end among user messages (u2 is #2)
await cmd.handler("edit-user 2", ctx);
assert(navigations.at(-1).targetId === "u2", "edit-user targets exact user entry");
assert(navigations.at(-1).options.summarize === false, "summarize false");
assert(appends.at(-1).type === "nook-branch-point", "branch point appended");
assert(appends.at(-1).data.action === "edit-user" && appends.at(-1).data.entryId === "u2", "branch point meta");

// rollback-user #1 targets u3
await cmd.handler("rollback-user 1", ctx);
assert(navigations.at(-1).targetId === "u3", "rollback-user targets latest user");

// rollback-assistant #1 targets preceding user u3 (whole turn)
await cmd.handler("rollback-assistant 1", ctx);
assert(navigations.at(-1).targetId === "u3", "rollback-assistant targets turn user");
assert(appends.at(-1).data.role === "assistant" && appends.at(-1).data.entryId === "a3", "assistant meta");

// rollback-assistant #2 targets u2 (not earlier assistant a1)
await cmd.handler("rollback-assistant 2", ctx);
assert(navigations.at(-1).targetId === "u2", "rollback-assistant #2 targets u2");

// out-of-range
let err = null;
try { await cmd.handler("edit-user 99", ctx); } catch (e) { err = e; }
assert(err && /No user message #99/.test(err.message), "out of range error");

// bad args
err = null;
try { await cmd.handler("edit-user zero", ctx); } catch (e) { err = e; }
assert(err && /Usage:/.test(err.message), "usage error");

// busy
idle = false;
err = null;
try { await cmd.handler("edit-user 1", ctx); } catch (e) { err = e; }
assert(err && /Stop the current run/.test(err.message), "busy error");
idle = true;

// navigate rejection becomes friendly
const busyCtx = { ...ctx, navigateTree: async () => { throw new Error("Cannot navigate while streaming"); } };
err = null;
try { await cmd.handler("edit-user 1", busyCtx); } catch (e) { err = e; }
assert(err && /Stop the current run/.test(err.message), "friendly navigate error");

// cancelled
const cancelCtx = { ...ctx, navigateTree: async () => ({ cancelled: true }) };
err = null;
try { await cmd.handler("rollback-user 1", cancelCtx); } catch (e) { err = e; }
assert(err && /cancelled/.test(err.message), "cancel error");

console.log("CHAT_CONTROL_EXTENSION_OK", JSON.stringify({ navigations: navigations.length, appends: appends.length }));
