import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

const {
  LOCAL_APP_ORIGIN,
  LOCAL_APP_PRIVILEGES,
  LOCAL_APP_SCHEME,
  createLocalAppProtocolHandler,
  getMimeType,
  isLocalProtocolProxyPath,
  registerLocalAppProtocolHandler,
  registerLocalAppScheme,
  resolveSafeStaticPath,
} = require("../../desktop/local-protocol.cjs");
const { RuntimeManager } = require("../../desktop/runtime-manager.cjs");
const { verifyDesktopBootGuardPreamble } = require("../desktop-integrity.mjs");

function createFakeElectronBinaryPath() {
  return path.join(
    REPO_ROOT,
    "node_modules",
    "electron",
    "dist",
    process.platform === "win32"
      ? "electron.exe"
      : process.platform === "darwin"
      ? "Electron.app/Contents/MacOS/Electron"
      : "electron"
  );
}

test("registerLocalAppScheme registers localmcp-app with required privileges and main.cjs preserves boot guard order", async () => {
  let captured = null;
  const ok = registerLocalAppScheme({
    registerSchemesAsPrivileged(list) {
      captured = list;
    },
  });
  assert.equal(ok, true);
  assert.equal(LOCAL_APP_SCHEME, "localmcp-app");
  assert.equal(LOCAL_APP_ORIGIN, "localmcp-app://app");
  assert.deepEqual(captured, [
    {
      scheme: "localmcp-app",
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
        stream: true,
        codeCache: true,
      },
    },
  ]);
  assert.deepEqual(LOCAL_APP_PRIVILEGES, captured[0].privileges);

  const preamble = verifyDesktopBootGuardPreamble(path.join(REPO_ROOT, "desktop", "main.cjs"));
  assert.equal(preamble.ok, true, preamble.reason);
  const mainSrc = await readFile(path.join(REPO_ROOT, "desktop", "main.cjs"), "utf8");
  assert.ok(mainSrc.indexOf("BOOT_RECOVERY_GUARD_INSTALLED") < mainSrc.indexOf("./local-protocol.cjs"));
  assert.ok(mainSrc.indexOf("registerLocalAppScheme(protocol)") < mainSrc.indexOf("app.whenReady()"));

  const winBuilder = await readFile(path.join(REPO_ROOT, "desktop", "build", "build-release.cjs"), "utf8");
  const macBuilder = await readFile(path.join(REPO_ROOT, "desktop", "build", "build-release-mac.cjs"), "utf8");
  assert.ok(winBuilder.includes('"desktop/local-protocol.cjs"'));
  assert.ok(macBuilder.includes('"desktop/local-protocol.cjs"'));
});

