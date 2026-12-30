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

export function parseMessages(payload) {
  const messages = Array.isArray(payload.messages) ? payload.messages : [];
  const textOf = (content) => (typeof content === "string" ? content : JSON.stringify(content || ""));
  return {
    messages,
    systemText: messages.filter((m) => m.role === "system" || m.role === "developer").map((m) => textOf(m.content)).join("\n"),
    tools: (payload.tools || []).map((t) => t.function?.name || t.name).filter(Boolean),
    userTexts: messages.filter((m) => m.role === "user").map((m) => textOf(m.content)),
    lastUserText: (() => {
      const users = messages.filter((m) => m.role === "user").map((m) => textOf(m.content));
      return users[users.length - 1] || "";
    })(),
  };
}

export async function startMockProvider(onRequest) {
  const requests = [];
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
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    server,
    port,
    url: `http://127.0.0.1:${port}/v1`,
    requests,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
