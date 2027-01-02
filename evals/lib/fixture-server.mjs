import http from "node:http";

function htmlPage(title, body, script = "") {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body>${body}<script>${script}</script></body></html>`;
}

/**
 * Local HTTP fixture server for browser / search / scrape evals. Binds only
 * 127.0.0.1 on a random port and tracks requests for assertions.
 */
export async function startFixtureServer(options = {}) {
  const requests = [];
  let origin = "";
  const sockets = new Set();
  const server = http.createServer((req, res) => {
    const rawUrl = req.url || "/";
    const url = new URL(rawUrl, origin || "http://127.0.0.1");
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      requests.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), body, headers: req.headers });
      const route = url.pathname;
      const sendHtml = (status, title, htmlBody, script = "") => {
        res.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        res.end(htmlPage(title, htmlBody, script));
      };
      if (route === "/") {
        sendHtml(
          200,
          "Fixture Home",
          `<main><h1>Fixture Home</h1><p id="intro">Local browser fixture home page.</p>
           <a id="to-form" href="/form">Open form</a>
           <a id="to-readable" href="/readable">Read article</a>
           <button id="counter" type="button">Counter: <span id="count">0</span></button></main>`,
          `let n = 0; document.getElementById('counter').addEventListener('click', () => { n += 1; document.getElementById('count').textContent = String(n); });`,
        );
        return;
      }
      if (route === "/form") {
        sendHtml(
          200,
          "Fixture Form",
          `<main><h1>Fixture Form</h1><form id="fixture-form">
            <label for="name">Name</label><input id="name" name="name" placeholder="Your name" />
            <button id="submit" type="submit">Submit</button>
            <div id="result">not-submitted</div>
          </form></main>`,
          `document.getElementById('fixture-form').addEventListener('submit', (event) => {
            event.preventDefault();
            document.getElementById('result').textContent = 'submitted:' + document.getElementById('name').value;
          });`,
        );
        return;
      }
      if (route === "/target") {
        sendHtml(200, "Fixture Target", `<main><h1>Fixture Target</h1><p>Redirect target reached with quartz needle.</p></main>`);
        return;
      }
      if (route === "/redirect") {
        res.writeHead(302, { location: "/target" });
        res.end();
        return;
      }
      if (route === "/slow") {
        setTimeout(() => sendHtml(200, "Fixture Slow", `<main><h1>Fixture Slow</h1><p>Loaded after delay.</p></main>`), options.slowMs || 450);
        return;
      }
      if (route === "/readable") {
        sendHtml(
          200,
          "Readable Article",
          `<header><nav><a href="/">Home</a> <a href="/form">Form</a></nav></header>
           <article>
             <h1>Deep Quartz Discovery</h1>
             <p class="byline">By Fixture Author</p>
             <p>The quartz beacon was discovered deep in the northern mountains, where researchers tracked a steady signal for nine days before reaching the site.</p>
             <h2>Field notes</h2>
             <p>Measurements showed the beacon emits a stable pulse every forty-two seconds. The team recorded the readings in a notebook and compared them with earlier surveys.</p>
             <p>Further analysis will focus on the quartz lattice and the way the signal changes with temperature and pressure over long periods of observation.</p>
           </article>
           <footer><p>Footer navigation noise — all rights reserved.</p></footer>`,
        );
        return;
      }
      if (route === "/binary") {
        res.writeHead(200, { "content-type": "application/octet-stream" });
        res.end(Buffer.from([0, 1, 2, 3, 4, 5]));
        return;
      }
      if (route === "/stealth") {
        sendHtml(
          200,
          "Stealth Probe",
          `<main><h1>Stealth Probe</h1><pre id="probe"></pre></main>`,
          `const info = {
            webdriver: String(navigator.webdriver),
            chrome: typeof window.chrome,
            uaNoElectron: !/Electron/i.test(navigator.userAgent),
            uaLooksChrome: /Chrome\\//.test(navigator.userAgent),
            languages: Array.isArray(navigator.languages) ? navigator.languages.join(',') : '',
            timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || '',
          };
          document.getElementById('probe').textContent = JSON.stringify(info);
          document.title = 'Stealth ' + info.webdriver + '|' + info.chrome + '|' + info.uaNoElectron + '|' + info.uaLooksChrome + '|' + info.timezone;`,
        );
        return;
      }
      if (route === "/console-error") {
        sendHtml(
          200,
          "Fixture Console Error",
          `<main><h1>Console Error Page</h1></main>`,
          `console.error('FIXTURE_CONSOLE_ERROR'); fetch('/target').then(() => {});`,
        );
        return;
      }
      if (route === "/network-probe") {
        sendHtml(
          200,
          "Network Probe",
          `<main><h1>Network Probe</h1></main>`,
          `fetch('/target').then((r) => r.text()).then((text) => { document.title = 'Network ' + (text.includes('quartz') ? 'ok' : 'no'); });`,
        );
        return;
      }
      if (route === "/searxng/search") {
        const q = url.searchParams.get("q") || "";
        const results = [
          { title: "Quartz Result One", url: `${origin}/target?from=searxng#one`, content: `Snippet about ${q} needle from fixture search.` },
          { title: "Quartz Result Two", url: `${origin}/readable`, content: `Second fixture result for ${q} with readable article.` },
        ];
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ query: q, results }));
        return;
      }
      if (route === "/exa/search") {
        let payload = {};
        try { payload = JSON.parse(body || "{}"); } catch {}
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({
          results: [
            { title: "Exa Quartz Result", url: `${origin}/target?from=exa`, text: `Exa snippet for ${payload.query || ""} quartz.` },
          ],
        }));
        return;
      }
      if (route === "/ddg/html") {
        const q = url.searchParams.get("q") || "";
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(`<html><body><div class="result"><a class="result__a" href="${origin}/target?from=ddg">DDG ${q}</a><a class="result__snippet">DuckDuckGo fallback snippet for ${q}.</a></div></body></html>`);
        return;
      }
      if (route === "/fail") {
        res.writeHead(500, { "content-type": "text/plain" });
        res.end("fixture failure");
        return;
      }
      if (route === "/api/echo") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ method: req.method, headers: req.headers, body, query: Object.fromEntries(url.searchParams) }));
        return;
      }
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("not found");
    });
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  origin = `http://127.0.0.1:${port}`;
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
    url: origin,
    port,
    server,
    requests,
    close,
    closeAllConnections: () => {
      try {
        server.closeAllConnections?.();
      } catch {}
    },
  };
}