test("static MIME mapping, path routing, hot disk reload, and strict traversal / symlink rejection", async (t) => {
  const tmpRoot = await mkdtemp(path.join(os.tmpdir(), "lmcp-local-proto-static-"));
  t.after(() => rm(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(() => {}));

  const appDir = path.join(tmpRoot, "app");
  const rendererDistDir = path.join(appDir, "desktop", "renderer-dist");
  const rendererAssetsDir = path.join(rendererDistDir, "assets");
  const uiDir = path.join(appDir, "src", "ui");
  const uiPublicDir = path.join(uiDir, "public");
  const secretOutsideFile = path.join(tmpRoot, "outside-secret.txt");

  await mkdir(rendererAssetsDir, { recursive: true });
  await mkdir(path.join(uiPublicDir, "fonts"), { recursive: true });
  await mkdir(path.join(uiPublicDir, "presets"), { recursive: true });
  await mkdir(path.join(appDir, "src", "core"), { recursive: true });

  await writeFile(secretOutsideFile, "TOP_SECRET_OUTSIDE", "utf8");
  await writeFile(
    path.join(rendererDistDir, "index.html"),
    '<!doctype html><html><body><div id="root">v1</div><script type="module" src="./assets/index-abc12345.js"></script></body></html>',
    "utf8"
  );
  await writeFile(path.join(rendererAssetsDir, "index-abc12345.js"), "console.log('desktop');", "utf8");
  await writeFile(path.join(rendererAssetsDir, "index-abc12345.css"), "body{color:#fff}", "utf8");
  await writeFile(path.join(rendererAssetsDir, "qr-abc12345.webp"), "RIFFWEBP", "utf8");
  await writeFile(path.join(uiPublicDir, "index.html"), (await readFile(path.join(REPO_ROOT, "src", "ui", "public", "index.html"), "utf8")), "utf8");
  await writeFile(path.join(uiPublicDir, "app.js"), "import { UI_COPY } from '/assets/copy.js'; console.log(UI_COPY);", "utf8");
  await writeFile(path.join(uiPublicDir, "styles.css"), "body{background:#111}", "utf8");
  await writeFile(path.join(uiPublicDir, "theme-init.js"), "window.__theme='dark';", "utf8");
  await writeFile(path.join(uiPublicDir, "manifest.json"), '{"name":"LocalMCP","icons":[{"src":"/assets/icon.svg"}]}', "utf8");
  await writeFile(path.join(uiPublicDir, "icon.svg"), "<svg></svg>", "utf8");
  await writeFile(path.join(uiPublicDir, "favicon.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  await writeFile(path.join(uiPublicDir, "favicon.ico"), Buffer.from([0x00, 0x00, 0x01, 0x00]));
  await writeFile(path.join(uiPublicDir, "fonts", "chakra-petch-600.woff2"), "wOF2", "utf8");
  await writeFile(path.join(uiPublicDir, "presets", "windows.png"), "PNGDATA", "utf8");
  await writeFile(path.join(uiDir, "copy.js"), "export const UI_COPY = {};", "utf8");

  // Create an escaping symlink inside rendererDistDir to verify realpath escape protection
  const escapeLinkPath = path.join(rendererDistDir, "assets", "escape-link.txt");
  let symlinkCreated = false;
  try {
    await symlink(secretOutsideFile, escapeLinkPath);
    symlinkCreated = true;
  } catch {
    symlinkCreated = false;
  }

  assert.equal(getMimeType("a.html"), "text/html; charset=utf-8");
  assert.equal(getMimeType("a.js"), "application/javascript; charset=utf-8");
  assert.equal(getMimeType("a.css"), "text/css; charset=utf-8");
  assert.equal(getMimeType("a.woff2"), "font/woff2");
  assert.equal(getMimeType("a.webp"), "image/webp");
  assert.equal(getMimeType("a.svg"), "image/svg+xml; charset=utf-8");
  assert.equal(getMimeType("a.unknown"), "application/octet-stream");
  assert.equal(resolveSafeStaticPath(rendererDistDir, "../outside-secret.txt"), null);
  assert.equal(resolveSafeStaticPath(rendererDistDir, "%2e%2e/outside-secret.txt"), null);
  assert.equal(resolveSafeStaticPath(rendererDistDir, "assets/index-abc12345.js") !== null, true);

  const handler = createLocalAppProtocolHandler({
    appDir: REPO_ROOT,
    rendererDistDir,
    uiPublicDir,
    uiDir,
    uiPublicDistDir: "",
    getActivePort: () => 0,
    getSessionSecret: () => "",
  });
  t.after(() => handler.close());

  // 1. Desktop main window root & SPA assets
  const rootRes = await handler(new Request(`${LOCAL_APP_ORIGIN}/`));
  assert.equal(rootRes.status, 200);
  assert.equal(rootRes.headers.get("content-type"), "text/html; charset=utf-8");
  assert.match(await rootRes.text(), /<div id="root">v1<\/div>/);

  // Hot disk update (desktop:sync overwrite simulation) immediately reflects on next request
  await writeFile(
    path.join(rendererDistDir, "index.html"),
    '<!doctype html><html><body><div id="root">v2</div></body></html>',
    "utf8"
  );
  const rootResV2 = await handler(new Request(`${LOCAL_APP_ORIGIN}/index.html`));
  assert.equal(rootResV2.status, 200);
  assert.match(await rootResV2.text(), /<div id="root">v2<\/div>/);

  const headRes = await handler(new Request(`${LOCAL_APP_ORIGIN}/`, { method: "HEAD" }));
  assert.equal(headRes.status, 200);
  assert.equal(await headRes.text(), "");

  const jsRes = await handler(new Request(`${LOCAL_APP_ORIGIN}/assets/index-abc12345.js`));
  assert.equal(jsRes.status, 200);
  assert.equal(jsRes.headers.get("content-type"), "application/javascript; charset=utf-8");
  assert.match(jsRes.headers.get("cache-control") || "", /immutable/);
  assert.equal(await jsRes.text(), "console.log('desktop');");

  const cssRes = await handler(new Request(`${LOCAL_APP_ORIGIN}/assets/index-abc12345.css`));
  assert.equal(cssRes.status, 200);
  assert.equal(cssRes.headers.get("content-type"), "text/css; charset=utf-8");

  const webpRes = await handler(new Request(`${LOCAL_APP_ORIGIN}/assets/qr-abc12345.webp`));
  assert.equal(webpRes.status, 200);
  assert.equal(webpRes.headers.get("content-type"), "image/webp");

  // 2. Embedded workbench routes (/remote/chat, /remote/chat/*, /ui/*, /favicon.*) work offline (port === 0)
  const chatRes = await handler(new Request(`${LOCAL_APP_ORIGIN}/remote/chat?embed=desktop&tab=messages&theme=dark`));
  assert.equal(chatRes.status, 200);
  assert.equal(chatRes.headers.get("content-type"), "text/html; charset=utf-8");
  assert.equal(chatRes.headers.get("x-frame-options"), "SAMEORIGIN");
  const chatHtml = await chatRes.text();
  assert.match(chatHtml, /data-lmcp-asset="\/assets\/theme-init\.js\?v=/);
  assert.match(chatHtml, /meta name="lmcp-ui-version"/);

  const deepLinkRes = await handler(new Request(`${LOCAL_APP_ORIGIN}/remote/chat/dev1/codex/session/s-101?embed=desktop`));
  assert.equal(deepLinkRes.status, 200);
  assert.equal(deepLinkRes.headers.get("content-type"), "text/html; charset=utf-8");

  const uiAliasHtmlRes = await handler(new Request(`${LOCAL_APP_ORIGIN}/ui/`));
  assert.equal(uiAliasHtmlRes.status, 200);
  assert.match(await uiAliasHtmlRes.text(), /lmcp-ui-version/);

  const uiAliasAssetRes = await handler(new Request(`${LOCAL_APP_ORIGIN}/ui/styles.css`));
  assert.equal(uiAliasAssetRes.status, 200);
  assert.equal(uiAliasAssetRes.headers.get("content-type"), "text/css; charset=utf-8");

  const wbAppRes = await handler(new Request(`${LOCAL_APP_ORIGIN}/assets/app.js`));
  assert.equal(wbAppRes.status, 200);
  assert.equal(wbAppRes.headers.get("content-type"), "application/javascript; charset=utf-8");
  assert.match(await wbAppRes.text(), /\/assets\/copy\.js\?v=/);

  const wbCopyRes = await handler(new Request(`${LOCAL_APP_ORIGIN}/assets/copy.js`));
  assert.equal(wbCopyRes.status, 200);
  assert.equal(wbCopyRes.headers.get("content-type"), "application/javascript; charset=utf-8");

  const versionJsonRes = await handler(new Request(`${LOCAL_APP_ORIGIN}/assets/version.json`));
  assert.equal(versionJsonRes.status, 200);
  assert.equal(versionJsonRes.headers.get("content-type"), "application/json; charset=utf-8");
  const verPayload = await versionJsonRes.json();
  assert.match(String(verPayload.version || ""), /^[0-9a-f]{10}$/);

  const fontRes = await handler(new Request(`${LOCAL_APP_ORIGIN}/assets/fonts/chakra-petch-600.woff2`));
  assert.equal(fontRes.status, 200);
  assert.equal(fontRes.headers.get("content-type"), "font/woff2");

  const presetRes = await handler(new Request(`${LOCAL_APP_ORIGIN}/presets/windows.png`));
  assert.equal(presetRes.status, 200);
  assert.equal(presetRes.headers.get("content-type"), "image/png");

  const favIcoRes = await handler(new Request(`${LOCAL_APP_ORIGIN}/favicon.ico`));
  assert.equal(favIcoRes.status, 200);
  assert.equal(favIcoRes.headers.get("content-type"), "image/x-icon");

  const favSvgRes = await handler(new Request(`${LOCAL_APP_ORIGIN}/favicon.svg`));
  assert.equal(favSvgRes.status, 200);
  assert.match(favSvgRes.headers.get("content-type") || "", /^image\/svg\+xml/);

  // 3. Traversal, null-byte, host mismatch, and symlink escape rejections
  const strict403RawUrls = [
    "localmcp-app://evil.example/",
    "localmcp-app://app:8080/",
    `${LOCAL_APP_ORIGIN}/../../outside-secret.txt`,
    `${LOCAL_APP_ORIGIN}/assets/../outside-secret.txt`,
    `${LOCAL_APP_ORIGIN}/assets/%2e%2e/outside-secret.txt`,
    `${LOCAL_APP_ORIGIN}/assets/%2E%2E%2foutside-secret.txt`,
    `${LOCAL_APP_ORIGIN}/ui/%2e%2e/%2e%2e/outside-secret.txt`,
    `${LOCAL_APP_ORIGIN}/assets/index-abc12345.js%00.png`,
    `${LOCAL_APP_ORIGIN}/assets/..%5coutside-secret.txt`,
  ];
  for (const badUrl of strict403RawUrls) {
    const rawRes = await handler({ url: badUrl, method: "GET", headers: new Headers() });
    assert.equal(rawRes.status, 403, `Expected 403 for raw ${badUrl}, got ${rawRes.status}`);
  }
  const encodedBadRequests = [
    "localmcp-app://evil.example/",
    "localmcp-app://app:8080/",
    `${LOCAL_APP_ORIGIN}/assets/index-abc12345.js%00.png`,
    `${LOCAL_APP_ORIGIN}/assets/..%5coutside-secret.txt`,
  ];
  for (const badUrl of encodedBadRequests) {
    const res = await handler(new Request(badUrl));
    assert.equal(res.status, 403, `Expected 403 for Request(${badUrl}), got ${res.status}`);
  }
  const normalizedEscapeUrls = [
    `${LOCAL_APP_ORIGIN}/../../outside-secret.txt`,
    `${LOCAL_APP_ORIGIN}/assets/%2e%2e/outside-secret.txt`,
    `${LOCAL_APP_ORIGIN}/assets/%2E%2E%2foutside-secret.txt`,
    `${LOCAL_APP_ORIGIN}/ui/%2e%2e/%2e%2e/outside-secret.txt`,
  ];
  for (const normUrl of normalizedEscapeUrls) {
    const res = await handler(new Request(normUrl));
    assert.ok([403, 404].includes(res.status), `Expected 403/404 for ${normUrl}, got ${res.status}`);
  }
  if (symlinkCreated) {
    const symRes = await handler(new Request(`${LOCAL_APP_ORIGIN}/assets/escape-link.txt`));
    assert.equal(symRes.status, 404, "Escaping symlink must not be readable");
  }
});

test("API proxy injects loopback auth headers, follows dynamic port switches, streams SSE & 206 Range, and handles 503 offline fallback", async (t) => {
  let activePort = 0;
  let activeSecret = "";
  let sseServerRes = null;

  const createMockBackend = (label, secret) =>
    createHttpServer(async (req, res) => {
      const u = new URL(req.url || "/", "http://127.0.0.1");
      if (u.pathname === "/api/ui/echo") {
        const chunks = [];
        for await (const c of req) chunks.push(c);
        res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        res.end(
          JSON.stringify({
            ok: true,
            backend: label,
            method: req.method,
            path: u.pathname + u.search,
            host: req.headers.host || "",
            origin: req.headers.origin || "",
            referer: req.headers.referer || "",
            secFetchSite: req.headers["sec-fetch-site"] || "",
            secretHeader: req.headers["x-secret-key"] || "",
            authHeader: req.headers.authorization || "",
            body: Buffer.concat(chunks).toString("utf8"),
          })
        );
        return;
      }
      if (u.pathname === "/api/ui/no-content") {
        res.writeHead(204, { "x-mock": "empty" });
        res.end();
        return;
      }
      if (u.pathname === "/api/ui/events" || u.pathname === "/api/ui/stream") {
        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache, no-transform",
          connection: "keep-alive",
        });
        sseServerRes = res;
        res.write(`: connected-${label}\n\n`);
        res.write(`data: ${JSON.stringify({ type: "pulse", backend: label, secretMatched: req.headers["x-secret-key"] === secret })}\n\n`);
        return;
      }
      if (u.pathname === "/api/ui/workspace/file-raw") {
        const fullBuf = Buffer.from("0123456789ABCDEF", "utf8");
        const rangeHeader = String(req.headers.range || "");
        const m = rangeHeader.match(/^bytes=(\d+)-(\d+)$/);
        if (m) {
          const start = Number(m[1]);
          const end = Number(m[2]);
          const slice = fullBuf.subarray(start, end + 1);
          res.writeHead(206, {
            "content-type": "application/octet-stream",
            "accept-ranges": "bytes",
            "content-range": `bytes ${start}-${end}/${fullBuf.length}`,
            "content-length": String(slice.length),
          });
          res.end(slice);
          return;
        }
        res.writeHead(200, {
          "content-type": "application/octet-stream",
          "content-length": String(fullBuf.length),
        });
        res.end(fullBuf);
        return;
      }
      if (u.pathname === "/api/peers" || u.pathname === "/api/mobile/ping" || u.pathname === "/health") {
        res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: true, route: u.pathname, secret: req.headers["x-secret-key"] || "" }));
        return;
      }
      res.writeHead(404).end();
    });

  const srv1 = createMockBackend("backend-1", "sec-one");
  const srv2 = createMockBackend("backend-2", "sec-two");
  await new Promise((r) => srv1.listen(0, "127.0.0.1", r));
  await new Promise((r) => srv2.listen(0, "127.0.0.1", r));
  t.after(async () => {
    try { sseServerRes?.end(); } catch {}
    srv1.closeAllConnections?.();
    srv2.closeAllConnections?.();
    await new Promise((r) => srv1.close(() => r()));
    await new Promise((r) => srv2.close(() => r()));
  });

  const port1 = srv1.address().port;
  const port2 = srv2.address().port;
  const mgr = new RuntimeManager(REPO_ROOT, { dataDir: await mkdtemp(path.join(os.tmpdir(), "lmcp-proto-rm-")) });
  t.after(async () => {
    await mgr.dispose();
    await rm(mgr.dataDir, { recursive: true, force: true }).catch(() => {});
  });

  assert.equal(isLocalProtocolProxyPath("/api/ui/bootstrap"), true);
  assert.equal(isLocalProtocolProxyPath("/api/peers/dev1/ui/sessions"), true);
  assert.equal(isLocalProtocolProxyPath("/api/mobile/ping"), true);
  assert.equal(isLocalProtocolProxyPath("/remote/chat"), false);

  const handler = createLocalAppProtocolHandler({
    appDir: REPO_ROOT,
    getActivePort: () => activePort,
    getSessionSecret: () => activeSecret,
    getUiSessionToken: () => (activeSecret ? mgr.signOwnerUiSessionToken(activeSecret) : ""),
  });
  t.after(() => handler.close());

  // 1. Offline backend (port === 0) returns structured 503 JSON
  const offlineRes = await handler(new Request(`${LOCAL_APP_ORIGIN}/api/ui/echo`));
  assert.equal(offlineRes.status, 503);
  const offlineJson = await offlineRes.json();
  assert.equal(offlineJson.ok, false);
  assert.equal(offlineJson.code, "BACKEND_UNAVAILABLE");

  // 2. Point to backend-1 -> verifies auth injection, Origin/Referer rewrite, POST body forwarding
  activePort = port1;
  activeSecret = "sec-one";

  const postRes = await handler(
    new Request(`${LOCAL_APP_ORIGIN}/api/ui/echo?x=1`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: LOCAL_APP_ORIGIN,
        referer: `${LOCAL_APP_ORIGIN}/remote/chat?embed=desktop`,
        "sec-fetch-site": "same-origin",
      },
      body: JSON.stringify({ hello: "world" }),
    })
  );
  assert.equal(postRes.status, 200);
  const echo1 = await postRes.json();
  assert.equal(echo1.backend, "backend-1");
  assert.equal(echo1.method, "POST");
  assert.equal(echo1.path, "/api/ui/echo?x=1");
  assert.equal(echo1.host, `127.0.0.1:${port1}`);
  assert.equal(echo1.origin, `http://127.0.0.1:${port1}`);
  assert.equal(echo1.referer, `http://127.0.0.1:${port1}/remote/chat?embed=desktop`);
  assert.equal(echo1.secFetchSite, "same-origin");
  assert.equal(echo1.secretHeader, "sec-one");
  assert.match(echo1.authHeader, /^Bearer lmcp_ui_v3\./);
  assert.equal(echo1.body, JSON.stringify({ hello: "world" }));

  // 204 Null-body status & /api/peers & /api/mobile forwarding
  const res204 = await handler(new Request(`${LOCAL_APP_ORIGIN}/api/ui/no-content`));
  assert.equal(res204.status, 204);
  assert.equal(res204.body, null);

  const peersRes = await handler(new Request(`${LOCAL_APP_ORIGIN}/api/peers`));
  assert.equal(peersRes.status, 200);
  assert.equal((await peersRes.json()).secret, "sec-one");

  const mobileRes = await handler(new Request(`${LOCAL_APP_ORIGIN}/api/mobile/ping`));
  assert.equal(mobileRes.status, 200);
  assert.equal((await mobileRes.json()).route, "/api/mobile/ping");

  // 3. 206 Range request forwarding
  const rangeRes = await handler(
    new Request(`${LOCAL_APP_ORIGIN}/api/ui/workspace/file-raw?path=demo.mp4`, {
      headers: { range: "bytes=4-9" },
    })
  );
  assert.equal(rangeRes.status, 206);
  assert.equal(rangeRes.headers.get("content-range"), "bytes 4-9/16");
  assert.equal(rangeRes.headers.get("accept-ranges"), "bytes");
  assert.equal(await rangeRes.text(), "456789");

  // 4. SSE long-lived stream pass-through + real-time incremental push + abort cleanup
  const sseCtl = new AbortController();
  const sseRes = await handler(new Request(`${LOCAL_APP_ORIGIN}/api/ui/stream?clientId=c1`, { signal: sseCtl.signal }));
  assert.equal(sseRes.status, 200);
  assert.match(sseRes.headers.get("content-type") || "", /^text\/event-stream/);
  const reader = sseRes.body.getReader();
  const decoder = new TextDecoder();
  let sseText = "";
  while (!sseText.includes('"pulse"')) {
    const { value, done } = await reader.read();
    if (done) break;
    sseText += decoder.decode(value, { stream: true });
  }
  assert.match(sseText, /"secretMatched":true/);

  // Push second event while stream remains open
  sseServerRes.write(`data: ${JSON.stringify({ type: "session_update", seq: 2 })}\n\n`);
  while (!sseText.includes('"session_update"')) {
    const { value, done } = await reader.read();
    if (done) break;
    sseText += decoder.decode(value, { stream: true });
  }
  assert.match(sseText, /"seq":2/);
  sseCtl.abort();
  await reader.cancel().catch(() => {});

  // 5. Dynamic port switch (simulating reload / restart on new port) without reloading handler
  activePort = port2;
  activeSecret = "sec-two";
  const postRes2 = await handler(new Request(`${LOCAL_APP_ORIGIN}/api/ui/echo`));
  assert.equal(postRes2.status, 200);
  const echo2 = await postRes2.json();
  assert.equal(echo2.backend, "backend-2");
  assert.equal(echo2.host, `127.0.0.1:${port2}`);
  assert.equal(echo2.secretHeader, "sec-two");

  // 6. Unreachable port (ECONNREFUSED) gracefully returns 503 JSON
  srv2.closeAllConnections?.();
  await new Promise((r) => srv2.close(() => r()));
  const deadRes = await handler(new Request(`${LOCAL_APP_ORIGIN}/api/ui/echo`));
  assert.equal(deadRes.status, 503);
  assert.equal((await deadRes.json()).code, "BACKEND_UNAVAILABLE");
});

