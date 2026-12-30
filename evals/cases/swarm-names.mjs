import { createJiti } from "../../node_modules/jiti/lib/jiti.mjs";

const assert = (cond, message) => {
  if (!cond) throw new Error("ASSERT: " + message);
};

const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
const mod = await jiti.import(new URL("../../electron/swarm-names.ts", import.meta.url).pathname);

const adjectives = mod.SWARM_ADJECTIVES;
const names = mod.SWARM_NAMES;
const poolSize = mod.SWARM_NAME_POOL_SIZE;

assert(Array.isArray(adjectives) && adjectives.length === 100, "exactly 100 adjectives, got " + adjectives.length);
assert(Array.isArray(names) && names.length === 100, "exactly 100 names, got " + names.length);
assert(new Set(adjectives).size === 100, "adjectives are unique");
assert(new Set(names).size === 100, "names are unique");
assert(poolSize === 10_000, "pool is 100 × 100 = 10000, got " + poolSize);
for (const word of adjectives) assert(/^[A-Z][a-z]+$/.test(word), "adjective shape: " + word);
for (const word of names) assert(/^[A-Z][a-z]+$/.test(word), "name shape: " + word);
for (const banned of ["Stupid", "Dumb", "Fat", "Ugly", "Old", "Crazy", "Lazy", "Weak", "Clumsy"]) {
  assert(!adjectives.includes(banned), "adjective list has no demeaning word: " + banned);
}

const makeRng = (seed) => {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
};

// Single name format + deterministic RNG.
const single = mod.generateSwarmName(makeRng(42));
assert(/^[A-Z][a-z]+ [A-Z][a-z]+$/.test(single), "single generated name format: " + single);
assert(single.split(" ")[0] && adjectives.includes(single.split(" ")[0]), "single adjective from list");
assert(names.includes(single.split(" ")[1]), "single name from list");
assert(mod.generateSwarmName(makeRng(7)) === mod.generateSwarmName(makeRng(7)), "single name deterministic for seed");

// Batch is unique, formatted, deterministic and respects avoid.
const batchA = mod.generateSwarmNames(64, makeRng(1234));
const batchB = mod.generateSwarmNames(64, makeRng(1234));
assert(batchA.length === 64, "batch length 64");
assert(JSON.stringify(batchA) === JSON.stringify(batchB), "batch deterministic for seed");
assert(new Set(batchA).size === 64, "batch names unique within group");
for (const value of batchA) assert(/^[A-Z][a-z]+ [A-Z][a-z]+$/.test(value), "batch format: " + value);

const avoid = new Set(batchA.slice(0, 20));
const batchC = mod.generateSwarmNames(30, makeRng(99), avoid);
assert(batchC.length === 30, "avoid batch length");
assert(new Set(batchC).size === 30, "avoid batch unique");
for (const value of batchC) assert(!avoid.has(value), "avoids existing names: " + value);

// Exhausted pool resets instead of hanging or returning empty.
const fullPool = [];
for (const adjective of adjectives) {
  for (const name of names) fullPool.push(`${adjective} ${name}`);
}
assert(fullPool.length === 10_000, "constructed full pool");
const resetSingle = mod.generateSwarmName(makeRng(5), fullPool);
assert(/^[A-Z][a-z]+ [A-Z][a-z]+$/.test(resetSingle), "single name resets when pool exhausted: " + resetSingle);
const resetBatch = mod.generateSwarmNames(3, makeRng(6), fullPool);
assert(resetBatch.length === 3 && resetBatch.every((value) => /^[A-Z][a-z]+ [A-Z][a-z]+$/.test(value)), "batch resets when pool exhausted");

// Stable fallback for legacy history records without displayName.
const stableA = mod.stableSwarmName("swarm-old:t1");
const stableB = mod.stableSwarmName("swarm-old:t1");
const stableC = mod.stableSwarmName("swarm-old:t2");
assert(stableA === stableB, "stable fallback deterministic");
assert(/^[A-Z][a-z]+ [A-Z][a-z]+$/.test(stableA), "stable fallback format");
assert(stableA !== stableC, "different seeds produce different fallbacks");

console.log("SWARM_NAMES_OK", JSON.stringify({ sample: batchA.slice(0, 3), poolSize: fullPool.length }));

export {};
