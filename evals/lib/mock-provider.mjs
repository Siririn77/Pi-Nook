import http from "node:http";

export function chunk(payload, delta, finish = null, usage = null) {
  return `data: ${JSON.stringify({
    id: "chatcmpl-mock",
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1000),
    model: payload.model || "mock-model",
    choices: [{ index: 0, delta, finish_reason: finish }],
    ...(usage ? { usage } : {}),
  })}\n\n`;
}

export function startStream(res) {
  res.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache",
    connection: "keep-alive",
    "x-accel-buffering": "no",
  });
  res.flushHeaders();
  res.socket?.setNoDelay(true);
}

export function sendText(res, payload, text, options = {}) {
  const delayMs = options.delayMs ?? 20;
  const usage = options.usage || { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 };
  startStream(res);
  res.write(chunk(payload, { role: "assistant", content: "" }));
  const finish = () => {
    if (res.destroyed || res.writableEnded) return;
    res.write(chunk(payload, { content: text }));
    res.write(chunk(payload, {}, "stop", usage));
    setTimeout(() => {
      if (!res.destroyed && !res.writableEnded) {
        res.write("data: [DONE]\n\n");
        res.end();
      }
    }, 25);
  };
  if (delayMs > 0) setTimeout(finish, delayMs);
  else finish();
}

export function sendToolCall(res, payload, name, args, options = {}) {
  const usage = options.usage || { prompt_tokens: 100, completion_tokens: 15, total_tokens: 115 };
  startStream(res);
  res.write(chunk(payload, { role: "assistant", content: "" }));
  res.write(chunk(payload, { tool_calls: [{ index: 0, id: `call_${Date.now()}`, type: "function", function: { name, arguments: "" } }] }));
  res.write(chunk(payload, { tool_calls: [{ index: 0, function: { arguments: JSON.stringify(args) } }] }));
  res.write(chunk(payload, {}, "tool_calls", usage));
  setTimeout(() => {
    if (!res.destroyed && !res.writableEnded) {
      res.write("data: [DONE]\n\n");
      res.end();
    }
  }, 25);
}

export function sendSlowStream(res, payload, text, chunkCount = 5, delayMs = 40) {
  startStream(res);
  res.write(chunk(payload, { role: "assistant", content: "" }));
  const piece = Math.max(1, Math.ceil(text.length / chunkCount));
  let index = 0;
  const timer = setInterval(() => {
    if (res.destroyed || res.writableEnded) {
      clearInterval(timer);
      return;
    }
    if (index < chunkCount) {
      res.write(chunk(payload, { content: text.slice(index * piece, (index + 1) * piece) }));
      index += 1;
      return;
    }
    clearInterval(timer);
    res.write(chunk(payload, {}, "stop", { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 }));
    setTimeout(() => {
      if (!res.destroyed && !res.writableEnded) {
        res.write("data: [DONE]\n\n");
        res.end();
      }
    }, 20);
  }, delayMs);
}

const MODE_REMINDER_RE = /<!--\s*pi-nook:mode:start\s*-->[\s\S]*?<!--\s*pi-nook:mode:end\s*-->/g;

function stripModeReminderContent(content) {
  if (typeof content === "string") return content.replace(MODE_REMINDER_RE, "").trim();
  if (Array.isArray(content)) {
    return content.map((block) => {
      if (block && typeof block === "object" && block.type === "text" && typeof block.text === "string") {
        return { ...block, text: block.text.replace(MODE_REMINDER_RE, "").trim() };
      }
      return block;
    });
  }
  return content;
}

export function parseMessages(payload) {
  const messages = Array.isArray(payload.messages) ? payload.messages : [];
  const textOf = (content) => (typeof content === "string" ? content : JSON.stringify(content || ""));
  // Dynamic Pi Nook context snapshots and request-time mode reminders are injected
  // as user-role background data; test handlers expect the actual user prompts in
  // userTexts/lastUserText.
  const isContextSnapshot = (text) => /<!--\s*pi-nook:context:[^>]+-->/.test(text);
  const isSnapshotMessage = (m) => m.role === "user" && isContextSnapshot(textOf(m.content));
  const cleanContent = (m) => stripModeReminderContent(m.content);
  const isReminderOnly = (m) => m.role === "user" && !textOf(cleanContent(m)).trim();
  const userTexts = messages
    .filter((m) => m.role === "user" && !isSnapshotMessage(m) && !isReminderOnly(m))
    .map((m) => textOf(cleanContent(m)));
  const filteredMessages = messages
    .filter((m) => !isSnapshotMessage(m) && !isReminderOnly(m))
    .map((m) => (m.role === "user" ? { ...m, content: cleanContent(m) } : m));
  return {
    messages: filteredMessages,
    allMessages: messages,
    systemText: messages.filter((m) => m.role === "system" || m.role === "developer").map((m) => textOf(m.content)).join("\n"),
    tools: (payload.tools || []).map((t) => t.function?.name || t.name).filter(Boolean),
    userTexts,
    lastUserText: userTexts[userTexts.length - 1] || "",
  };
}

export async function startMockProvider(onRequest) {
  const requests = [];
  const sockets = new Set();
  const server = http.createServer((req, res) => {
    if (req.method !== "POST") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ object: "list", data: [{ id: "mock-model", object: "model" }] }));
      return;
    }
    let body = "";
    req.on("data", (part) => (body += part));
    req.on("end", () => {
      let payload = {};
      try {
        payload = JSON.parse(body);
      } catch {}
      const parsed = parseMessages(payload);
      const record = { index: requests.length + 1, ...parsed, payload };
      requests.push(record);
      const helpers = { chunk, startStream, sendText, sendToolCall, sendSlowStream };
      try {
        if (typeof onRequest === "function") {
          onRequest({ req, res, payload, record, helpers });
        } else {
          sendText(res, payload, `MOCK_REPLY_${record.index}`);
        }
      } catch (error) {
        if (!res.destroyed && !res.writableEnded) {
          res.writeHead(500, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: String(error) }));
        }
      }
    });
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  let closedPromise = null;
  const close = () => {
    if (closedPromise) return closedPromise;
    closedPromise = new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      try {
        server.closeAllConnections?.();
      } catch {}
      try {
        server.close(done);
      } catch {
        done();
      }
      for (const socket of sockets) {
        try {
          socket.destroy();
        } catch {}
      }
      const timer = setTimeout(done, 500);
      if (typeof timer.unref === "function") timer.unref();
    });
    return closedPromise;
  };
  return {
    server,
    port,
    url: `http://127.0.0.1:${port}/v1`,
    requests,
    close,
  };
}