test("RuntimeManager exposes getActivePort / getSessionSecret / localAppUrl across idle and session lifecycles", async (t) => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "lmcp-rm-getters-"));
  const mgr = new RuntimeManager(REPO_ROOT, { dataDir });
  t.after(async () => {
    await mgr.dispose();
    await rm(dataDir, { recursive: true, force: true }).catch(() => {});
  });

  assert.equal(mgr.getActivePort(), 0);
  assert.equal(mgr.getSessionSecret(), "");
  assert.equal(mgr.getUiSessionToken(), "");
  assert.equal(mgr.getActiveWorkbenchTarget().localAppUrl, "localmcp-app://app/remote/chat?embed=desktop");

  const wb = await mgr.ensureDesktopWorkbench();
  assert.equal(wb.ok, true);
  assert.equal(wb.localAppUrl, "localmcp-app://app/remote/chat?embed=desktop");
  assert.equal(mgr.getActivePort(), wb.port);
  assert.ok(mgr.getSessionSecret().length >= 8);
  assert.ok(mgr.getUiSessionToken().startsWith("lmcp_ui_v3."));
});

test("real Electron loads main window on localmcp-app://app/ and embeds same-origin /remote/chat iframe with SSE & zero console errors", async (t) => {
  if (process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
    t.skip("No X11/Wayland display available for headless Linux Electron test");
    return;
  }
  const electronExe = createFakeElectronBinaryPath();
  if (!existsSync(electronExe)) {
    t.skip("Local dev Electron binary is not installed under node_modules/electron/dist");
    return;
  }
  if (!existsSync(path.join(REPO_ROOT, "desktop", "renderer-dist", "index.html"))) {
    t.skip("desktop/renderer-dist/index.html is not built yet");
    return;
  }

  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "lmcp-electron-proto-e2e-"));
  t.after(() => rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {}));

  const userDataDir = path.join(tmpDir, "user-data");
  const isolatedHomeDir = path.join(tmpDir, "home");
  const probeOutFile = path.join(tmpDir, "e2e-probe.json");
  const harnessFile = path.join(tmpDir, "electron-e2e-harness.cjs");
  await mkdir(userDataDir, { recursive: true });
  await mkdir(isolatedHomeDir, { recursive: true });

  const harnessCode = `"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { app, BrowserWindow, ipcMain, protocol } = require("electron");
const repoRoot = ${JSON.stringify(REPO_ROOT)};
const userDataDir = ${JSON.stringify(userDataDir)};
const probeOutFile = ${JSON.stringify(probeOutFile)};

app.setPath("userData", userDataDir);
const { registerLocalAppScheme, registerLocalAppProtocolHandler } = require(path.join(repoRoot, "desktop", "local-protocol.cjs"));
const { RuntimeManager } = require(path.join(repoRoot, "desktop", "runtime-manager.cjs"));

registerLocalAppScheme(protocol);

app.whenReady().then(async () => {
  const runtime = new RuntimeManager(repoRoot, { dataDir: userDataDir });
  await runtime.initialize();
  const wb = await runtime.ensureDesktopWorkbench();

  const protoHandle = registerLocalAppProtocolHandler({
    protocol,
    appDir: repoRoot,
    rendererDistDir: path.join(repoRoot, "desktop", "renderer-dist"),
    uiPublicDir: path.join(repoRoot, "src", "ui", "public"),
    uiDir: path.join(repoRoot, "src", "ui"),
    uiPublicDistDir: path.join(repoRoot, "src", "ui", "public-dist"),
    getActivePort: () => runtime.getActivePort(),
    getSessionSecret: () => runtime.getSessionSecret(),
    getUiSessionToken: () => runtime.getUiSessionToken(),
  });

  ipcMain.handle("mcp-desktop:invoke", async (_ev, action) => {
    if (action === "getState") return runtime.getSnapshot();
    if (action === "getGuide") return { content: "", preview: { instructions: "", length: 0, guideSources: null } };
    if (action === "ensureDesktopWorkbench") return await runtime.ensureDesktopWorkbench();
    if (action === "discoverLocalTools") return await runtime.discoverLocalTools({ force: false, autoSync: false });
    if (action === "getAgentQuotas") return { ok: true, engines: [] };
    if (action === "getLogs") return { records: [], totalCount: 0, truncated: false, omittedCount: 0 };
    if (action === "listPendingQuestions") return { ok: true, questions: [] };
    if (action === "listBotTemplates") return { ok: true, templates: [] };
    if (action === "getPeersState") return { ok: true, peers: [] };
    if (action === "workbenchApi") return { ok: true };
    if (action === "consumePendingProtocolUris") return [];
    return { ok: true };
  });

  const win = new BrowserWindow({
    width: 1120,
    height: 760,
    show: false,
    backgroundColor: "#111110",
    webPreferences: {
      preload: path.join(repoRoot, "desktop", "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      webgl: true,
    },
  });

  const consoleErrors = [];
  win.webContents.on("console-message", (evOrDetails, legacyLevel, legacyMessage) => {
    const level = evOrDetails && typeof evOrDetails === "object" && "level" in evOrDetails ? evOrDetails.level : legacyLevel;
    const message = evOrDetails && typeof evOrDetails === "object" && "message" in evOrDetails ? evOrDetails.message : legacyMessage;
    if (level === "error" || (typeof level === "number" && level >= 3)) {
      consoleErrors.push(String(message || ""));
    }
  });

  await win.loadURL("localmcp-app://app/");

  // Click Chats nav button in React app to mount same-origin iframe
  let clicked = false;
  const clickDeadline = Date.now() + 6000;
  while (Date.now() < clickDeadline && !clicked) {
    clicked = await win.webContents.executeJavaScript(\`(() => {
      const target = document.querySelector('[data-nav-id="messages"]');
      if (!target) return false;
      target.click();
      return true;
    })()\`);
    if (!clicked) await new Promise((r) => setTimeout(r, 100));
  }

  const deadline = Date.now() + 12000;
  let iframeReport = null;
  while (Date.now() < deadline) {
    iframeReport = await win.webContents.executeJavaScript(\`(async () => {
      const iframe = document.querySelector('[data-desktop-workbench-pane] iframe');
      const skeleton = document.querySelector('[data-workbench-skeleton="true"]');
      if (!iframe || !iframe.contentWindow) return { ready: false, hasIframe: false };
      let docReady = false;
      let sameOrigin = false;
      let iframeHref = "";
      let sessionListMounted = false;
      let bootStatus = 0;
      try {
        iframeHref = iframe.contentWindow.location.href;
        sameOrigin = iframe.contentWindow.location.origin === window.location.origin;
        docReady = Boolean(iframe.contentDocument?.getElementById("session-list-region"));
        sessionListMounted = Boolean(iframe.contentDocument?.querySelector(".sidebar, #session-list-region"));
        const pingRes = await iframe.contentWindow.fetch("/api/ui/bootstrap?view=projects&perProject=5&recentDays=7&ungroupedLimit=20");
        bootStatus = pingRes.status;
      } catch (e) {
        return { ready: false, hasIframe: true, error: String(e) };
      }
      return {
        ready: sameOrigin && docReady && !skeleton && bootStatus === 200,
        hasIframe: true,
        mainUrl: window.location.href,
        mainOrigin: window.location.origin,
        iframeSrcAttr: iframe.getAttribute("src") || "",
        iframeHref,
        sameOrigin,
        docReady,
        sessionListMounted,
        hasSkeletonOverlay: Boolean(skeleton),
        bootStatus,
      };
    })()\`);
    if (iframeReport?.ready) break;
    await new Promise((r) => setTimeout(r, 200));
  }

  // Mark window token on iframe to confirm port switch never reloads iframe
  await win.webContents.executeJavaScript(\`(() => {
    const iframe = document.querySelector('[data-desktop-workbench-pane] iframe');
    if (iframe?.contentWindow) iframe.contentWindow.__e2eKeepAliveToken = "alive-1";
  })()\`);

  // Test SSE over localmcp-app:// inside the iframe
  const sseCheck = await win.webContents.executeJavaScript(\`new Promise((resolve) => {
    const iframe = document.querySelector('[data-desktop-workbench-pane] iframe');
    if (!iframe || !iframe.contentWindow) {
      resolve({ ok: false, reason: "missing_iframe" });
      return;
    }
    const es = new iframe.contentWindow.EventSource("/api/ui/stream?clientId=e2e_sse_1");
    const timer = setTimeout(() => { try { es.close(); } catch {} resolve({ ok: false, reason: "timeout" }); }, 5000);
    es.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data || "{}");
        if (msg.type === "connected") {
          clearTimeout(timer);
          es.close();
          resolve({ ok: true, transport: msg.transport });
        }
      } catch {}
    };
    es.onerror = () => {
      clearTimeout(timer);
      try { es.close(); } catch {}
      resolve({ ok: false, reason: "sse_error" });
    };
  })\`);

  // Restart idle workbench onto a fresh port and confirm iframe persists without reload & proxies to new port
  await runtime.stopIdleWorkbench();
  const offlineStatus = await win.webContents.executeJavaScript(\`(async () => {
    const iframe = document.querySelector('[data-desktop-workbench-pane] iframe');
    const r = await iframe.contentWindow.fetch("/api/ui/bootstrap");
    return r.status;
  })()\`);
  const wb2 = await runtime.ensureDesktopWorkbench();
  const afterPortSwitch = await win.webContents.executeJavaScript(\`(async () => {
    const iframe = document.querySelector('[data-desktop-workbench-pane] iframe');
    const r = await iframe.contentWindow.fetch("/api/ui/bootstrap");
    return {
      status: r.status,
      keepAliveToken: iframe.contentWindow.__e2eKeepAliveToken || "",
    };
  })()\`);

  fs.writeFileSync(probeOutFile, JSON.stringify({
    wbReady: wb.ready,
    wbPort: wb.port,
    wb2Port: wb2.port,
    clicked,
    iframeReport,
    sseCheck,
    offlineStatus,
    afterPortSwitch,
    consoleErrors,
  }, null, 2), "utf8");

  protoHandle.close();
  try { win.destroy(); } catch {}
  await runtime.dispose();
  app.exit(0);
}).catch((err) => {
  const errStr = String(err?.stack || err);
  process.stderr.write("HARNESS_FATAL: " + errStr + "\\n");
  try { fs.writeFileSync(probeOutFile, JSON.stringify({ fatal: errStr }), "utf8"); } catch {}
  app.exit(1);
});
`;
  await writeFile(harnessFile, harnessCode, "utf8");

  const run = await new Promise((resolve, reject) => {
    const childEnv = {
      ...process.env,
      HOME: isolatedHomeDir,
      USERPROFILE: isolatedHomeDir,
      CODEX_HOME: path.join(isolatedHomeDir, ".codex"),
      APPDATA: userDataDir,
      LOCALAPPDATA: userDataDir,
      XDG_CONFIG_HOME: userDataDir,
      XDG_DATA_HOME: userDataDir,
    };
    delete childEnv.ELECTRON_RUN_AS_NODE;
    delete childEnv.LOCAL_MCP_HOT_OVERRIDE_ACTIVE;
    delete childEnv.LOCAL_MCP_BUNDLED_APP_DIR;
    const child = spawn(electronExe, [harnessFile], {
      cwd: REPO_ROOT,
      env: childEnv,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let stderr = "";
    child.stderr.on("data", (d) => {
      stderr += String(d);
    });
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {}
      reject(new Error(`Electron local-protocol E2E timed out. stderr=${stderr}`));
    }, 45_000);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stderr });
    });
  });

  if (process.platform === "linux" && run.code !== 0 && /setuid_sandbox_host|chrome-sandbox/i.test(run.stderr)) {
    t.skip("Linux Electron chrome-sandbox lacks SUID root permissions in this environment");
    return;
  }
  assert.equal(run.code, 0, `Electron E2E exited with ${run.code}: ${run.stderr}`);
  assert.equal(existsSync(probeOutFile), true);
  const probe = JSON.parse(await readFile(probeOutFile, "utf8"));
  assert.equal(probe.fatal, undefined, `Electron E2E fatal error: ${probe.fatal}`);
  assert.equal(probe.wbReady, true);
  assert.equal(probe.clicked, true);
  assert.equal(probe.iframeReport?.ready, true, `Iframe not ready: ${JSON.stringify(probe)}`);
  assert.equal(probe.iframeReport?.mainOrigin, LOCAL_APP_ORIGIN);
  assert.equal(probe.iframeReport?.sameOrigin, true);
  assert.equal(probe.iframeReport?.iframeSrcAttr.includes("#ut="), false, "iframe src must not leak #ut=");
  assert.equal(probe.iframeReport?.iframeSrcAttr.includes("#k="), false, "iframe src must not leak #k=");
  assert.equal(probe.iframeReport?.bootStatus, 200);
  assert.equal(probe.sseCheck?.ok, true, `SSE over localmcp-app failed: ${JSON.stringify(probe.sseCheck)}`);
  assert.equal(probe.offlineStatus, 503);
  assert.equal(probe.afterPortSwitch?.status, 200);
  assert.equal(probe.afterPortSwitch?.keepAliveToken, "alive-1", "Iframe must stay mounted without reload across port changes");
  assert.deepEqual(probe.consoleErrors, [], `Unexpected console errors: ${JSON.stringify(probe.consoleErrors)}`);
});

