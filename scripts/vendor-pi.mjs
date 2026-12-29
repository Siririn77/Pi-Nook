import { cp, mkdir, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const piSrc = join(root, "node_modules", "@earendil-works", "pi-coding-agent");
const providerSrc = join(root, "node_modules", "pi-ollama-cloud");
const jitiSrc = join(root, "node_modules", "jiti");
const vendor = join(root, "vendor");

if (!existsSync(piSrc)) {
  console.error("Missing @earendil-works/pi-coding-agent. Run npm install first.");
  process.exit(1);
}
if (!existsSync(providerSrc)) {
  console.error("Missing pi-ollama-cloud. Run npm install first.");
  process.exit(1);
}

const piOut = join(vendor, "pi");
await rm(piOut, { recursive: true, force: true });
await mkdir(join(piOut, "dist", "core"), { recursive: true });

// Self-contained Pi runtime: RPC entry + bundled chunks + export assets.
await cp(join(piSrc, "dist", "bundle"), join(piOut, "dist", "bundle"), { recursive: true });
await cp(join(piSrc, "dist", "core", "export-html"), join(piOut, "dist", "core", "export-html"), {
  recursive: true,
});
for (const file of ["package.json", "README.md"]) {
  await cp(join(piSrc, file), join(piOut, file));
}
for (const dir of ["docs", "examples", "schemas"]) {
  await cp(join(piSrc, dir), join(piOut, dir), { recursive: true });
}

// Pi's bundled extension loader loads TypeScript extensions through jiti at runtime;
// stage it next to the runtime so packaged builds need no external node_modules.
if (existsSync(jitiSrc)) {
  await cp(jitiSrc, join(piOut, "jiti-runtime", "jiti"), { recursive: true });
}

// Built-in provider package, loaded by Pi only when the user config doesn't provide it.
const providerOut = join(vendor, "packages", "pi-ollama-cloud");
await rm(providerOut, { recursive: true, force: true });
await mkdir(providerOut, { recursive: true });
await cp(providerSrc, providerOut, { recursive: true });

const rpcEntry = join(piOut, "dist", "bundle", "rpc-entry.js");
if (!existsSync(rpcEntry)) {
  console.error(`Vendoring failed: ${rpcEntry} not found`);
  process.exit(1);
}
console.log(`[vendor-pi] staged ${rpcEntry}`);
console.log(`[vendor-pi] staged ${join(providerOut, "package.json")}`);
