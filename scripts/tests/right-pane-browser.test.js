import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildBrowserIframeSandbox,
  formatBrowserTabTitle,
  isAllowedBrowserUrl,
  parseBrowserUrlInput,
  renderRightBrowserMarkup,
} from "../../src/ui/public/browser-pane.js";
import { createToolRegistry } from "../../src/tools/registry.js";
import { createRuntimeConfig } from "../../src/core/config.js";
import { createAuthService } from "../../src/core/auth.js";

test("parseBrowserUrlInput and isAllowedBrowserUrl enforce http/https whitelist and ignore local filenames", () => {
  assert.equal(parseBrowserUrlInput("https://x.com/home"), "https://x.com/home");
  assert.equal(parseBrowserUrlInput("http://localhost:3000/app"), "http://localhost:3000/app");
  assert.equal(parseBrowserUrlInput("localhost:5173"), "http://localhost:5173/");
  assert.equal(parseBrowserUrlInput("127.0.0.1:8080/status"), "http://127.0.0.1:8080/status");
  assert.equal(parseBrowserUrlInput("x.com"), "https://x.com/");
  assert.equal(parseBrowserUrlInput("x.com/home"), "https://x.com/home");
  assert.equal(parseBrowserUrlInput("github.com/org/repo"), "https://github.com/org/repo");

  // Strict protocol blocklist
  for (const bad of [
    "file:///etc/passwd",
    "javascript:alert(1)",
    "data:text/html,<h1>x</h1>",
    "chrome://settings",
    "about:blank",
    "ftp://example.com/a",
    "vbscript:msgbox(1)",
    "https://bad host/path",
  ]) {
    assert.equal(isAllowedBrowserUrl(bad), false, `should reject ${bad}`);
    assert.equal(parseBrowserUrlInput(bad), "", `launcher should reject ${bad}`);
  }

  // Local filenames / Windows paths must NOT be treated as URLs
  for (const localRef of ["package.json", "app.js", "README.md", "styles.css", "C:\\Users\\a\\b.txt", "D:/repo/a.js"]) {
    assert.equal(parseBrowserUrlInput(localRef), "", `local ref ${localRef} must not parse as URL`);
  }

  assert.equal(formatBrowserTabTitle("https://www.x.com/home"), "x.com");
  assert.equal(formatBrowserTabTitle("http://localhost:3000/a"), "localhost:3000");
  assert.equal(formatBrowserTabTitle("https://x.com/home", "Home / X"), "Home / X");
});

test("renderRightBrowserMarkup renders Web iframe fallback, Desktop native host, and safe sandbox", () => {
  assert.equal(
    buildBrowserIframeSandbox("https://x.com/home", "http://127.0.0.1:35011"),
    "allow-scripts allow-forms allow-same-origin allow-popups allow-popups-to-escape-sandbox"
  );
  assert.equal(
    buildBrowserIframeSandbox("http://127.0.0.1:35011/remote/chat", "http://127.0.0.1:35011"),
    "allow-scripts allow-forms allow-popups"
  );
  assert.equal(
    buildBrowserIframeSandbox("http://127.0.0.1:35011/p/abc123/", "http://127.0.0.1:35011"),
    "allow-scripts allow-forms allow-same-origin allow-popups allow-popups-to-escape-sandbox"
  );

  const icons = { back: "<", chevronRight: ">", refresh: "R", externalLink: "E", globe: "G" };
  const tab = { id: "browser:1", url: "https://x.com/home", title: "x.com", history: ["https://x.com/home"], historyIdx: 0 };

  const webHtml = renderRightBrowserMarkup({ tab, isDesktopNative: false, locOrigin: "http://127.0.0.1:35011", wb: {}, icons });
  assert.match(webHtml, /wb-b-fr/);
  assert.match(webHtml, /wb-b-bar is-h/);
  assert.match(webHtml, /data-action="b-ext"/);

  const desktopHtml = renderRightBrowserMarkup({ tab, isDesktopNative: true, locOrigin: "http://127.0.0.1:35011", wb: {}, icons });
  assert.match(desktopHtml, /data-bu=/);
  assert.doesNotMatch(desktopHtml, /<iframe/);

  const errHtml = renderRightBrowserMarkup({
    tab: { ...tab, err: "Blocked by XFO" },
    isDesktopNative: false,
    locOrigin: "http://127.0.0.1:35011",
    wb: {},
    icons,
  });
  assert.match(errHtml, /is-fb/);
  assert.match(errHtml, /Blocked by XFO/);
});

