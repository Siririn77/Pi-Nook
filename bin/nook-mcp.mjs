#!/usr/bin/env node
/**
 * nook-mcp — optional Pi Nook MCP stdio bridge.
 *
 * Newline-delimited JSON-RPC 2.0 on stdin/stdout; stdout carries protocol
 * responses only. Talks to the local Pi Nook loopback API (same env/config
 * resolution as the `nook` CLI). Not auto-enabled by the desktop app.
 */
import { runMcpBridge } from "./lib/mcp-bridge.mjs";
import { readPackageVersion } from "./lib/nook-client.mjs";

try {
  await runMcpBridge({
    input: process.stdin,
    output: process.stdout,
    env: process.env,
    version: readPackageVersion(),
  });
} catch {
  process.stderr.write("nook-mcp: bridge stopped unexpectedly\n");
  process.exitCode = 1;
}
