import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

function devServerCspPlugin(): Plugin {
  return {
    name: "pi-nook-dev-csp",
    apply: "serve",
    transformIndexHtml(html) {
      return html.replace(
        "connect-src 'self';",
        "connect-src 'self' ws://localhost:5173 http://localhost:5173;",
      );
    },
  };
}

export default defineConfig({
  plugins: [react(), devServerCspPlugin()],
  base: "./",
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: false,
    target: "chrome130",
  },
  server: {
    port: 5173,
    strictPort: true,
  },
});
