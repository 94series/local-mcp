import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createHmac } from "node:crypto";

import { createAgentHub } from "../../src/agents/hub.js";
import { createAuditLogger } from "../../src/core/audit.js";
import { createAuthService } from "../../src/core/auth.js";
import { createRuntimeConfig } from "../../src/core/config.js";
import { createPeerStore } from "../../src/peers/store.js";
import { createUiRouter } from "../../src/ui/api.js";
import { isSafeInlinePreviewMime } from "../../src/ui/attachments.js";
import { skipOrFailPlaywright } from "./helpers/playwright-gate.js";

// Valid 2-second 64x64 VP8 WebM fixture (keyframes every 1s) generated via ffmpeg.
const TINY_WEBM_BASE64 =
  "GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAMuEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHWTbuMU6uEElTDZ1OsggEyTbuMU6uEHFO7a1OsggMG7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsCrXsYMPQkBNgIxMYXZmNjMuMS4xMDJXQYxMYXZmNjMuMS4xMDJEiYhAn0AAAAAAABZUrmvXrgEAAAAAAABO14EBc8WIHJbsyr/FOeycgQAitZyDdW5kiIEAhoVWX1ZQOIOBASPjg4QL68IA4JCwgUC6gUCagQJVsIRVuYEBVe6BAOwBAAAAAAAAAgAAElTDZ/pzc59jwIBnyJlFo4dFTkNPREVSRIeMTGF2ZjYzLjEuMTAyc3PVY8CLY8WIHJbsyr/FOexnyKBFo4dFTkNPREVSRIeTTGF2YzYzLjEuMTAyIGxpYnZweGfIoUWjiERVUkFUSU9ORIeTMDA6MDA6MDIuMDAwMDAwMDAwAB9DtnVBT+eBAKPEgQAAgJADAJ0BKkAAQAAARwiFhYiFhIgCAgJ1qgP4AgboQVwx0hMAVVgA/vzaBf/UbP1Gz9Rs/9Rs/+2h/Wh/Wh/0oACjloEAyADRAQABEBAAGAAYWC/0AAiOgACjloEBkADRAQABEBAAGAAYWC/0AAiOgACjloECWADRAQABEBAAGAAYWC/0AAiOgACjloEDIADRAQABEBAAGAAYWC/0AAiOgACjxIED6ICQAwCdASpAAEAAAEcIhYWIhYSIAgICdaoD+AIG6EFcMdITAFVYAP782gX/1Gz9Rs/UbP/UbP/tof1of1of9KAAo5aBBLAA0QEAARAQABgAGFgv9AAIjoAAo5aBBXgA0QEAARAQABgAGFgv9AAIjoAAo5aBBkAA0QEAARAQABgAGFgv9AAIjoAAo5aBBwgA0QEAARAQABgAGFgv9AAIjoAAHFO7a6O7j7OBALeK94EB8YIBsfCBA7uQs4ID6LeK94EB8YIBsfCBqQ==";

