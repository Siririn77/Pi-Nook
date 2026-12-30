import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

export function workspaceSlug(workspace) {
  return `--${workspace.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "")}--`;
}

export function writeMockModelFiles(agentDir, baseUrl, options = {}) {
  const modelId = options.modelId || "mock-model";
  const models = {
    providers: {
      mock: {
        baseUrl,
        apiKey: options.apiKey || "mock-key",
        api: "openai-completions",
        authHeader: true,
        models: [
          {
            id: modelId,
            name: options.name || "Mock Model",
            input: ["text"],
            contextWindow: options.contextWindow || 1048576,
            maxTokens: 32768,
            reasoning: Boolean(options.reasoning),
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          },
        ],
      },
    },
  };
  writeFileSync(path.join(agentDir, "models.json"), JSON.stringify(models, null, 2));
  writeFileSync(
    path.join(agentDir, "settings.json"),
    JSON.stringify(
      {
        defaultProvider: "mock",
        defaultModel: modelId,
        defaultThinkingLevel: "off",
        packages: [],
        ...(options.settings || {}),
      },
      null,
      2,
    ),
  );
  writeFileSync(path.join(agentDir, "auth.json"), "{}");
}

export function assistantMessage(text, options = {}) {
  return {
    role: "assistant",
    model: options.model || "mock-model",
    provider: options.provider || "mock",
    api: "openai-completions",
    stopReason: options.stopReason || "stop",
    timestamp: options.timestamp || Date.now(),
    usage: {
      input: 10,
      output: 5,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 15,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    content: [{ type: "text", text }],
  };
}

export function userMessage(text, options = {}) {
  return {
    role: "user",
    content: options.images ? [{ type: "text", text }, ...options.images] : [{ type: "text", text }],
    timestamp: options.timestamp || Date.now(),
  };
}

export function writeSessionFixture({ agentDir, workspace, sessionId, turns = [], prefix = "2026-01-01T00-00-00-000Z", extraLines = [] }) {
  const dir = path.join(agentDir, "sessions", workspaceSlug(workspace));
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${prefix}_${sessionId}.jsonl`);
  const lines = [
    { type: "session", version: 3, id: sessionId, timestamp: "2026-01-01T00:00:00.000Z", cwd: workspace },
    { type: "model_change", id: "e1", parentId: null, timestamp: "2026-01-01T00:00:00.001Z", provider: "mock", modelId: "mock-model" },
    { type: "thinking_level_change", id: "e2", parentId: "e1", timestamp: "2026-01-01T00:00:00.002Z", thinkingLevel: "off" },
  ];
  let parentId = "e2";
  let counter = 3;
  for (const turn of turns) {
    const user = typeof turn === "string" ? { text: turn } : turn.user || turn;
    const userId = `e${counter++}`;
    lines.push({
      type: "message",
      id: userId,
      parentId,
      timestamp: new Date(1767225600000 + counter * 1000).toISOString(),
      message: userMessage(user.text || "", { images: user.images, timestamp: 1767225600000 + counter * 1000 }),
    });
    parentId = userId;
    if (user.reply !== false) {
      const assistantId = `e${counter++}`;
      lines.push({
        type: "message",
        id: assistantId,
        parentId,
        timestamp: new Date(1767225600000 + counter * 1000).toISOString(),
        message: assistantMessage(user.replyText || `MOCK_REPLY_${counter}`, { timestamp: 1767225600000 + counter * 1000 }),
      });
      parentId = assistantId;
    }
  }
  lines.push(...extraLines);
  writeFileSync(file, lines.map((line) => JSON.stringify(line)).join("\n") + "\n");
  return { file, sessionId, dir };
}

export function writePrefs(xdg, { sessionPath = null, workspace, width = 1440, height = 920 }) {
  mkdirSync(path.join(xdg, "pi-nook"), { recursive: true });
  const file = path.join(xdg, "pi-nook", "prefs.json");
  writeFileSync(
    file,
    JSON.stringify(
      {
        windowBounds: { x: 20, y: 20, width, height, maximized: false },
        lastSessionPath: sessionPath,
        lastWorkspace: workspace,
        recentWorkspaces: [workspace],
      },
      null,
      2,
    ),
  );
  return file;
}
