import { createServer } from "vite";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

await build({
  entryPoints: [join(root, "electron/main.ts")],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  external: ["electron"],
  outfile: join(root, "dist-electron/main.mjs"),
});
await build({
  entryPoints: [join(root, "electron/preload.ts")],
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node22",
  external: ["electron"],
  outfile: join(root, "dist-electron/preload.cjs"),
});

const server = await createServer({ root });
await server.listen();
const url = `http://localhost:${server.config.server.port || 5173}`;
console.log(`[vite] ${url}`);

// Spawn Electron's CLI script with the current Node binary: on Windows
// node_modules/.bin/electron is a .cmd shell shim that cannot be spawned
// without a shell, while node_modules/electron/cli.js works on every platform.
const electronCli = join(root, "node_modules", "electron", "cli.js");
const child = spawn(process.execPath, [electronCli, ".", "--no-sandbox"], {
  cwd: root,
  env: { ...process.env, VITE_DEV_SERVER_URL: url },
  stdio: "inherit",
});

child.on("exit", async (code) => {
  await server.close();
  process.exit(code ?? 0);
});

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    child.kill(sig);
  });
}