test("open_target & computer(action=open) workbench push enforces Owner, ALLOW_OPEN, protocol whitelist, and roots", async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lmcp-browser-push-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const allowedFile = path.join(tmpDir, "demo.js");
  const envFile = path.join(tmpDir, ".env");
  fs.writeFileSync(allowedFile, "const x = 1;\nconst y = 2;\n", "utf8");
  fs.writeFileSync(envFile, "SECRET=123\n", "utf8");

  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), "lmcp-browser-out-"));
  t.after(() => fs.rmSync(outsideDir, { recursive: true, force: true }));
  const outsideFile = path.join(outsideDir, "secret.txt");
  fs.writeFileSync(outsideFile, "nope", "utf8");

  const events = [];
  const cfg = createRuntimeConfig({
    env: {
      LOCAL_CONTROL_SECRET: "test-secret-0123456789",
      LOCAL_CONTROL_ROOTS: tmpDir,
      LOCAL_CONTROL_ALLOW_OPEN: "true",
      LOCAL_CONTROL_ALLOW_WRITES: "false",
      LOCAL_CONTROL_ALLOW_SHELL: "false",
      LOCAL_CONTROL_ALLOW_GUI: "false",
    },
  });
  cfg.state.allowOpen = true;
  const auth = createAuthService({ config: cfg });
  const reg = createToolRegistry({
    config: cfg,
    auth,
    audit: { async record() {} },
    portProxy: { list: () => [], open: () => ({}), close: () => ({}) },
    broadcastEvent: (ev) => events.push(ev),
  });

  const ownerCtx = { kind: "secret-key", scope: "local.control" };
  const call = (name, args, ctx = ownerCtx) => reg.callTool({ params: { name, arguments: args } }, ctx);

  // 1. URL push via computer(action="open", dest="workbench")
  const urlRes = await call("computer", { action: "open", target: "https://x.com/home", dest: "workbench", session_id: "sess-1" });
  assert.equal(urlRes.isError, undefined);
  assert.equal(events.length, 1);
  assert.equal(events[0].type, "ui_open_preview");
  assert.equal(events[0].ownerOnly, true);
  assert.equal(events[0].kind, "url");
  assert.equal(events[0].url, "https://x.com/home");
  assert.equal(events[0].sessionId, "sess-1");

  // 2. Disallowed protocols blocked
  for (const badUrl of ["file:///etc/passwd", "javascript:alert(1)", "data:text/html,hi", "chrome://settings"]) {
    const r = await call("open_target", { target: badUrl, dest: "workbench" });
    assert.equal(r.isError, true, `must block ${badUrl}`);
  }

  // 3. Local file push with line number
  const fileRes = await call("computer", { action: "open", target: allowedFile, dest: "workbench", line: 2, session_id: "sess-1" });
  assert.equal(fileRes.isError, undefined);
  assert.equal(events.length, 2);
  assert.equal(events[1].kind, "file");
  assert.equal(events[1].line, 2);
  assert.equal(events[1].ownerOnly, true);

  // 4. Outside root, directory, and sensitive file blocked
  assert.equal((await call("open_target", { target: outsideFile, dest: "workbench" })).isError, true);
  assert.equal((await call("open_target", { target: tmpDir, dest: "workbench" })).isError, true);
  assert.equal((await call("open_target", { target: envFile, dest: "workbench" })).isError, true);

  // 5. Non-owner callers blocked
  for (const nonOwner of [
    { kind: "external-bot", scopes: ["read_file"] },
    { kind: "peer", peerId: "peer-1" },
    { kind: "secret-key", readOnly: true },
  ]) {
    const r = await call("open_target", { target: allowedFile, dest: "workbench" }, nonOwner);
    assert.equal(r.isError, true, `must block non-owner ${nonOwner.kind}`);
  }

  // 6. ALLOW_OPEN=false blocks URL push
  cfg.state.allowOpen = false;
  const blockedUrl = await call("open_target", { target: "https://x.com/home", dest: "workbench" });
  assert.equal(blockedUrl.isError, true);

  // 7. Three-platform descriptorsFor stays strictly < 15800B
  for (const platform of ["win32", "darwin", "linux"]) {
    const pCfg = createRuntimeConfig({ env: { LOCAL_CONTROL_SECRET: "test-secret-0123456789", LOCAL_CONTROL_PLATFORM: platform } });
    const pReg = createToolRegistry({
      config: pCfg,
      auth: createAuthService({ config: pCfg }),
      audit: { async record() {} },
      portProxy: { list: () => [], open: () => ({}), close: () => ({}) },
    });
    const bytes = Buffer.byteLength(JSON.stringify(pReg.descriptorsFor({ kind: "secret-key" })), "utf8");
    assert.ok(bytes < 15800, `${platform} descriptorsFor=${bytes}B must be < 15800B`);
  }
});

