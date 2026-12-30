/**
 * Whimsical display names for Swarm subagents.
 *
 * Every subagent gets a fun "Adjective Name" label (for example
 * "Zippy Archibald") so the orchestrator and the UI can follow individual
 * workers at a glance. The pool is 100 adjectives × 100 western names =
 * 10,000 combinations. Names are display-only; tool addressing always uses
 * the stable agent id.
 */

export const SWARM_ADJECTIVES: readonly string[] = [
  "Bouncy",
  "Zippy",
  "Snazzy",
  "Dapper",
  "Plucky",
  "Chirpy",
  "Jolly",
  "Nimble",
  "Sprightly",
  "Quirky",
  "Wobbly",
  "Fizzy",
  "Peppy",
  "Jaunty",
  "Dizzy",
  "Giddy",
  "Nifty",
  "Spiffy",
  "Dandy",
  "Cheery",
  "Breezy",
  "Bubbly",
  "Cozy",
  "Crafty",
  "Cuddly",
  "Curious",
  "Daring",
  "Dreamy",
  "Eager",
  "Fancy",
  "Feisty",
  "Fluffy",
  "Furry",
  "Gentle",
  "Giggly",
  "Gleaming",
  "Glossy",
  "Goofy",
  "Graceful",
  "Grinning",
  "Happy",
  "Harmonious",
  "Helpful",
  "Hoppy",
  "Humble",
  "Inventive",
  "Jazzy",
  "Jovial",
  "Joyful",
  "Keen",
  "Kindly",
  "Lively",
  "Lucky",
  "Mellow",
  "Merry",
  "Mighty",
  "Misty",
  "Modest",
  "Noble",
  "Optimistic",
  "Patient",
  "Peaceful",
  "Perky",
  "Playful",
  "Polite",
  "Posh",
  "Proud",
  "Puffy",
  "Quick",
  "Quiet",
  "Radiant",
  "Rascally",
  "Rosy",
  "Sassy",
  "Shiny",
  "Silly",
  "Skippy",
  "Sleek",
  "Smiling",
  "Snappy",
  "Sparkly",
  "Speedy",
  "Spirited",
  "Spontaneous",
  "Spry",
  "Squishy",
  "Stellar",
  "Sunny",
  "Swift",
  "Toasty",
  "Twirly",
  "Upbeat",
  "Velvety",
  "Whimsical",
  "Wiggly",
  "Wise",
  "Witty",
  "Wondrous",
  "Zany",
  "Zesty",
];

export const SWARM_NAMES: readonly string[] = [
  "Archibald",
  "Barnaby",
  "Bartholomew",
  "Beatrice",
  "Benedict",
  "Beatrix",
  "Bernard",
  "Bruno",
  "Calliope",
  "Casper",
  "Celeste",
  "Chester",
  "Clementine",
  "Clover",
  "Cornelius",
  "Cressida",
  "Daphne",
  "Desmond",
  "Dorothy",
  "Ebenezer",
  "Edith",
  "Edmund",
  "Eleanor",
  "Eloise",
  "Elspeth",
  "Emmett",
  "Eugene",
  "Evangeline",
  "Felicity",
  "Ferdinand",
  "Fiona",
  "Florence",
  "Franklin",
  "Frederick",
  "Genevieve",
  "Geoffrey",
  "Gideon",
  "Gwendolyn",
  "Harriet",
  "Henrietta",
  "Hubert",
  "Imogen",
  "Ingrid",
  "Irving",
  "Isabel",
  "Jasper",
  "Jemima",
  "Josephine",
  "Josiah",
  "Joyce",
  "Julian",
  "Lavinia",
  "Leopold",
  "Lillian",
  "Lionel",
  "Lorna",
  "Lucinda",
  "Lucius",
  "Mabel",
  "Madeline",
  "Magnus",
  "Malcolm",
  "Margery",
  "Marjorie",
  "Millicent",
  "Milton",
  "Minerva",
  "Mortimer",
  "Myrtle",
  "Nathaniel",
  "Nellie",
  "Neville",
  "Ophelia",
  "Oswald",
  "Penelope",
  "Percival",
  "Phoebe",
  "Phyllis",
  "Quincy",
  "Reginald",
  "Rosalind",
  "Rowena",
  "Rupert",
  "Sebastian",
  "Selma",
  "Silas",
  "Simon",
  "Tabitha",
  "Tessa",
  "Theodore",
  "Tobias",
  "Ursula",
  "Veronica",
  "Vincent",
  "Wallace",
  "Walter",
  "Wilhelmina",
  "Winifred",
  "Winston",
  "Zelda",
];

