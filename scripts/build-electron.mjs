import { build, context } from "esbuild";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const watch = process.argv.includes("--watch");

// Some bundled CJS dependencies (for example cross-spawn via @earendil-works/pi-mcp)
// call require() for Node builtins. In an ESM bundle esbuild routes those through
// __require, which throws unless a real require function exists in scope.
const esmRequireBanner = {
  js: 'import { createRequire as __piNookCreateRequire } from "node:module"; const require = __piNookCreateRequire(import.meta.url);',
};

const mainOptions = {
  entryPoints: [join(root, "electron/main.ts")],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  external: ["electron"],
  outfile: join(root, "dist-electron/main.mjs"),
  banner: esmRequireBanner,
  sourcemap: false,
  logLevel: "info",
};

const workerOptions = {
  entryPoints: [join(root, "electron/recall-worker.ts")],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  external: ["electron"],
  outfile: join(root, "dist-electron/recall-worker.mjs"),
  banner: esmRequireBanner,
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
  const workerCtx = await context(workerOptions);
  await Promise.all([mainCtx.watch(), preloadCtx.watch(), workerCtx.watch()]);
  console.log("[electron] watching…");
} else {
  await build(mainOptions);
  await build(preloadOptions);
  await build(workerOptions);
  console.log("[electron] built dist-electron/main.mjs + preload.cjs + recall-worker.mjs");
}