async function startVideoTestServer(t, { secret = "android-video-test-secret-2026" } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "lmcp-android-video-"));
  const home = path.join(dir, "home");
  const workspace = path.join(dir, "workspace");
  const attachmentsDir = path.join(dir, "attachments");
  mkdirSync(home, { recursive: true });
  mkdirSync(workspace, { recursive: true });
  mkdirSync(attachmentsDir, { recursive: true });

  const webmBytes = Buffer.from(TINY_WEBM_BASE64, "base64");
  const webmPath = path.join(workspace, "demo-clip.webm");
  const cjkMp4Path = path.join(workspace, "演示视频.mp4");
  const mp4Header = Buffer.from("00000018667479706d703432000000006d70343269736f6d", "hex");
  const mp4Bytes = Buffer.concat([mp4Header, Buffer.alloc(1024, 0x41)]);
  writeFileSync(webmPath, webmBytes);
  writeFileSync(cjkMp4Path, mp4Bytes);

  const config = createRuntimeConfig({
    cwd: workspace,
    env: {
      SECRET_KEY: secret,
      CONNECTION_MODE: "tunnel",
      MCP_SERVER_NAME: "Android-Video-Host",
      LOCAL_CONTROL_ROOTS: workspace,
    },
  });
  config.state.deviceId = "dev-android-video-1";
  const peerStore = createPeerStore({ stateDir: dir });
  const contactPeer = peerStore.upsertPeer({
    deviceId: "ext-contact-1",
    alias: "External Contact",
    contactType: "contact",
    permission: "readonly",
    peerToken: "lmcp_pt_ext_contact_tok_2026",
    endpoints: {},
  });
  const readonlyDevicePeer = peerStore.upsertPeer({
    deviceId: "peer-device-ro-1",
    alias: "Readonly Device",
    contactType: "device",
    permission: "readonly",
    peerToken: "lmcp_pt_peer_device_ro_tok_2026",
    endpoints: {},
  });
  const auth = createAuthService({ config, peerStore });
  const audit = createAuditLogger({ auditDir: config.state.auditDir });
  const hub = createAgentHub({
    baseDir: config.state.artifactDir,
    homeDir: home,
    defaultCwd: workspace,
    getAllowedRoots: () => config.state.allowedRoots,
    resolveAllowedCwd: async (c, opts = {}) =>
      config.resolveAllowedPath(c || workspace, { mustExist: opts.mustExist !== false }),
    audit: (entry) => audit.record(entry),
    providers: new Map(),
  });
  const uiRouter = createUiRouter({
    config,
    auth,
    audit,
    agentHub: hub,
    peerStore,
    homeDir: home,
    dbPath: path.join(dir, "ui.db"),
    imgCacheDir: path.join(dir, "img-cache"),
    attachmentsDir,
  });

  const rangeRequests = [];
  const srv = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (
      url.pathname === "/api/ui/workspace/file-raw" ||
      url.pathname === "/api/ui/attachments/file"
    ) {
      const origWriteHead = res.writeHead.bind(res);
      res.writeHead = (statusCode, ...rest) => {
        rangeRequests.push({
          method: req.method,
          pathname: url.pathname,
          range: req.headers.range || "",
          statusCode,
          hasTicket: url.searchParams.has("mt"),
          isDownload: url.searchParams.get("download") === "1",
        });
        return origWriteHead(statusCode, ...rest);
      };
    }
    const peerContext = auth.authenticatePeer?.(req, url) || null;
    const handled = await uiRouter.handle(req, res, url, { peerContext });
    if (!handled) res.writeHead(404).end("Not Found");
  });
  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    try {
      uiRouter.close();
    } catch {}
    srv.closeAllConnections?.();
    await new Promise((resolve) => srv.close(() => resolve()));
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {}
  });
  const port = srv.address().port;
  return {
    origin: `http://127.0.0.1:${port}`,
    secret,
    workspace,
    webmPath,
    webmBytes,
    cjkMp4Path,
    mp4Bytes,
    rangeRequests,
    contactPeer,
    readonlyDevicePeer,
  };
}

test("isSafeInlinePreviewMime allows safe video and audio formats while blocking SVG", () => {
  for (const mime of [
    "video/mp4",
    "video/webm",
    "video/quicktime",
    "video/ogg",
    "audio/mpeg",
    "audio/mp4",
    "audio/wav",
    "audio/ogg",
  ]) {
    assert.equal(isSafeInlinePreviewMime(mime), true, `Expected inline safe MIME: ${mime}`);
  }
  assert.equal(isSafeInlinePreviewMime("image/svg+xml"), false);
  assert.equal(isSafeInlinePreviewMime("text/html"), false);
});

