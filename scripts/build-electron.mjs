import { build, context } from "esbuild";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const watch = process.argv.includes("--watch");

const mainOptions = {
  entryPoints: [join(root, "electron/main.ts")],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  external: ["electron"],
  outfile: join(root, "dist-electron/main.mjs"),
  sourcemap: false,
  logLevel: "info",
};

const preloadOptions = {
  entryPoints: [join(root, "electron/preload.ts")],
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node22",
  external: ["electron"],
  outfile: join(root, "dist-electron/preload.cjs"),
  sourcemap: false,
  logLevel: "info",
};

if (watch) {
  const mainCtx = await context(mainOptions);
  const preloadCtx = await context(preloadOptions);
  await Promise.all([mainCtx.watch(), preloadCtx.watch()]);
  console.log("[electron] watching…");
} else {
  await build(mainOptions);
  await build(preloadOptions);
  console.log("[electron] built dist-electron/main.mjs + preload.cjs");
}