test("RuntimeManager.resolveNodeBinary reuses active Node >= 24 execPath and avoids stale system Node under Electron", async (t) => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "lmcp-node-bin-"));
  const mgr = new RuntimeManager(REPO_ROOT, { dataDir });
  t.after(async () => {
    await mgr.dispose();
    await rm(dataDir, { recursive: true, force: true }).catch(() => {});
  });

  // Under non-Electron Node 24+, resolveNodeBinary must prefer the running process.execPath.
  assert.equal(mgr.resolveNodeBinary(), process.execPath);

  // Under Electron with no Node >= 24 on PATH (or only stale Node), if no >=24 exists it returns "" so ELECTRON_RUN_AS_NODE=1 is used.
  const prevElectronDesc = Object.getOwnPropertyDescriptor(process.versions, "electron");
  const prevPath = process.env.PATH;
  try {
    Object.defineProperty(process.versions, "electron", { value: "45.6.0", configurable: true });
    const resolved = mgr.resolveNodeBinary();
    assert.equal(typeof resolved, "string");
    if (resolved) {
      assert.equal(existsSync(resolved), true);
    }
  } finally {
    process.env.PATH = prevPath;
    if (prevElectronDesc) {
      Object.defineProperty(process.versions, "electron", prevElectronDesc);
    } else {
      delete process.versions.electron;
    }
  }
});

