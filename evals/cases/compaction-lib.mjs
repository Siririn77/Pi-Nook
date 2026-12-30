import { build } from "../../node_modules/esbuild/lib/main.js";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
await build({ entryPoints: ["electron/compaction.ts"], bundle: true, format: "esm", outfile: "/tmp/compaction-mod.mjs", platform: "node" });
const mod = await import(pathToFileURL("/tmp/compaction-mod.mjs").href);
const agent = "/tmp/compaction-agent-test";
rmSync(agent, { recursive: true, force: true });
mkdirSync(agent, { recursive: true });
const file = path.join(agent, "settings.json");
let fail = 0;
const ok = (c, m) => { if (!c) { fail++; console.log("FAIL", m); } else console.log("OK", m); };
const expectThrow = (fn, label, re) => { try { fn(); fail++; console.log("FAIL no throw", label); } catch (e) { ok(!re || re.test(e.message), `${label} -> ${e.message}`); } };
// 1. Missing file defaults
let res = mod.getCompactionSettings(agent, { provider: "ollama-cloud", modelId: "deepseek-v4.1-flash:1214", contextWindow: 1048576 });
ok(res.enabled === true && res.reserveTokens === 16384 && res.keepRecentTokens === 20000 && res.limit === 1048576 - 16384 && res.hasOverride === false, "defaults resolve");
// 2. BOM + preserve fields + set override
writeFileSync(file, "\uFEFF" + JSON.stringify({ theme: "x", packages: ["a"], compaction: { enabled: true, reserveTokens: 10000, keepRecentTokens: 15000, modelOverrides: { "other/model": { reserveTokens: 1 } } } }, null, 4));
res = mod.getCompactionSettings(agent, { provider: "ollama-cloud", modelId: "deepseek-v4.1-flash:1214", contextWindow: 1048576 });
ok(res.limit === 1048576 - 10000 && res.keepRecentTokens === 15000 && !res.hasOverride, "global values resolve + BOM read");
const limit = 900000;
const keep = 60000;
res = mod.applyCompactionSettings(agent, { provider: "ollama-cloud", modelId: "deepseek-v4.1-flash:1214", contextWindow: 1048576, limit, keepRecentTokens: keep });
ok(res.hasOverride && res.override.reserveTokens === 1048576 - limit && res.override.keepRecentTokens === keep && res.limit === limit && res.keepRecentTokens === keep, "override applied");
const disk = JSON.parse(readFileSync(file, "utf8"));
ok(disk.theme === "x" && Array.isArray(disk.packages) && disk.compaction.enabled === true && disk.compaction.reserveTokens === 10000 && disk.compaction.keepRecentTokens === 15000, "other fields preserved");
ok(disk.compaction.modelOverrides["other/model"].reserveTokens === 1 && disk.compaction.modelOverrides["ollama-cloud/deepseek-v4.1-flash:1214"].reserveTokens === 148576, "other overrides preserved + new override");
ok(!readFileSync(file, "utf8").startsWith("\uFEFF"), "BOM stripped on write");
// 3. Validation
expectThrow(() => mod.applyCompactionSettings(agent, { provider: "p", modelId: "m", contextWindow: 100000, limit: 100000, keepRecentTokens: 1000 }), "limit > window-1024", /at most/);
expectThrow(() => mod.applyCompactionSettings(agent, { provider: "p", modelId: "m", contextWindow: 100000, limit: 50000, keepRecentTokens: 50000 }), "keep >= limit-1024", /Keep recent/);
expectThrow(() => mod.applyCompactionSettings(agent, { provider: "p", modelId: "m", contextWindow: 100000, limit: 500, keepRecentTokens: 100 }), "limit <= 1024", /greater than 1024/);
expectThrow(() => mod.applyCompactionSettings(agent, { provider: "p", modelId: "m", contextWindow: 100000, limit: 50000.5, keepRecentTokens: 100 }), "non-int limit");
// 4. Reset removes override and empty modelOverrides
res = mod.applyCompactionSettings(agent, { provider: "ollama-cloud", modelId: "deepseek-v4.1-flash:1214", contextWindow: 1048576, reset: true });
ok(!res.hasOverride && res.limit === 1048576 - 10000 && res.keepRecentTokens === 15000, "reset falls back to global");
const disk2 = JSON.parse(readFileSync(file, "utf8"));
ok(disk2.compaction.modelOverrides["other/model"] && !disk2.compaction.modelOverrides["ollama-cloud/deepseek-v4.1-flash:1214"], "reset kept other override");
res = mod.applyCompactionSettings(agent, { provider: "other", modelId: "model", contextWindow: 100000, reset: true });
const disk3 = JSON.parse(readFileSync(file, "utf8"));
ok(!disk3.compaction.modelOverrides, "empty modelOverrides removed");
ok(disk3.theme === "x" && disk3.compaction.reserveTokens === 10000, "reset preserves others");
// 5. Missing file reset shouldn't crash
rmSync(file);
res = mod.applyCompactionSettings(agent, { provider: "p", modelId: "m", contextWindow: 100000, reset: true });
ok(res.hasOverride === false && !readFileSync(file, "utf8").includes("compaction"), "reset on fresh file clean");
console.log(fail ? `FAILED ${fail}` : "COMPACTION_LIB_OK");
process.exit(fail ? 1 : 0);
