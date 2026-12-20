import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import { buildPairingUri } from "../../src/peers/store.js";
import { acceptWebSocketUpgrade } from "../../src/core/ws-server.js";
import { skipOrFailPlaywright } from "./helpers/playwright-gate.js";

test("contact invite preview and confirmation fit seven viewports", { timeout: 120000 }, async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "lmcp-contact-ui-"));
  const engineBinDir = path.join(dir, "engine-bin");
  mkdirSync(engineBinDir, { recursive: true });
  for (const engine of ["codex", "claude"]) {
    const bin = path.join(engineBinDir, process.platform === "win32" ? `${engine}.cmd` : engine);
    writeFileSync(bin, process.platform === "win32" ? "@echo off\r\nexit /b 0\r\n" : "#!/bin/sh\nexit 0\n");
    if (process.platform !== "win32") chmodSync(bin, 0o755);
  }
  const childEnv = { ...process.env };
  const inheritedPath = childEnv.PATH || childEnv.Path || "";
  for (const key of Object.keys(childEnv)) if (key.toUpperCase() === "PATH") delete childEnv[key];
  childEnv.PATH = `${engineBinDir}${path.delimiter}${inheritedPath}`;
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  const key = randomUUID();
  let peerWsConnections = 0;
  const peerSockets = new Set();
  const peerWsServer = http.createServer((req, res) => res.writeHead(404).end());
  peerWsServer.on("upgrade", (req, socket, head) => {
    if (!String(req.url || "").startsWith("/api/peers/remote_other/ui/ws")) return socket.destroy();
    const ws = acceptWebSocketUpgrade(req, socket, head, {
      onText(text, connection) {
        try {
          const message = JSON.parse(text);
          if (message.type === "ping") connection.sendJson({ type: "pong", ts: message.ts });
        } catch {}
      },
      onClose() { peerSockets.delete(socket); },
    });
    if (!ws) return;
    peerSockets.add(socket);
    peerWsConnections += 1;
    ws.sendJson({ type: "connected", transport: "ws", clientId: "test-peer", webrtc: { enabled: false, iceServers: [] } });
  });
  await new Promise((resolve) => peerWsServer.listen(0, "127.0.0.1", resolve));
  let browser;
  let child;
  t.after(async () => {
    await browser?.close();
    for (const socket of peerSockets) socket.destroy();
    await new Promise((resolve) => peerWsServer.close(resolve));
    if (child?.exitCode === null) {
      child.kill();
      await new Promise((resolve) => child.once("exit", resolve));
    }
    rmSync(dir, { recursive: true, force: true });
  });
  const peerWsPort = peerWsServer.address().port;
  const probeSocket = new WebSocket(`ws://127.0.0.1:${peerWsPort}/api/peers/remote_other/ui/ws`);
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Isolated peer WebSocket probe timed out")), 5000);
    timeout.unref?.();
    probeSocket.addEventListener("open", () => probeSocket.send(JSON.stringify({ type: "ping", ts: "probe" })), { once: true });
    probeSocket.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      if (message.type === "pong" && message.ts === "probe") { clearTimeout(timeout); resolve(); }
    });
    probeSocket.addEventListener("error", (error) => { clearTimeout(timeout); reject(error); }, { once: true });
  });
  probeSocket.close();
  const peerWsProbeCount = peerWsConnections;
  child = spawn(process.execPath, [path.resolve("src/server.js")], {
    cwd: dir, windowsHide: true, stdio: "ignore",
    env: { ...childEnv, HOME: dir, USERPROFILE: dir, APPDATA: dir, LOCALAPPDATA: dir, PORT: String(port), HOST: "127.0.0.1", SECRET_KEY: key, CONNECTION_MODE: "tunnel", LOCALMCP_RUNTIME_DIR: dir, LOCAL_CONTROL_ROOTS: dir, LOCALMCP_INSTANCE_ID: `test-${randomUUID()}`, ALLOW_AGENTS: "0" },
  });
  const origin = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(`${origin}/health`)).ok) { ready = true; break; } } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok(ready, "isolated server started");
  const login = await fetch(`${origin}/api/ui/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key }) });
  assert.equal(login.status, 200);
  const cookie = login.headers.get("set-cookie").split(";", 1)[0].split("=");
  const authHeaders = { "content-type": "application/json", cookie: cookie.join("=") };
  const serverSessions = await (await fetch(`${origin}/api/ui/sessions?limit=1`, { headers: authHeaders })).json();
  for (const engine of ["codex", "claude"]) {
    assert.ok(serverSessions.engines?.some((item) => item.engine === engine && (item.installed || item.available)), `${engine} must be discoverable by the real session transport`);
  }
  const permissionResponse = await fetch(`${origin}/api/ui/bots/permission-options?engine=codex`, { headers: authHeaders });
  const permissionData = await permissionResponse.json();
  assert.ok(permissionData.available && permissionData.options.some((option) => option.id === "on-request"));
  const createdResponse = await fetch(`${origin}/api/ui/bots`, {
    method: "POST", headers: authHeaders,
    body: JSON.stringify({ name: "Real test Bot", defaultEngine: "codex", permissions: { engineModes: { codex: "on-request" } } }),
  });
  const createdData = await createdResponse.json();
  assert.equal(createdResponse.status, 201, createdData.error);
  const realBotUrl = `${origin}/api/ui/bots/${encodeURIComponent(createdData.bot.botId)}`;
  const writeDocument = await fetch(`${realBotUrl}/documents`, { method: "PUT", headers: authHeaders, body: JSON.stringify({ name: "SOUL.md", content: "Real isolated soul" }) });
  assert.equal(writeDocument.status, 200);
  const readBack = await (await fetch(realBotUrl, { headers: authHeaders })).json();
  assert.equal(readBack.soul, "Real isolated soul");
  for (const channel of ["msedge", "chrome", undefined]) {
    try { browser = await chromium.launch({ ...(channel ? { channel } : {}), headless: true }); break; } catch {}
  }
  if (!browser) return skipOrFailPlaywright(t, "Chromium is unavailable");
  const context = await browser.newContext({ locale: "zh-CN" });
  await context.addInitScript(() => localStorage.setItem("lmcp_ui_lang", "zh"));
  await context.addCookies([{ name: cookie[0], value: cookie.slice(1).join("="), url: origin }]);
  const invite = buildPairingUri({ hubId: "external_device", name: "Remote device", platform: "linux", token: "preview-test-token", expiresAt: Date.now() + 300000 });
  for (const [width, height] of [[375,812],[768,1024],[1024,768],[1180,820],[1440,900],[2560,1080],[812,375]]) {
    t.diagnostic(`viewport ${width}x${height}`);
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    await page.setViewportSize({ width, height });
    await page.addInitScript((port) => {
      const NativeWebSocket = window.WebSocket;
      function RoutedWebSocket(rawUrl, protocols) {
        const target = new URL(String(rawUrl), window.location.href);
        if (target.pathname === "/api/peers/remote_other/ui/ws") target.host = `127.0.0.1:${port}`;
        return protocols === undefined ? new NativeWebSocket(target.href) : new NativeWebSocket(target.href, protocols);
      }
      RoutedWebSocket.prototype = NativeWebSocket.prototype;
      Object.setPrototypeOf(RoutedWebSocket, NativeWebSocket);
      window.WebSocket = RoutedWebSocket;
    }, peerWsPort);
    let configuredContactEngines = ["codex", "claude"];
    let holdOwnerReply = false;
    let releaseOwnerReply;
    let markOwnerStarted;
    let ownerStarted;
    const resetOwnerGate = () => { ownerStarted = new Promise((resolve) => { markOwnerStarted = resolve; }); };
    if (width === 375) {
      await page.addInitScript((value) => {
        window.__cameraRequests = 0;
        window.BarcodeDetector = class { async detect() { return [{ rawValue: value }]; } };
        Object.defineProperty(navigator.mediaDevices, "getUserMedia", { configurable: true, value: async () => {
          window.__cameraRequests++;
          const canvas = document.createElement("canvas");
          canvas.width = 40; canvas.height = 40;
          canvas.getContext("2d").fillRect(0, 0, 40, 40);
          const stream = canvas.captureStream(5);
          window.__testCameraTrack = stream.getVideoTracks()[0];
          return stream;
        } });
      }, invite);
    }
    const errors = [];
    const failedHttpPaths = [];
    let expectedPermissionErrors = 0;
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("response", (response) => {
      if (response.status() >= 400) failedHttpPaths.push(`${response.status()} ${new URL(response.url()).pathname}`);
    });
    page.on("console", (message) => {
      if (message.type() !== "error" || /ERR_CONNECTION_RESET/.test(message.text())) return;
      const location = message.location().url;
      if (width === 375 && location.includes("/api/ui/bots/permission-options?engine=claude") && message.text() === "Failed to load resource: the server responded with a status of 503 (Service Unavailable)") {
        expectedPermissionErrors += 1;
        return;
      }
      errors.push(message.text());
    });
    let joins = 0;
    let updateBody;
    let templateBody;
    let holdRoomsRefresh = false;
    let releaseRoomsRefresh;
    let notifyRoomsRefresh;
    let botBody;
    let uncertainCreate = false;
    let uncertainBot = null;
    let botPosts = 0;
    let chatRuntime = {};
    let chatStatus = "running";
    let chatSent = null;
    let chatFollowup = null;
    let chatUncertain = false;
    let permissionLive = true;
    let permissionFail = false;
    let offlinePatch;
    const botDocuments = [];
    await page.route("**/api/ui/bots**", async (route) => {
        const request = route.request();
        const pathname = new URL(request.url()).pathname;
        if (pathname.endsWith("/permission-options")) {
          if (permissionFail) return route.fulfill({ status: 503, json: { ok: false } });
          const query = new URL(request.url()).searchParams;
          return route.fulfill({ json: query.get("engine") === "old-engine" ? { ok: true, available: false, options: [] } : { ok: true, available: true, live: query.has("sessionId") && permissionLive, mode: "on-request", options: [{ id: "on-request", label: "On Request" }] } });
        }
        if (pathname === "/api/ui/bots" && request.method() === "GET") return route.fulfill({ json: { ok: true, bots: [{ botId: "saved-bot", name: "Pinned Bot", defaultEngine: "codex" }, { botId: "offline-bot", name: "Offline Bot", defaultEngine: "old-engine" }] } });
        if (pathname === "/api/ui/bots/offline-bot" && request.method() === "GET") return route.fulfill({ json: { ok: true, bot: { botId: "offline-bot", name: "Offline Bot", defaultEngine: "old-engine", permissions: { engineModes: { "old-engine": "safe" } } }, runtime: {}, soul: "Offline soul", memory: "Offline memory" } });
        if (pathname === "/api/ui/bots/offline-bot" && request.method() === "PATCH") {
          offlinePatch = request.postDataJSON();
          return route.fulfill({ json: { ok: true, bot: { botId: "offline-bot", ...offlinePatch, permissions: { engineModes: { "old-engine": "safe" } } } } });
        }
        if (pathname === "/api/ui/bots/saved-bot" && request.method() === "GET") return route.fulfill({ json: { ok: true, bot: { botId: "saved-bot", name: "Pinned Bot", defaultEngine: "codex", permissions: { engineModes: { codex: "on-request" } } }, runtime: chatRuntime, soul: "Saved soul", memory: "Saved memory", agents: "Saved rules" } });
        if (pathname === "/api/ui/bots/saved-bot" && request.method() === "PATCH") return route.fulfill({ json: { ok: true, bot: { botId: "saved-bot", ...request.postDataJSON() } } });
        if (pathname === "/api/ui/bots/saved-bot/session" && request.method() === "GET") return route.fulfill({ json: { ok: true, session: { timeline: [{ kind: "assistant", text: "Real session reply" }] } } });
        if (pathname === "/api/ui/bots/saved-bot/session" && request.method() === "POST") {
          chatSent = request.postDataJSON();
          chatRuntime = { engine: "codex", sessionId: "session-1" };
          return route.fulfill({ json: { ok: true, status: "running", runtime: chatRuntime } });
        }
        if (pathname === "/api/ui/bots/saved-bot/messages" && request.method() === "POST") {
          chatFollowup = request.postDataJSON();
          if (chatUncertain) return route.abort("connectionreset");
          return route.fulfill({ json: { ok: true, status: "completed" } });
        }
        if (pathname.startsWith("/api/ui/bots/saved-bot/deliveries/")) return route.fulfill({ json: { ok: true, status: chatStatus } });
        if (uncertainBot && pathname === `/api/ui/bots/${uncertainBot.botId}` && request.method() === "GET") return route.fulfill({ json: { ok: true, bot: uncertainBot } });
        if (uncertainBot && pathname === `/api/ui/bots/${uncertainBot.botId}` && request.method() === "PATCH") return route.fulfill({ json: { ok: true, bot: uncertainBot } });
        if (pathname === "/api/ui/bots" && request.method() === "POST") {
          botPosts++;
          botBody = request.postDataJSON();
          if (uncertainCreate) {
            uncertainBot = botBody;
            uncertainCreate = false;
            return route.abort("connectionreset");
          }
          return route.fulfill({ json: { ok: true, bot: botBody } });
        }
        if (pathname.endsWith("/documents") && request.method() === "PUT") {
          botDocuments.push(request.postDataJSON());
          return route.fulfill({ json: { ok: true } });
        }
        return route.fulfill({ status: 404, json: { ok: false } });
    });
    const modelsByEngine = {
      codex: { supportsEffort: true, models: [{ id: "model-a", label: "Model A", efforts: ["low", "high"] }], efforts: ["low", "high"] },
      claude: { supportsEffort: false, models: [{ id: "model-b", label: "Model B" }] },
    };
    const installedEngines = [{ engine: "codex", installed: true, available: true }, { engine: "claude", installed: true, available: true }, { engine: "not-installed", installed: false, available: false }];
    await page.route("**/api/ui/models**", async (route) => route.fulfill({ json: { ok: true, modelsByEngine } }));
    await page.route("**/api/ui/sessions?*", async (route) => {
      const response = await route.fetch();
      if (response.status() !== 200) return route.fulfill({ response });
      const body = await response.json();
      if (Array.isArray(body.engines)) body.engines = installedEngines;
      return route.fulfill({ response, json: body });
    });
    await page.route("**/api/ui/bootstrap?*", async (route) => {
        const response = await route.fetch();
        const body = await response.json();
        body.engines = installedEngines;
        body.modelsByEngine = modelsByEngine;
        await route.fulfill({ response, json: body });
    });
    if (width === 375) {
      await page.route("**/api/ui/rooms", async (route) => {
        if (holdRoomsRefresh && route.request().method() === "GET") {
          holdRoomsRefresh = false;
          notifyRoomsRefresh();
          await new Promise((resolve) => { releaseRoomsRefresh = resolve; });
        }
        return route.continue();
      });
      await page.route("**/api/ui/bot-templates", async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        templateBody = route.request().postDataJSON();
        await route.fulfill({ json: { ok: true, template: { name: templateBody.name } } });
      });
      await page.route("**/api/peers/ext_test", async (route) => {
        updateBody = route.request().postDataJSON();
        await route.fulfill({ json: { ok: true, peer: { deviceId: "ext_test", alias: updateBody.alias } } });
      });
      await page.route("**/api/peers", async (route) => {
        const response = await route.fetch();
        const body = await response.json();
        body.peers.push({ deviceId: "ext_test", alias: "Existing contact", contactType: "contact", permission: "readonly", allowedEngines: configuredContactEngines, contactProfile: { ownerLabel: "Original", defaultEngine: "codex", defaultSessionId: "sess-existing", allowedEngines: configuredContactEngines, note: "note" } });
        if (holdOwnerReply) await new Promise((resolve) => { releaseOwnerReply = resolve; markOwnerStarted(); });
        await route.fulfill({ response, json: body });
      });
    }
    let linuxOnline = true;
    let linuxPermission = "full";
    let roomCreateRequests = 0;
    let externalProjectRequests = 0;
    await page.route("**/api/peers/ext_test/ui/projects", async (route) => {
      externalProjectRequests += 1;
      await route.fulfill({ status: 404, json: { ok: false } });
    });
    await page.route("**/api/ui/rooms", async (route) => {
      if (route.request().method() === "POST") {
        roomCreateRequests += 1;
        return route.fulfill({ status: 409, json: { ok: false, error: "unexpected stale create" } });
      }
      return route.fallback();
    });
    await page.route("**/api/ui/peers", async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      const peers = [
        { deviceId: "remote_linux", alias: "Linux", online: linuxOnline, status: linuxOnline ? "online" : "offline", contactType: "device", permission: linuxPermission },
        { deviceId: "remote_other", alias: "Other", online: true, status: "online", contactType: "device" },
      ];
      if (width === 375) peers.push({ deviceId: "ext_test", alias: "Existing contact", online: true, status: "online", contactType: "contact", permission: "readonly" });
      if (Array.isArray(body.devices)) body.devices.push(...peers);
      else body.peers = [...(body.peers || []), ...peers];
      await route.fulfill({ response, json: body });
    });
    let peerEngineAttempts = 0;
    let releaseLinuxReply;
    let markLinuxStarted;
    const linuxStarted = new Promise((resolve) => { markLinuxStarted = resolve; });
    await page.route("**/api/peers/remote_linux/ui/sessions?*", async (route) => {
      peerEngineAttempts += 1;
      if (peerEngineAttempts === 2) await new Promise((resolve) => { releaseLinuxReply = resolve; markLinuxStarted(); });
      await route.fulfill({ json: peerEngineAttempts === 1
        ? { ok: false, error: "temporary" }
        : { ok: true, engines: [{ engine: "hermes", available: true, acpSupported: true }] } });
    });
    await page.route("**/api/peers/remote_linux/ui/projects", async (route) => {
      await route.fulfill({ json: { ok: true, projects: [] } });
    });
    await page.route("**/api/peers/remote_other/ui/sessions?*", async (route) => {
      await route.fulfill({ json: { ok: true, engines: [{ engine: "gemini", available: true }] } });
    });
    await page.route("**/api/peers/remote_other/ui/projects", async (route) => {
      await route.fulfill({ json: { ok: true, projects: [] } });
    });
    await page.route("**/api/peers/join", async (route) => {
      joins++;
      await route.fulfill({ json: { ok: true, peer: { deviceId: "external_device", alias: "Remote device" } } });
    });
    const peersReady = page.waitForResponse((response) => response.url().includes("/api/ui/peers") && response.status() === 200);
    await page.goto(`${origin}/remote/chat`, { waitUntil: "domcontentloaded" });
    await peersReady;
    await page.locator('[data-action="mobile-switch-tab"][data-mobile-tab="contacts"]').first().evaluate((button) => button.click());
    await page.locator('[data-action="room-open-create-modal"]:visible').first().click();
    const picker = page.locator(".room-modal-card");
    if (width === 375) {
      await picker.locator('[data-action="room-picker-select-device"][data-device-id="ext_test"]').click();
      await picker.locator('input[value="ext_test::codex"]').waitFor();
      assert.equal(await picker.locator('input[value="ext_test::antigravity"]').count(), 0);
    }
    try {
      await picker.locator('[data-action="room-picker-select-device"][data-device-id="remote_linux"]').waitFor({ timeout: 5000 });
    } catch (err) {
      throw new Error(`Peer picker missing at ${width}x${height}: ${await picker.innerText().catch(() => "no modal")} | ${err.message}`);
    }
    await picker.locator('[data-action="room-picker-select-device"][data-device-id="remote_linux"]').click();
    await picker.getByText("读取设备引擎失败，点击设备重试").waitFor();
    await picker.locator('[data-action="room-picker-select-device"][data-device-id="remote_linux"]').click();
    await Promise.race([linuxStarted, new Promise((_, reject) => setTimeout(() => reject(new Error("Retry request did not start")), 5000))]);
    await picker.locator('[data-action="room-picker-select-device"][data-device-id="remote_other"]').click();
    await picker.locator('input[value="remote_other::gemini"]').waitFor();
    assert.ok(releaseLinuxReply, "Delayed Linux request must be in flight");
    const delayedLinux = page.waitForResponse((response) => response.url().includes("/api/peers/remote_linux/ui/sessions") && response.status() === 200);
    releaseLinuxReply();
    await delayedLinux;
    assert.equal(await picker.locator('input[value="remote_other::gemini"]').count(), 1, "Late Linux reply must not replace the selected device");
    await picker.locator('[data-action="room-picker-select-device"][data-device-id="remote_linux"]').click();
    await picker.locator('input[value="remote_linux::hermes"]').waitFor();
    assert.equal(peerEngineAttempts, 2);
    assert.equal(await picker.locator('input[value="remote_linux::codex"]').count(), 0);
    await picker.locator('input[value="remote_linux::hermes"]').check();
    if (width === 375) linuxPermission = "readonly";
    else linuxOnline = false;
    await picker.locator('#room-create-form button[type="submit"]').click();
    await page.getByText("设备或引擎已变化，请刷新后重新选择").waitFor();
    assert.equal(roomCreateRequests, 0, "A selected peer that went offline or changed permission must not be submitted");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
    const pickerBox = await picker.boundingBox();
    assert.ok(pickerBox && pickerBox.x >= -1 && pickerBox.y >= -1 && pickerBox.x + pickerBox.width <= width + 1 && pickerBox.y + pickerBox.height <= height + 1);
    await picker.locator('[data-action="close-modals"]').first().click();
    if (width === 375) {
      await page.locator('[data-action="contact-add-to-room"][data-device-id="ext_test"]').click();
      await picker.locator('input[value="ext_test::codex"]').waitFor();
      assert.equal(await picker.locator('input[value="ext_test::codex"]').isChecked(), true, "Contact group shortcut must preselect its owner-configured default engine");
      await picker.locator('[data-action="close-modals"]').first().click();
      await page.locator('[data-action="edit-bot"][data-bot-id="offline-bot"]').click();
      assert.equal(await page.locator("#bot-engine").isDisabled(), true);
      await page.locator("#bot-memory").fill("Edited while unavailable");
      await page.locator('#bot-editor-form button[type="submit"]').click();
      await page.waitForTimeout(500);
      assert.equal(Object.hasOwn(offlinePatch, "permissions"), false);
      assert.ok(botDocuments.some((document) => document.name === "MEMORY.md" && document.content === "Edited while unavailable"));
      botDocuments.length = 0;
      await page.locator('#bot-manager-modal [data-action="close-modals"]').last().click();
      await page.locator("#bot-manager-modal").waitFor({ state: "detached" });
      await page.locator('[data-tab-panel="contacts"] [data-action="edit-bot"][data-bot-id="saved-bot"]').click();
      assert.equal(await page.locator("#bot-soul").inputValue(), "Saved soul");
      assert.equal(await page.locator("#bot-memory").inputValue(), "Saved memory");
      assert.equal(await page.locator("#bot-agents").inputValue(), "Saved rules");
      await page.locator("#bot-agents").fill("Updated rules");
      await page.locator('#bot-editor-form button[type="submit"]').click();
      await page.waitForTimeout(500);
      assert.ok(botDocuments.some((document) => document.name === "AGENTS.md" && document.content === "Updated rules"));
      botDocuments.length = 0;
      await page.locator('#bot-manager-modal [data-action="close-modals"]').last().click();
      await page.locator("#bot-manager-modal").waitFor({ state: "detached" });
      await page.locator('[data-action="edit-external-contact"]').click();
      const edit = page.locator("#external-contact-modal");
      await edit.waitFor();
      assert.equal(await edit.locator('#ext-contact-engines option[value="codex"]').count(), 1);
      assert.equal(await edit.locator('#ext-contact-engines option[value="antigravity"]').count(), 0);
      await edit.locator("#ext-contact-owner").fill("Updated");
      const refreshedPeers = page.waitForResponse((response) => response.url().includes("/api/ui/peers") && response.status() === 200);
      await page.locator('[data-action="mobile-switch-tab"][data-mobile-tab="connect"]').first().evaluate((button) => button.click());
      await refreshedPeers;
      await page.evaluate(() => window.dispatchEvent(new StorageEvent("storage", { key: "lmcp_ui_agent_idle_stop_minutes", newValue: "5" })));
      assert.equal(await edit.locator("#ext-contact-owner").inputValue(), "Updated");
      await edit.locator('button[type="submit"]').click();
      await page.waitForTimeout(500);
      assert.equal(updateBody.contactProfile.ownerLabel, "Updated");
      assert.equal(updateBody.contactProfile.defaultSessionId, "sess-existing");
      assert.deepEqual(updateBody.allowedEngines, ["codex", "claude"]);
      await page.locator('[data-action="mobile-switch-tab"][data-mobile-tab="contacts"]').first().evaluate((button) => button.click());
      await page.locator('[data-action="edit-external-contact"]').click();
      await edit.locator("#ext-contact-engine").fill("hermes");
      await edit.locator('button[type="submit"]').click();
      await page.waitForTimeout(500);
      assert.equal(updateBody.contactProfile.defaultEngine, "hermes");
      assert.deepEqual(updateBody.allowedEngines, ["codex", "claude", "hermes"]);
      configuredContactEngines = [];
      await page.locator('[data-action="edit-external-contact"]').click();
      await edit.locator("#ext-contact-engine").fill("hermes");
      await edit.locator('button[type="submit"]').click();
      await page.waitForTimeout(500);
      assert.equal(updateBody.contactProfile.defaultEngine, "hermes");
      assert.deepEqual(updateBody.allowedEngines, [], "An unrestricted contact must remain unrestricted");
    }
    await page.locator('[data-action="open-add-external-contact-modal"]').click();
    const modal = page.locator("#external-contact-modal");
    if (width === 375) {
      const intercepted = await modal.locator("#ext-contact-uri").evaluate((input, text) => {
        const clipboard = new DataTransfer();
        clipboard.setData("text/plain", text);
        const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: clipboard });
        input.dispatchEvent(event);
        return event.defaultPrevented;
      }, invite);
      assert.equal(intercepted, false, "paste must stay in the contact form");
    }
    if (width === 375) {
      assert.equal(await page.evaluate(() => window.__cameraRequests), 0);
      await modal.locator('[data-action="scan-external-contact"]').click();
      await page.waitForFunction(() => document.querySelector("#ext-contact-uri")?.value?.includes("external_device"));
      assert.equal(await page.evaluate(() => window.__cameraRequests), 1);
      assert.equal(await page.evaluate(() => window.__testCameraTrack.readyState), "ended");
    } else await modal.locator("#ext-contact-uri").fill(invite);
    await modal.locator("#ext-contact-preview").getByText(/Remote device/).waitFor();
    assert.equal(joins, 0);
    await page.waitForTimeout(500);
    const bounds = await modal.boundingBox();
    assert.ok(bounds.x >= -1 && bounds.y >= -1 && bounds.x + bounds.width <= width + 1 && bounds.y + bounds.height <= height + 1, `${width}x${height} modal bounds ${JSON.stringify(bounds)}`);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    assert.equal(await modal.locator("#ext-contact-uri").inputValue(), invite);
    await modal.locator('button[type="submit"]').click();
    await page.waitForTimeout(1000);
    if (!joins) throw new Error(`No join request at ${width}x${height}: ${errors.join(" | ")}`);
    assert.equal(joins, 1);
    if (width === 375) {
      const roomsRefreshStarted = new Promise((resolve) => { notifyRoomsRefresh = resolve; });
      holdRoomsRefresh = true;
      await page.locator('[data-action="room-open-templates-modal"]').click();
      await roomsRefreshStarted;
      const template = page.locator("#room-template-form");
      assert.equal(await template.locator("#tpl-sandbox, #tpl-mounts, #tpl-policy, #tpl-ack, #tpl-role").count(), 0);
      await template.locator("#tpl-name").fill("Test Bot");
      await template.locator("#tpl-engine").selectOption("claude");
      const roomsRefreshed = page.waitForResponse((response) => response.url().endsWith("/api/ui/rooms") && response.request().method() === "GET");
      releaseRoomsRefresh();
      await roomsRefreshed;
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await page.evaluate(() => window.dispatchEvent(new StorageEvent("storage", { key: "lmcp_ui_agent_idle_stop_minutes", newValue: "5" })));
      assert.equal(await template.locator("#tpl-name").inputValue(), "Test Bot");
      assert.equal(await template.locator("#tpl-engine").inputValue(), "claude");
      assert.equal(await template.locator("#tpl-effort-group").isVisible(), false);
      await template.locator("#tpl-engine").selectOption("codex");
      await template.locator("#tpl-model").selectOption("model-a");
      assert.equal(await template.locator("#tpl-effort-group").isVisible(), true);
      await template.locator("#tpl-effort").selectOption("high");
      await page.evaluate(() => window.dispatchEvent(new StorageEvent("storage", { key: "lmcp_ui_agent_idle_stop_minutes", newValue: "5" })));
      assert.equal(await template.locator("#tpl-name").inputValue(), "Test Bot");
      assert.equal(await template.locator("#tpl-engine").inputValue(), "codex");
      assert.equal(await template.locator("#tpl-model").inputValue(), "model-a");
      assert.equal(await template.locator("#tpl-effort").inputValue(), "high");
      assert.equal(await template.locator('#tpl-engine option[value="not-installed"]').count(), 0);
      const templateSaved = page.waitForResponse((response) => response.url().endsWith("/api/ui/bot-templates") && response.request().method() === "POST");
      await page.locator('button[form="room-template-form"]').click();
      await templateSaved;
      assert.equal(templateBody.engine, "codex");
      assert.equal(templateBody.defaultModel, "model-a");
      assert.equal(templateBody.defaultEffort, "high");
      assert.equal(Object.hasOwn(templateBody, "sandboxRoot"), false);
      assert.equal(Object.hasOwn(templateBody, "policyMd"), false);
      await page.locator('[data-action="close-modals"]:visible').last().click();
    }
    await page.locator('[data-action="open-bot-manager"]').click();
    await page.locator('[data-action="create-bot"]').click();
    const botForm = page.locator("#bot-editor-form");
    const botModal = botForm.locator("..");
    await page.waitForTimeout(300);
    const botBounds = await botModal.boundingBox();
    assert.ok(botBounds.x >= -1 && botBounds.y >= -1 && botBounds.x + botBounds.width <= width + 1 && botBounds.y + botBounds.height <= height + 1, `${width}x${height} bot modal bounds ${JSON.stringify(botBounds)}`);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    if (width === 375) {
      await botForm.locator("#bot-name").fill("Test Bot");
      permissionFail = true;
      const failedPermission = page.waitForResponse((response) => response.url().includes("/permission-options?engine=claude") && response.status() === 503);
      await botForm.locator("#bot-engine").selectOption("claude");
      await failedPermission;
      await botForm.locator("#bot-permission-retry").waitFor({ state: "visible" });
      permissionFail = false;
      await botForm.locator("#bot-permission-retry").click();
      await botForm.locator("#bot-permission-retry").waitFor({ state: "hidden" });
      await botForm.locator("#bot-engine").selectOption("codex");
      await botForm.locator("#bot-model").selectOption("model-a");
      await botForm.locator("#bot-effort").selectOption("high");
      await botForm.locator("#bot-permission").selectOption("on-request");
      await botForm.locator("#bot-soul").fill("Helpful assistant");
      await botForm.locator("#bot-memory").fill("Remember this");
      await page.evaluate(() => window.dispatchEvent(new StorageEvent("storage", { key: "lmcp_ui_agent_idle_stop_minutes", newValue: "5" })));
      assert.equal(await botForm.locator("#bot-name").inputValue(), "Test Bot");
      assert.equal(await botForm.locator("#bot-model").inputValue(), "model-a");
      assert.equal(await botForm.locator("#bot-effort").inputValue(), "high");
      assert.equal(await botForm.locator("#bot-soul").inputValue(), "Helpful assistant");
      assert.equal(await botForm.locator("#bot-memory").inputValue(), "Remember this");
      const memorySaved = page.waitForResponse((response) => response.url().endsWith("/documents") && response.request().method() === "PUT" && response.request().postDataJSON()?.name === "MEMORY.md");
      await botForm.locator('button[type="submit"]').click();
      await memorySaved;
      assert.equal(botBody.defaultEngine, "codex");
      assert.equal(botBody.defaultModel, "model-a");
      assert.equal(botBody.defaultEffort, "high");
      assert.equal(botBody.permissions.engineModes.codex, "on-request");
      assert.deepEqual(botDocuments, [{ name: "SOUL.md", content: "Helpful assistant" }, { name: "MEMORY.md", content: "Remember this" }]);
      uncertainCreate = true;
      await page.locator('[data-action="create-bot"]').click();
      const retryForm = page.locator("#bot-editor-form");
      await retryForm.locator("#bot-name").fill("Retry safely");
      await retryForm.locator("#bot-permission").selectOption("on-request");
      const failedCreate = page.waitForEvent("requestfailed", (request) => request.url().endsWith("/api/ui/bots") && request.method() === "POST");
      await retryForm.locator('button[type="submit"]').click();
      await failedCreate;
      await page.waitForFunction(() => {
        const button = document.querySelector('#bot-editor-form button[type="submit"]');
        return button && !button.disabled;
      });
      const recoveredCreate = page.waitForResponse((response) => response.url().endsWith(`/api/ui/bots/${encodeURIComponent(uncertainBot.botId)}`) && response.request().method() === "GET");
      await retryForm.locator('button[type="submit"]').click();
      await recoveredCreate;
      await page.locator('[data-action="create-bot"]').waitFor({ state: "visible" });
      assert.equal(botPosts, 2, "uncertain creation must not submit a second create");
    } else {
      await page.locator('[data-action="close-modals"]:visible').last().click();
      await page.locator('[data-action="open-bot-manager"]').click();
    }
    await page.locator('[data-action="chat-bot"][data-bot-id="saved-bot"]:visible').last().click();
    const chatForm = page.locator("#bot-chat-form");
    await page.waitForTimeout(300);
    const chatBounds = await chatForm.locator("..").boundingBox();
    assert.ok(chatBounds.x >= -1 && chatBounds.y >= -1 && chatBounds.x + chatBounds.width <= width + 1 && chatBounds.y + chatBounds.height <= height + 1, `${width}x${height} bot chat bounds ${JSON.stringify(chatBounds)}`);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    if (width === 375) {
      await chatForm.locator("#bot-chat-input").fill("Hello Bot");
      await page.evaluate(() => {
        window.__originalStorageSetItem = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key, value) {
          if (key === "lmcp_ui_bot_deliveries") throw new Error("storage unavailable");
          return window.__originalStorageSetItem.call(this, key, value);
        };
      });
      await chatForm.locator('button[type="submit"]').click();
      await page.waitForTimeout(200);
      assert.equal(chatSent, null, "sending must stop if the delivery id cannot be persisted");
      await page.evaluate(() => { Storage.prototype.setItem = window.__originalStorageSetItem; });
      await chatForm.locator('button[type="submit"]').click();
      await page.waitForTimeout(500);
      assert.equal(chatSent.content, "Hello Bot");
      assert.ok(chatSent.deliveryId);
      assert.equal(await chatForm.locator('button[type="submit"]').isDisabled(), true);
      chatStatus = "completed";
      await chatForm.locator('[data-action="refresh-bot-chat"]').click();
      await page.waitForFunction(() => !document.querySelector('#bot-chat-form button[type="submit"]')?.disabled);
      assert.equal(await chatForm.locator('button[type="submit"]').isDisabled(), false);
      assert.match(await chatForm.locator("#bot-chat-history").innerText(), /Real session reply/);
      permissionLive = false;
      await chatForm.locator('[data-action="refresh-bot-chat"]').click();
      await page.waitForFunction(() => document.querySelector('#bot-chat-form button[type="submit"]')?.disabled);
      assert.match(await chatForm.locator("#bot-chat-status").innerText(), /无法验证/);
      permissionLive = true;
      await chatForm.locator('[data-action="refresh-bot-chat"]').click();
      await page.waitForFunction(() => !document.querySelector('#bot-chat-form button[type="submit"]')?.disabled);
      await chatForm.locator("#bot-chat-input").fill("Follow up");
      await chatForm.locator('button[type="submit"]').click();
      await page.waitForFunction(() => !document.querySelector('#bot-chat-form button[type="submit"]')?.disabled);
      assert.equal(chatFollowup.content, "Follow up");
      assert.notEqual(chatFollowup.deliveryId, chatSent.deliveryId);
      chatStatus = "uncertain";
      chatUncertain = true;
      await chatForm.locator("#bot-chat-input").fill("Unconfirmed");
      await chatForm.locator('button[type="submit"]').click();
      await page.waitForTimeout(500);
      assert.equal(await chatForm.locator('button[type="submit"]').isDisabled(), true);
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.locator('[data-action="mobile-switch-tab"][data-mobile-tab="contacts"]').first().evaluate((button) => button.click());
      await page.locator('[data-action="chat-bot"][data-bot-id="saved-bot"]').last().click();
      assert.equal(await page.locator('#bot-chat-form button[type="submit"]').isDisabled(), true);
      await page.locator('#bot-chat-form').locator('..').locator('[data-action="close-modals"]').first().click();
      await page.locator('[data-action="mobile-switch-tab"][data-mobile-tab="contacts"]').first().evaluate((button) => button.click());
      await page.route("**/api/peers/remote_other/ui/**", async (route) => {
        await route.fulfill({ json: { ok: true, engines: [], sessions: [], projects: [], rooms: [], bots: [], capabilities: {} } });
      });
      holdOwnerReply = true;
      resetOwnerGate();
      await page.locator('[data-action="contact-add-to-room"][data-device-id="ext_test"]').click();
      await Promise.race([ownerStarted, new Promise((_, reject) => setTimeout(() => reject(new Error("Owner request did not start")), 5000))]);
      await page.locator('[data-action="mobile-switch-tab"][data-mobile-tab="messages"]:visible').first().click();
      let oldOwnerResponse = page.waitForResponse((response) => response.url().endsWith("/api/peers") && response.status() === 200);
      releaseOwnerReply();
      await oldOwnerResponse;
      await page.waitForTimeout(100);
      assert.equal(await page.locator(".room-modal-card").count(), 0, "Cancelled contact action must not open a room after changing tabs");
      await page.locator('[data-action="mobile-switch-tab"][data-mobile-tab="contacts"]:visible').first().click();
      resetOwnerGate();
      await page.locator('[data-action="contact-add-to-room"][data-device-id="ext_test"]').click();
      await Promise.race([ownerStarted, new Promise((_, reject) => setTimeout(() => reject(new Error("Owner request did not start")), 5000))]);
      await page.locator('[data-action="toggle-device-switcher"]:visible').first().click();
      await page.locator('[data-action="select-peer-device"][data-device-id="remote_other"]:visible').first().click();
      await page.waitForURL(/\/remote\/chat\/remote_other/);
      const wsDeadline = Date.now() + 5000;
      while (peerWsConnections <= peerWsProbeCount && Date.now() < wsDeadline) await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(peerWsConnections > peerWsProbeCount, true, "The switched device must establish a real WebSocket handshake with the isolated peer fixture");
      oldOwnerResponse = page.waitForResponse((response) => response.url().endsWith("/api/peers") && response.status() === 200);
      releaseOwnerReply();
      await oldOwnerResponse;
      await page.waitForTimeout(100);
      assert.equal(await page.locator(".room-modal-card").count(), 0, "Late owner response must not open a room on the new device");
      assert.match(page.url(), /\/remote\/chat\/remote_other/, "Late owner response must not restore the old device");
    }
    assert.equal(expectedPermissionErrors, width === 375 ? 1 : 0);
    assert.equal(externalProjectRequests, 0, "External contacts must not be queried for project directories");
    assert.deepEqual(errors, [], `Unexpected browser errors; failed HTTP paths: ${failedHttpPaths.join(", ")}`);
    await page.close();
  }
});