test("media-ticket, CORS Range headers, and attachment Range/Content-Disposition work end-to-end", async (t) => {
  const { origin, secret, webmPath, webmBytes, cjkMp4Path, mp4Bytes } = await startVideoTestServer(t);
  const appShellOrigin = "https://appassets.androidplatform.net";

  // 1. CORS preflight allows Range / If-Range and exposes Accept-Ranges / Content-Range / Content-Disposition
  const preflight = await fetch(`${origin}/api/ui/workspace/file-raw`, {
    method: "OPTIONS",
    headers: {
      origin: appShellOrigin,
      "access-control-request-method": "GET",
      "access-control-request-headers": "authorization,range,if-range",
    },
  });
  assert.equal(preflight.status, 204);
  const allowHeaders = String(preflight.headers.get("access-control-allow-headers") || "").toLowerCase();
  const exposeHeaders = String(preflight.headers.get("access-control-expose-headers") || "").toLowerCase();
  assert.match(allowHeaders, /\brange\b/);
  assert.match(allowHeaders, /\bif-range\b/);
  assert.match(exposeHeaders, /\baccept-ranges\b/);
  assert.match(exposeHeaders, /\bcontent-range\b/);
  assert.match(exposeHeaders, /\bcontent-disposition\b/);
  assert.match(exposeHeaders, /\bcontent-length\b/);

  // 2. Login via Android shell origin to obtain Bearer token
  const loginRes = await fetch(`${origin}/api/ui/login`, {
    method: "POST",
    headers: { origin: appShellOrigin, "content-type": "application/json" },
    body: JSON.stringify({ key: secret }),
  });
  assert.equal(loginRes.status, 200);
  const { token } = await loginRes.json();

  // 3. Unauthenticated <video> request without media ticket must be 401
  const rawVideoRel = `/api/ui/workspace/file-raw?path=${encodeURIComponent(webmPath)}&mode=raw`;
  const unauthRes = await fetch(`${origin}${rawVideoRel}`);
  assert.equal(unauthRes.status, 401);

  // 4. Issue path-scoped media ticket
  const ticketRes = await fetch(`${origin}/api/ui/media-ticket`, {
    method: "POST",
    headers: {
      origin: appShellOrigin,
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ url: rawVideoRel }),
  });
  assert.equal(ticketRes.status, 200);
  const { ticket } = await ticketRes.json();
  assert.match(String(ticket || ""), /^lmcp_mt_v1\./);

  // 5. Media ticket works for multiple Range requests (simulating playback + seeking)
  const ticketedUrl = `${origin}${rawVideoRel}&mt=${encodeURIComponent(ticket)}`;
  const range1 = await fetch(ticketedUrl, { headers: { range: "bytes=0-127" } });
  assert.equal(range1.status, 206);
  assert.equal(range1.headers.get("accept-ranges"), "bytes");
  assert.equal(range1.headers.get("content-range"), `bytes 0-127/${webmBytes.length}`);
  assert.match(String(range1.headers.get("content-type") || ""), /^video\/webm/i);
  assert.match(String(range1.headers.get("content-disposition") || ""), /^inline;/i);
  assert.deepEqual(Buffer.from(await range1.arrayBuffer()), webmBytes.subarray(0, 128));

  const range2 = await fetch(ticketedUrl, { headers: { range: "bytes=200-355" } });
  assert.equal(range2.status, 206);
  assert.equal(range2.headers.get("content-range"), `bytes 200-355/${webmBytes.length}`);
  assert.deepEqual(Buffer.from(await range2.arrayBuffer()), webmBytes.subarray(200, 356));

  // 6. Media ticket MUST reject mismatched file path, cross-device replay (?device=), and non-media routes
  const wrongPathRes = await fetch(
    `${origin}/api/ui/workspace/file-raw?path=${encodeURIComponent(cjkMp4Path)}&mode=raw&mt=${encodeURIComponent(ticket)}`
  );
  assert.equal(wrongPathRes.status, 401);
  const wrongDeviceRes = await fetch(
    `${origin}/api/ui/workspace/file-raw?path=${encodeURIComponent(webmPath)}&device=other-device&mode=raw&mt=${encodeURIComponent(ticket)}`
  );
  assert.equal(wrongDeviceRes.status, 401);
  const wrongRouteRes = await fetch(
    `${origin}/api/ui/bootstrap?mt=${encodeURIComponent(ticket)}`
  );
  assert.equal(wrongRouteRes.status, 401);
  const sessCheckRes = await fetch(
    `${origin}/api/ui/session-check?mt=${encodeURIComponent(ticket)}`
  );
  assert.equal(sessCheckRes.status, 200);
  assert.equal((await sessCheckRes.json()).authenticated, false);

  // 6b. External contacts MUST be blocked from POST /api/ui/media-ticket (403 CONTACT_SCOPE_DENIED)
  // and even a forged contact-peer ticket MUST be rejected on playback (401).
  const extContactTicketRes = await fetch(`${origin}/api/ui/media-ticket`, {
    method: "POST",
    headers: {
      origin: appShellOrigin,
      "x-peer-token": "lmcp_pt_ext_contact_tok_2026",
      "content-type": "application/json",
    },
    body: JSON.stringify({ url: rawVideoRel }),
  });
  assert.equal(extContactTicketRes.status, 403);
  assert.equal((await extContactTicketRes.json()).code, "CONTACT_SCOPE_DENIED");

  const forgedContactPayload = Buffer.from(
    JSON.stringify({
      v: 1,
      exp: Date.now() + 60_000,
      p: "/api/ui/workspace/file-raw",
      k: webmPath,
      d: "",
      peer: "ext-contact-1",
      perm: "readonly",
    }),
    "utf8"
  ).toString("base64url");
  const forgedContactSig = createHmac("sha256", `lmcp-media-ticket-v1:${secret}`)
    .update(forgedContactPayload)
    .digest("base64url");
  const forgedContactPlayRes = await fetch(
    `${origin}${rawVideoRel}&mt=${encodeURIComponent(`lmcp_mt_v1.${forgedContactPayload}.${forgedContactSig}`)}`
  );
  assert.equal(forgedContactPlayRes.status, 401);

  // 6c. Readonly paired device CAN mint a local media ticket, CANNOT mint a cross-device hop ticket
  const roDeviceTicketRes = await fetch(`${origin}/api/ui/media-ticket`, {
    method: "POST",
    headers: {
      origin: appShellOrigin,
      "x-peer-token": "lmcp_pt_peer_device_ro_tok_2026",
      "content-type": "application/json",
    },
    body: JSON.stringify({ url: rawVideoRel }),
  });
  assert.equal(roDeviceTicketRes.status, 200);
  const { ticket: roTicket } = await roDeviceTicketRes.json();
  const roRange = await fetch(`${origin}${rawVideoRel}&mt=${encodeURIComponent(roTicket)}`, {
    headers: { range: "bytes=0-31" },
  });
  assert.equal(roRange.status, 206);

  const roCrossDeviceRes = await fetch(`${origin}/api/ui/media-ticket`, {
    method: "POST",
    headers: {
      origin: appShellOrigin,
      "x-peer-token": "lmcp_pt_peer_device_ro_tok_2026",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      url: `/api/peers/other-dev/ui/workspace/file-raw?path=${encodeURIComponent(webmPath)}&mode=raw`,
    }),
  });
  assert.equal(roCrossDeviceRes.status, 400);

  // 7. Expired media ticket MUST be rejected
  const expiredPayload = Buffer.from(
    JSON.stringify({ v: 1, exp: Date.now() - 10_000, p: "/api/ui/workspace/file-raw", k: webmPath }),
    "utf8"
  ).toString("base64url");
  const expiredSig = createHmac("sha256", `lmcp-media-ticket-v1:${secret}`).update(expiredPayload).digest("base64url");
  const expiredRes = await fetch(`${origin}${rawVideoRel}&mt=${encodeURIComponent(`lmcp_mt_v1.${expiredPayload}.${expiredSig}`)}`);
  assert.equal(expiredRes.status, 401);

  // 8. CJK MP4 download returns attachment with RFC 5987 filename*=UTF-8''
  const mp4DlRes = await fetch(
    `${origin}/api/ui/workspace/file-raw?path=${encodeURIComponent(cjkMp4Path)}&mode=raw&download=1`,
    { headers: { authorization: `Bearer ${token}` } }
  );
  assert.equal(mp4DlRes.status, 200);
  const mp4Cd = String(mp4DlRes.headers.get("content-disposition") || "");
  assert.match(mp4Cd, /^attachment;/i);
  assert.ok(mp4Cd.includes(`filename*=UTF-8''${encodeURIComponent("演示视频.mp4")}`));
  assert.deepEqual(Buffer.from(await mp4DlRes.arrayBuffer()), mp4Bytes);

  // 9. Uploaded MP4 attachment supports inline playback, 206 Range seeking, 416, and download=1
  const uploadRes = await fetch(`${origin}/api/ui/attachments/upload`, {
    method: "POST",
    headers: {
      origin: appShellOrigin,
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      name: "上传测试视频.mp4",
      mimeType: "video/mp4",
      dataBase64: mp4Bytes.toString("base64"),
    }),
  });
  assert.equal(uploadRes.status, 200);
  const uploadBody = await uploadRes.json();
  const attId = uploadBody.attachment?.id || uploadBody.id;
  assert.ok(attId);

  const attRel = `/api/ui/attachments/file?id=${encodeURIComponent(attId)}`;
  const attTicketRes = await fetch(`${origin}/api/ui/media-ticket`, {
    method: "POST",
    headers: {
      origin: appShellOrigin,
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ url: attRel }),
  });
  const { ticket: attTicket } = await attTicketRes.json();
  const attStreamUrl = `${origin}${attRel}&mt=${encodeURIComponent(attTicket)}`;

  const attRange = await fetch(attStreamUrl, { headers: { range: "bytes=0-63" } });
  assert.equal(attRange.status, 206);
  assert.equal(attRange.headers.get("accept-ranges"), "bytes");
  assert.equal(attRange.headers.get("content-type"), "video/mp4");
  assert.equal(attRange.headers.get("content-range"), `bytes 0-63/${mp4Bytes.length}`);
  assert.match(String(attRange.headers.get("content-disposition") || ""), /^inline;/i);
  assert.deepEqual(Buffer.from(await attRange.arrayBuffer()), mp4Bytes.subarray(0, 64));

  const attBadRange = await fetch(attStreamUrl, { headers: { range: `bytes=${mp4Bytes.length + 100}-` } });
  assert.equal(attBadRange.status, 416);

  const attDl = await fetch(`${attStreamUrl}&download=1`);
  assert.equal(attDl.status, 200);
  const attDlCd = String(attDl.headers.get("content-disposition") || "");
  assert.match(attDlCd, /^attachment;/i);
  assert.ok(attDlCd.includes(`filename*=UTF-8''${encodeURIComponent("上传测试视频.mp4")}`));
});