test("ui_open_preview SSE broadcast delivers only to Owner clients and blocks peer streams", async (t) => {
  const { createUiRouter } = await import("../../src/ui/api.js");
  const http = await import("node:http");
  const { PassThrough } = await import("node:stream");

  const secret = "test-owner-secret-9876543210";
  const cfg = createRuntimeConfig({ env: { SECRET_KEY: secret, CONNECTION_MODE: "tunnel" } });
  const auth = createAuthService({ config: cfg });
  const router = createUiRouter({ config: cfg, auth, audit: { async record() {} } });
  t.after(() => router.close?.());

  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, "http://127.0.0.1");
    void router.handle(req, res, u).then((handled) => {
      if (!handled) { res.writeHead(404); res.end(); }
    });
  });
  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  t.after(() => srv.close());
  const port = srv.address().port;

  // Login as Owner to get session token
  const origin = `http://127.0.0.1:${port}`;
  const loginRes = await fetch(`${origin}/api/ui/login`, {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify({ key: secret }),
  });
  const loginBody = await loginRes.json();
  assert.equal(loginBody.ok, true);

  // Connect Owner SSE stream
  const ownerChunks = [];
  const ownerReq = http.get(`http://127.0.0.1:${port}/api/ui/stream?clientId=owner_1`, {
    headers: { authorization: `Bearer ${loginBody.token}` },
  });
  const ownerRes = await new Promise((resolve) => ownerReq.on("response", resolve));
  ownerRes.setEncoding("utf8");
  ownerRes.on("data", (chunk) => ownerChunks.push(chunk));
  t.after(() => { try { ownerRes.destroy(); } catch {} });

  // Attach non-owner peer stream
  const peerChunks = [];
  const peerStream = new PassThrough();
  peerStream.on("data", (buf) => peerChunks.push(buf.toString("utf8")));
  router.attachPeerWsStream(peerStream, new URL("/api/ui/ws?clientId=peer_1", "http://localhost"));
  t.after(() => { try { peerStream.end(); } catch {} });

  await new Promise((r) => setTimeout(r, 80));
  router.broadcastEvent({
    type: "ui_open_preview",
    ownerOnly: true,
    kind: "url",
    url: "https://x.com/home",
    sessionId: "sess-1",
  });
  await new Promise((r) => setTimeout(r, 80));

  const ownerText = ownerChunks.join("");
  const peerText = peerChunks.join("");
  assert.match(ownerText, /"type":"ui_open_preview"/);
  assert.match(ownerText, /"url":"https:\/\/x\.com\/home"/);
  assert.doesNotMatch(ownerText, /"ownerOnly"/);
  assert.doesNotMatch(peerText, /ui_open_preview/);
});