export type SwarmRng = () => number;

export const SWARM_NAME_POOL_SIZE = SWARM_ADJECTIVES.length * SWARM_NAMES.length;

function roll(rng: SwarmRng): number {
  let value = Number(rng());
  if (!Number.isFinite(value)) value = 0;
  if (value < 0) value = 0;
  if (value >= 1) value = 0.999999999999;
  return value;
}

function pickIndex(length: number, rng: SwarmRng): number {
  return Math.min(length - 1, Math.floor(roll(rng) * length));
}

function combinationAt(index: number): string {
  const total = SWARM_NAME_POOL_SIZE;
  const normalized = ((index % total) + total) % total;
  const adjective = SWARM_ADJECTIVES[Math.floor(normalized / SWARM_NAMES.length)];
  const name = SWARM_NAMES[normalized % SWARM_NAMES.length];
  return `${adjective} ${name}`;
}

function randomCombination(rng: SwarmRng): string {
  return `${SWARM_ADJECTIVES[pickIndex(SWARM_ADJECTIVES.length, rng)]} ${SWARM_NAMES[pickIndex(SWARM_NAMES.length, rng)]}`;
}

/**
 * Pick a random "Adjective Name". When `avoid` is provided the generator
 * tries random combinations first and then scans the full 10,000-entry pool
 * deterministically; only if every combination is already used does it reset
 * the avoidance set and return a fresh random combination.
 */
export function generateSwarmName(rng: SwarmRng = Math.random, avoid?: Iterable<string>): string {
  const used = new Set<string>();
  if (avoid) {
    for (const value of avoid) {
      if (typeof value === "string" && value.trim()) used.add(value);
    }
  }
  if (used.size === 0 || used.size < SWARM_NAME_POOL_SIZE) {
    for (let attempt = 0; attempt < 64; attempt += 1) {
      const candidate = randomCombination(rng);
      if (!used.has(candidate)) return candidate;
    }
    const start = pickIndex(SWARM_NAME_POOL_SIZE, rng);
    for (let offset = 0; offset < SWARM_NAME_POOL_SIZE; offset += 1) {
      const candidate = combinationAt(start + offset);
      if (!used.has(candidate)) return candidate;
    }
  }
  return randomCombination(rng);
}

/**
 * Generate `count` unique "Adjective Name" labels, avoiding names already in
 * `avoid` (active and recent groups). If the pool is exhausted the avoidance
 * set resets so the call still returns names.
 */
export function generateSwarmNames(
  count: number,
  rng: SwarmRng = Math.random,
  avoid?: Iterable<string>,
): string[] {
  const target = Math.max(0, Math.floor(Number.isFinite(Number(count)) ? Number(count) : 0));
  const used = new Set<string>();
  if (avoid) {
    for (const value of avoid) {
      if (typeof value === "string" && value.trim()) used.add(value);
    }
  }
  const names: string[] = [];
  for (let i = 0; i < target; i += 1) {
    if (used.size >= SWARM_NAME_POOL_SIZE) used.clear();
    let chosen = "";
    for (let attempt = 0; attempt < 64; attempt += 1) {
      const candidate = randomCombination(rng);
      if (!used.has(candidate)) {
        chosen = candidate;
        break;
      }
    }
    if (!chosen) {
      const start = pickIndex(SWARM_NAME_POOL_SIZE, rng);
      for (let offset = 0; offset < SWARM_NAME_POOL_SIZE; offset += 1) {
        const candidate = combinationAt(start + offset);
        if (!used.has(candidate)) {
          chosen = candidate;
          break;
        }
      }
    }
    if (!chosen) {
      used.clear();
      chosen = randomCombination(rng);
    }
    used.add(chosen);
    names.push(chosen);
  }
  return names;
}

/**
 * Deterministic fallback name for old history records that predate
 * displayName. The same seed always produces the same label.
 */
export function stableSwarmName(seed: string): string {
  let hash = 2166136261;
  const text = String(seed ?? "");
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return combinationAt(hash % SWARM_NAME_POOL_SIZE);
}