test("Android WebView simulation plays inline seekable video, downloads via native bridge, and never jumps to browser", async (t) => {
  let chromium;
  try {
    ({ chromium } = await import("playwright"));
  } catch (err) {
    skipOrFailPlaywright(t, `Node playwright unavailable: ${err?.message || err}`);
    return;
  }

  const { origin, secret, workspace, webmPath, webmBytes, rangeRequests } = await startVideoTestServer(t);
  const appShellOrigin = "https://appassets.androidplatform.net";
  const loginRes = await fetch(`${origin}/api/ui/login`, {
    method: "POST",
    headers: { origin: appShellOrigin, "content-type": "application/json" },
    body: JSON.stringify({ key: secret }),
  });
  assert.equal(loginRes.status, 200);
  const { token } = await loginRes.json();

  let browser;
  try {
    browser = await chromium.launch({
      args: ["--disable-features=LocalNetworkAccessChecks,PrivateNetworkAccessRespectPreflightResults"],
    });
  } catch (err) {
    skipOrFailPlaywright(t, `Chromium launch unavailable: ${err?.message || err}`);
    return;
  }
  t.after(async () => {
    await browser.close().catch(() => {});
  });

  const ctx = await browser.newContext({ viewport: { width: 375, height: 812 }, locale: "zh-CN" });
  const page = await ctx.newPage();
  const pageErrors = [];
  const consoleMsgs = [];
  const httpLog = [];
  const externalNavigations = [];
  const windowOpens = [];
  page.on("pageerror", (e) => pageErrors.push(String(e)));
  page.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") consoleMsgs.push(`${m.type()}:${m.text()}`); });
  page.on("response", (r) => { if (r.url().includes("/api/")) httpLog.push(`${r.status()} ${r.request().method()} ${r.url()}`); });

  // Serve embedded Android shell directly from android/app/src/main/assets/web (identical to WebViewAssetLoader)
  const androidWebDir = path.resolve(process.cwd(), "android", "app", "src", "main", "assets", "web");
  const assetMime = (p) => {
    const l = p.toLowerCase();
    if (l.endsWith(".html")) return "text/html; charset=utf-8";
    if (l.endsWith(".js") || l.endsWith(".mjs")) return "application/javascript; charset=utf-8";
    if (l.endsWith(".css")) return "text/css; charset=utf-8";
    if (l.endsWith(".json")) return "application/json; charset=utf-8";
    if (l.endsWith(".woff2")) return "font/woff2";
    if (l.endsWith(".svg")) return "image/svg+xml; charset=utf-8";
    if (l.endsWith(".png")) return "image/png";
    if (l.endsWith(".ico")) return "image/x-icon";
    if (l.endsWith(".webp")) return "image/webp";
    return "application/octet-stream";
  };
  await ctx.route(`${appShellOrigin}/**`, async (route) => {
    const parsed = new URL(route.request().url());
    const clean = (parsed.pathname || "/").replace(/^\/+/, "");
    const rel =
      !clean || clean === "index.html" || clean === "remote/chat" || clean.startsWith("remote/chat/")
        ? "index.html"
        : clean === "favicon.ico"
        ? "assets/favicon.ico"
        : clean === "favicon.png" || clean === "apple-touch-icon.png"
        ? "assets/favicon.png"
        : clean;
    const diskPath = path.join(androidWebDir, rel);
    if (diskPath.startsWith(androidWebDir) && existsSync(diskPath)) {
      await route.fulfill({
        status: 200,
        contentType: assetMime(diskPath),
        body: readFileSync(diskPath),
      });
      return;
    }
    if (clean.startsWith("api/ui/events") || clean.startsWith("api/ui/stream")) {
      await route.abort();
      return;
    }
    await route.fulfill({ status: 404, body: "Not Found" });
  });

  // Track any unexpected top-level navigation to non-appassets origin (native browser jump)
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) {
      const url = frame.url();
      if (url && !url.startsWith(appShellOrigin) && url !== "about:blank") {
        externalNavigations.push(url);
      }
    }
  });

  await page.addInitScript(
    ({ apiOrigin, authToken }) => {
      window.__dlCalls = [];
      window.__windowOpens = [];
      const origOpen = window.open;
      window.open = (url, target, features) => {
        window.__windowOpens.push({ url: String(url || ""), target: String(target || "") });
        return null;
      };
      const dev = {
        deviceId: "dev-android-video-1",
        alias: "Video-PC",
        origin: apiOrigin,
        publicUrl: apiOrigin,
        lanCandidates: [],
        token: authToken,
        lastActiveAt: Date.now(),
      };
      window.mcpMobile = {
        getPlatform: () => "android",
        getAppVersion: () => "0.3.0-preview.200",
        getAppVersionCode: () => 30200,
        getApiBaseUrl: () => apiOrigin,
        getAuthToken: () => authToken,
        listDevicesJson: () => JSON.stringify([dev]),
        getActiveDeviceJson: () => JSON.stringify(dev),
        saveAndConnectDevice: () => true,
        selectDevice: () => true,
        removeDevice: () => true,
        startQrScan: () => {},
        startLanDiscovery: () => {},
        stopLanDiscovery: () => {},
        getLanPeersJson: () => "[]",
        openConnectScreen: () => {},
        syncTheme: () => {},
        hapticTick: () => {},
        notify: () => {},
        consumePendingDeepLink: () => "",
        consumePendingRouteJson: () => "",
        peekPendingRouteJson: () => "",
        setPendingRouteJson: () => {},
        getSafeInsetsJson: () => '{"top":0,"bottom":0,"left":0,"right":0,"imeBottom":0}',
        downloadUrl: (url, fileName, mimeType) => {
          window.__dlCalls.push({ url: String(url || ""), fileName: String(fileName || ""), mimeType: String(mimeType || "") });
          return true;
        },
        saveBase64Download: () => true,
      };
      void origOpen;
    },
    { apiOrigin: origin, authToken: token }
  );

  await page.goto(`${appShellOrigin}/remote/chat`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => typeof globalThis.__lmcpPrepareMediaStreamUrl === "function", null, { timeout: 15000 });

  // 1. Trigger in-app media overlay with a cross-origin video URL (even with download=1 attached)
  const videoDownloadUrl = `/api/ui/workspace/file-raw?path=${encodeURIComponent(webmPath)}&mode=raw&download=1`;
  await page.evaluate(
    async ({ fileUrl, fileName, filePath }) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.id = "test-video-chip";
      btn.dataset.action = "open-user-attachment";
      btn.dataset.attType = "video";
      btn.dataset.attName = fileName;
      btn.dataset.attMime = "video/webm";
      btn.dataset.url = fileUrl;
      btn.dataset.path = filePath;
      // Simulate room/url-only chip so overlay path is exercised directly
      btn.dataset.path = "";
      document.body.appendChild(btn);
      btn.click();
    },
    { fileUrl: videoDownloadUrl, fileName: "demo-clip.webm", filePath: webmPath }
  );

  try {
    await page.waitForSelector("#lmcp-media-overlay video[data-overlay-media='video']", { timeout: 6000 });
  } catch (err) {
    const snap = await page.evaluate(() => ({
      overlay: document.getElementById("lmcp-media-overlay")?.outerHTML || "MISSING",
      btn: document.getElementById("test-video-chip")?.outerHTML || "NO_BTN",
    }));
    throw new Error(
      `${err.message}\nrangeRequests=${JSON.stringify(rangeRequests)}\nhttpLog=${JSON.stringify(httpLog)}\nconsole=${JSON.stringify(consoleMsgs)}\npageErrors=${JSON.stringify(pageErrors)}`
    );
  }

  // 2. Verify video loaded metadata with ticket (no 401), duration > 0, and is seekable
  const playback = await page.evaluate(async () => {
    const v = document.querySelector("#lmcp-media-overlay video");
    if (!v) return { ok: false, reason: "no_video_el" };
    if (v.readyState < 1) {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("video_metadata_timeout")), 8000);
        v.addEventListener("loadedmetadata", () => {
          clearTimeout(timer);
          resolve();
        }, { once: true });
        v.addEventListener("error", () => {
          clearTimeout(timer);
          reject(new Error("video_error_" + (v.error?.code || 0)));
        }, { once: true });
      });
    }
    const beforeSeek = v.currentTime;
    const dur = v.duration;
    const target = Math.min(1.0, Math.max(0.2, dur * 0.5));
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 3000);
      v.addEventListener("seeked", () => {
        clearTimeout(timer);
        resolve();
      }, { once: true });
      v.currentTime = target;
    });
    return {
      ok: true,
      src: v.src,
      playsInline: v.playsInline,
      controls: v.controls,
      readyState: v.readyState,
      duration: dur,
      beforeSeek,
      afterSeek: v.currentTime,
      target,
    };
  });

  assert.equal(playback.ok, true, `playback=${JSON.stringify(playback)} rangeRequests=${JSON.stringify(rangeRequests)} console=${JSON.stringify(consoleMsgs)}`);
  assert.match(playback.src, /[?&]mt=lmcp_mt_v1\./);
  assert.doesNotMatch(playback.src, /[?&]download=1\b/);
  assert.equal(playback.playsInline, true);
  assert.equal(playback.controls, true);
  assert.ok(playback.readyState >= 1, `Expected video readyState >= 1, got ${playback.readyState}`);
  assert.ok(playback.duration > 1.0, `Expected video duration > 1s, got ${playback.duration}`);
  assert.ok(Math.abs(playback.afterSeek - playback.target) < 0.5, `Seek did not land near ${playback.target}: ${playback.afterSeek}`);

  // Confirm server served the ticketed video with HTTP 206 Partial Content
  const media206 = rangeRequests.filter((r) => r.pathname === "/api/ui/workspace/file-raw" && r.hasTicket && r.statusCode === 206);
  assert.ok(media206.length >= 1, `Expected >= 1 HTTP 206 Range response for ticketed video, got: ${JSON.stringify(rangeRequests)}`);

  // 3. Click download button inside overlay -> calls native mcpMobile.downloadUrl directly (ZERO browser jump)
  await page.click('#lmcp-media-overlay a[download]');
  const dlCalls = await page.evaluate(() => window.__dlCalls);
  assert.equal(dlCalls.length, 1);
  assert.ok(dlCalls[0].url.startsWith(`${origin}/api/ui/workspace/file-raw?`), `Unexpected download URL: ${dlCalls[0].url}`);
  assert.match(dlCalls[0].url, /[?&]download=1\b/);
  assert.equal(dlCalls[0].fileName, "demo-clip.webm");
  assert.equal(dlCalls[0].mimeType, "video/webm");

  // Verify the URL passed to native DownloadManager actually downloads intact bytes when called with Bearer auth
  const downloadedRes = await fetch(dlCalls[0].url, { headers: { authorization: `Bearer ${token}` } });
  assert.equal(downloadedRes.status, 200);
  assert.deepEqual(Buffer.from(await downloadedRes.arrayBuffer()), webmBytes);

  // 4. Native back press closes the video overlay cleanly without leaving the app
  const backConsumed = await page.evaluate(() => window.__lmcpHandleNativeBack());
  assert.equal(backConsumed, true);
  assert.equal(await page.locator("#lmcp-media-overlay").count(), 0);

  const openCalls = await page.evaluate(() => window.__windowOpens);
  windowOpens.push(...openCalls);
  assert.equal(windowOpens.length, 0, `Unexpected window.open calls: ${JSON.stringify(windowOpens)}`);
  assert.equal(externalNavigations.length, 0, `Unexpected external browser navigations: ${JSON.stringify(externalNavigations)}`);
  assert.equal(pageErrors.length, 0, `Unexpected page errors: ${JSON.stringify(pageErrors)}`);
  void workspace;
});