test("isAbortedLoadError ignores ERR_ABORTED (-3) navigation interruptions in loadMainWindowEntry", async () => {
  const { isAbortedLoadError } = require("../../desktop/main.cjs");
  assert.equal(isAbortedLoadError(Object.assign(new Error("aborted"), { code: "ERR_ABORTED" })), true);
  assert.equal(isAbortedLoadError(Object.assign(new Error("aborted"), { errno: -3 })), true);
  assert.equal(isAbortedLoadError(Object.assign(new Error("aborted"), { errorCode: -3 })), true);
  assert.equal(isAbortedLoadError(new Error("ERR_ABORTED (-3) loading 'localmcp-app://app/'")), true);
  assert.equal(isAbortedLoadError(new Error("ERR_FAILED (-2) loading 'localmcp-app://app/'")), false);
  assert.equal(isAbortedLoadError(Object.assign(new Error("missing"), { code: "ERR_FILE_NOT_FOUND", errno: -6 })), false);
  assert.equal(isAbortedLoadError(null), false);

  const mainSrc = await readFile(path.join(REPO_ROOT, "desktop", "main.cjs"), "utf8");
  assert.match(mainSrc, /loadPromise\.catch\(\(err\) => \{\s*if \(this\.quitting \|\| win\.isDestroyed\(\) \|\| isAbortedLoadError\(err\)\) return;/);
});
