import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHmac, randomBytes, randomInt, randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdtempSync, readdirSync, realpathSync, rmdirSync, rmSync, unlinkSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { chromium } from "playwright";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const viewports = [[375, 812], [768, 1024], [1024, 768], [1180, 820], [1440, 900], [2560, 1080], [812, 375]];

function privateSandboxPath(sandboxRoot, namespace) {
  const dir = realpathSync(sandboxRoot);
  const name = process.platform === "win32" || process.platform === "darwin"
    ? `LocalMCP-BotAuthority-Test-${namespace}`
    : `.localmcp-bot-authority-test-${namespace}`;
  return path.join(dir, name);
}

function removePrivateSandbox(directory, sandboxRoot, namespace) {
  assert.equal(path.resolve(directory), path.resolve(privateSandboxPath(sandboxRoot, namespace)));
  if (!existsSync(directory)) return;
  const folder = lstatSync(directory);
  assert.ok(folder.isDirectory() && !folder.isSymbolicLink(), "test authority directory changed");
  const allowed = new Set(["authority.sqlite", "authority.sqlite-wal", "authority.sqlite-shm", "authority.sqlite-journal", ".authority.key"]);
  for (const name of readdirSync(directory)) {
    assert.ok(allowed.has(name), "unexpected file in test authority directory");
    const file = path.join(directory, name);
    const entry = lstatSync(file);
    assert.ok(entry.isFile() && !entry.isSymbolicLink(), "unsafe test authority entry");
    unlinkSync(file);
  }
  rmdirSync(directory);
}

async function reserveTestPort() {
  for (let i = 0; i < 40; i++) {
    const candidate = randomInt(40000, 60000);
    const probe = net.createServer();
    const available = await new Promise((resolve) => {
      probe.once("error", () => resolve(false));
      probe.listen(candidate, "127.0.0.1", () => resolve(true));
    });
    if (available) { await new Promise((resolve) => probe.close(resolve)); return candidate; }
  }
  throw new Error("No isolated test port available");
}

test("real isolated backend supports external Bot UI pairing, polling, reset, revoke, and room membership", { timeout: 300000 }, async (t) => {
  const diagnosticStart = performance.now();
  let diagnosticPhase = "startup";
  const phase = (name) => { diagnosticPhase = name; };
  const diagnosticContext = () => `phase=${diagnosticPhase} elapsed_ms=${Math.round(performance.now() - diagnosticStart)}`;
  const temporary = mkdtempSync(path.join(os.tmpdir(), "localmcp-real-ui-"));
  const namespace = randomBytes(16).toString("hex");
  const privateDir = privateSandboxPath(temporary, namespace);
  assert.equal(existsSync(privateDir), false, "test authority namespace must be new");
  const port = await reserveTestPort();
  const key = `test-${randomUUID()}`;
  const origin = `http://127.0.0.1:${port}`;
  const secretValues = [key];
  const redactionOnly = [];
  let child;
  let browser;
  const serverChunks = [];
  let serverOutputBytes = 0;
  let serverOutputTruncated = false;
  const stopService = async () => {
    if (child && child.exitCode === null && child.signalCode === null) {
      const stopped = new Promise((resolve) => child.once("close", resolve));
      child.kill();
      await stopped;
    }
  };
  t.after(async () => {
    await browser?.close();
    await stopService();
    removePrivateSandbox(privateDir, temporary, namespace);
    assert.equal(realpathSync(path.dirname(temporary)), realpathSync(os.tmpdir()));
    assert.match(path.basename(temporary), /^localmcp-real-ui-/);
    assert.equal(lstatSync(temporary).isSymbolicLink(), false);
    rmSync(temporary, { recursive: true, force: true });
  });
  const safeEnv = {};
  for (const name of [
    "SystemRoot",
    "SYSTEMROOT",
    "WINDIR",
    "ComSpec",
    "PATHEXT",
    "LANG",
    "LC_ALL",
    "SYSTEMDRIVE",
    "HOMEDRIVE",
    "HOMEPATH",
    "USERDOMAIN",
    "USERDOMAIN_ROAMINGPROFILE",
    "USERNAME",
    "LOGONSERVER",
  ]) {
    if (process.env[name]) safeEnv[name] = process.env[name];
  }
  const systemPath = process.platform === "win32" ? path.join(safeEnv.SystemRoot || safeEnv.SYSTEMROOT || "C:\\Windows", "System32") : "/usr/bin:/bin";
  Object.assign(safeEnv, {
    PATH: systemPath, HOME: temporary, USERPROFILE: temporary, APPDATA: temporary, LOCALAPPDATA: temporary,
    CODEX_HOME: temporary, XDG_CONFIG_HOME: temporary, XDG_DATA_HOME: temporary, TEMP: temporary, TMP: temporary, TMPDIR: temporary,
    LOCALMCP_TEST_TEMP_PARENT: os.tmpdir(), LOCALMCP_UI_DB_PATH: path.join(temporary, "ui-cache.sqlite"),
    LOCALMCP_TEST_BOT_NAMESPACE: namespace, LOCALMCP_TEST_ALLOWED_PORT: String(port), LOCALMCP_RUNTIME_DIR: temporary, LOCAL_MCP_DATA_DIR: temporary,
    LOCALMCP_INSTANCE_ID: `bot-ui-${namespace}`, CONNECTION_MODE: "tunnel", HOST: "127.0.0.1", PORT: String(port), MCP_PATH: "/mcp",
    SECRET_KEY: key, PUBLIC_MCP_URL: "https://localmcp.example/mcp", LOCAL_CONTROL_ROOTS: temporary, ALLOW_AGENTS: "1",
    LOCAL_MCP_PEER_DISABLE_UDP_PUNCH: "1", LOCAL_MCP_PEER_DISABLE_DIRECT: "1", LOCAL_MCP_PEER_DISABLE_DISCOVERY: "1",
  });
  const loader = pathToFileURL(path.join(here, "fixtures", "external-bot-test-loader.mjs")).href;
  const networkGuard = pathToFileURL(path.join(here, "fixtures", "external-bot-ui-network-guard.mjs")).href;
  child = spawn(process.execPath, ["--import", networkGuard, "--import", loader, path.join(root, "src", "server.js")], { cwd: temporary, env: safeEnv, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  const captureServerOutput = (chunk) => {
    serverOutputBytes += chunk.length;
    if (serverOutputBytes <= 4 * 1024 * 1024) serverChunks.push(chunk.toString());
    else serverOutputTruncated = true;
  };
  child.stdout.on("data", captureServerOutput);
  child.stderr.on("data", captureServerOutput);
  const ownerHeaders = { "x-secret-key": key, "content-type": "application/json" };
  const json = async (pathname, options = {}) => {
    const response = await fetch(origin + pathname, options);
    let data;
    try { data = await response.json(); } catch { throw new Error("isolated response was not JSON"); }
    return { response, data };
  };
  const consoleMessages = [];
  const consoleErrors = [];
  const blockedOrigins = [];
  try {
    let ready = false;
    for (let i = 0; i < 150; i++) {
      if (child.exitCode !== null || child.signalCode !== null) break;
      try { if ((await fetch(`${origin}/health`)).ok) { ready = true; break; } } catch {}
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(ready, `isolated service failed to start: ${serverChunks.join("")}`);
    phase("owner-auth");
    const anonymous = await fetch(`${origin}/api/ui/bots/external/capabilities`);
    assert.ok([401, 403].includes(anonymous.status), "anonymous owner capabilities must be denied");
    const cap = await json("/api/ui/bots/external/capabilities", { headers: ownerHeaders });
    const bridgeDiag = serverChunks.join("").split(/\r?\n/).filter((l) => l.startsWith("[win-ps-bridge]")).slice(-3).join(" | ");
    assert.ok(cap.response.ok && cap.data?.enabled === true, `isolated owner capability unavailable${bridgeDiag ? ` [${bridgeDiag}]` : ""}`);
    assert.ok(cap.data.transports.some((item) => item.type === "signal_poll" && item.available), "signal polling is unavailable");
    assert.ok(!cap.data.transports.some((item) => item.type === "email" && item.available), "unconfigured email must be unavailable");
    const roomResult = await json("/api/ui/rooms", { method: "POST", headers: ownerHeaders, body: JSON.stringify({ title: "UI integration room" }) });
    assert.ok(roomResult.response.ok && typeof roomResult.data.room?.id === "string", "isolated room creation failed");
    const roomId = roomResult.data.room.id;
    const login = await fetch(`${origin}/api/ui/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key }) });
    assert.equal(login.status, 200, "owner login failed");
    const rawCookie = login.headers.get("set-cookie");
    assert.ok(rawCookie, "owner login cookie missing");
    secretValues.push(rawCookie);
    const cookie = rawCookie.split(";", 1)[0].split("=");
    secretValues.push(cookie.slice(1).join("="));
    browser = await chromium.launch({ headless: true, args: ["--disable-background-networking", "--disable-component-update", "--no-first-run"] });
    const context = await browser.newContext({ locale: "en-US", viewport: { width: 1440, height: 900 }, serviceWorkers: "block" });
    await context.addInitScript(() => localStorage.setItem("lmcp_ui_lang", "en"));
    await context.addCookies([{ name: cookie[0], value: cookie.slice(1).join("="), url: origin }]);
    await context.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      if (url.origin === origin) return route.continue();
      if (url.href === "https://avatar.example/ui.svg") return route.fulfill({ status: 200, contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"></svg>' });
      blockedOrigins.push(url.origin);
      return route.abort("blockedbyclient");
    });
    const page = await context.newPage();
    const diagnosticKey = randomBytes(32);
    const diagnosticGroups = new Map();
    const fingerprint = (value) => createHmac("sha256", diagnosticKey).update(String(value || "")).digest("hex").slice(0, 16);
    const recordDiagnostic = (kind, value, category, location) => {
      const id = fingerprint(value);
      const keyName = `${kind} ${category} ${location} fingerprint=${id}`;
      diagnosticGroups.set(keyName, (diagnosticGroups.get(keyName) || 0) + 1);
      t.diagnostic(`${kind} ${diagnosticContext()} ${category} location=${location} fingerprint=${id}`);
    };
    const safeLocation = (location) => {
      let name = "unknown";
      try {
        const basename = new URL(location?.url || "").pathname.split("/").pop();
        const names = { "app.js": "app", "markdown.js": "markdown", "media-preview.js": "media-preview", "index.html": "index" };
        name = Object.hasOwn(names, basename) ? names[basename] : "unknown";
      } catch {}
      const line = name !== "unknown" && Number.isInteger(location?.lineNumber) && location.lineNumber >= 0 && location.lineNumber < 1000000 ? location.lineNumber + 1 : 0;
      const column = name !== "unknown" && Number.isInteger(location?.columnNumber) && location.columnNumber >= 0 && location.columnNumber < 1000000 ? location.columnNumber + 1 : 0;
      return `${name}:${line}:${column}`;
    };
    const safeStackLocation = (stack) => {
      const match = String(stack || "").match(/(?:^|[\/\\])(app\.js|markdown\.js|media-preview\.js|index\.html)(?:\?[^\s:]*)?:(\d{1,6}):(\d{1,6})/m);
      if (!match) return "unknown:0:0";
      const names = { "app.js": "app", "markdown.js": "markdown", "media-preview.js": "media-preview", "index.html": "index" };
      return `${names[match[1]]}:${Number(match[2])}:${Number(match[3])}`;
    };
    const safeErrorCode = (message) => {
      for (const code of ["ERR_ABORTED", "ERR_BLOCKED_BY_CLIENT", "ERR_CONNECTION_CLOSED", "ERR_CONNECTION_REFUSED", "ERR_FAILED", "ERR_TIMED_OUT"]) {
        if (message.includes(`net::${code}`)) return code;
      }
      return "unknown";
    };
    page.on("console", (message) => {
      const value = message.text();
      consoleMessages.push(value);
      if (message.type() === "error") {
        consoleErrors.push(value);
        const category = value.includes("Failed to load resource") ? "resource" : value.includes("net::ERR_") ? "network" : /WebSocket/i.test(value) ? "websocket" : /EventSource/i.test(value) ? "eventsource" : /timeout/i.test(value) ? "timeout" : "other";
        recordDiagnostic("console-error", value, `category=${category} code=${safeErrorCode(value)}`, safeLocation(message.location()));
      }
    });
    page.on("pageerror", (error) => {
      consoleMessages.push(error.message);
      consoleErrors.push(error.message);
      const names = ["TypeError", "ReferenceError", "SyntaxError", "RangeError", "AbortError", "Error"];
      const messageName = String(error.message || "").match(/^(?:Uncaught\s+)?(TypeError|ReferenceError|SyntaxError|RangeError|AbortError|Error)\b/)?.[1];
      const name = names.includes(error.name) ? error.name : messageName || "unknown";
      recordDiagnostic("page-error", error.message, `name=${name}`, safeStackLocation(error.stack));
    });
    phase("create-viewports");
    await page.goto(`${origin}/remote/chat`, { waitUntil: "domcontentloaded" });
    await page.locator('[data-action="mobile-switch-tab"][data-mobile-tab="contacts"]').first().evaluate((button) => button.click());
    for (const [width, height] of viewports) {
      await page.setViewportSize({ width, height });
      await page.locator('[data-action="open-bot-manager"]').first().click();
      await page.locator('[data-action="create-external-bot"]').click();
      await page.locator("#external-bot-create-form").waitFor();
      const modal = page.locator("#bot-manager-modal");
      const box = await modal.boundingBox();
      assert.ok(box && box.x >= -1 && box.y >= -1 && box.x + box.width <= width + 1 && box.y + box.height <= height + 1, `creation modal outside ${width}x${height}`);
      assert.equal(await page.evaluate(() => {
        const body = document.querySelector("#external-bot-create-form .modal-body");
        return document.documentElement.scrollWidth <= innerWidth + 1 && body.scrollWidth <= body.clientWidth + 1;
      }), true, "creation form overflow");
      await modal.locator('[data-action="close-modals"]').first().click();
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator('[data-action="open-bot-manager"]').first().click();
    await page.locator('[data-action="create-external-bot"]').click();
    await page.locator("#external-bot-name").fill("Isolated external Bot");
    await page.locator("#external-bot-avatar").fill("https://avatar.example/ui.svg");
    await page.locator("#external-bot-advanced > summary").click();
    await page.locator("#external-bot-description").fill("Isolated test profile");
    await page.locator('input[name="transport"][value="webhook"]').uncheck();
    await page.locator('input[name="transport"][value="signal_poll"]').check();
    await page.locator('input[name="tool"][value="read_file"]').check();
    let createRequests = 0;
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/api/ui/bots/external/enrollments" && request.method() === "POST") {
        createRequests++;
      }
    });
    phase("create");
    const createdResponse = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/ui/bots/external/enrollments" && response.request().method() === "POST", { timeout: 110000 });
    await page.locator('#external-bot-create-form button[type="submit"]').click();
    const created = await createdResponse;
    assert.equal(created.status(), 201, "real creation endpoint failed");
    await page.locator("#external-bot-guide").waitFor();
    const guide = await page.locator("#external-bot-guide").inputValue();
    secretValues.push(guide);
    const signalToken = guide.match(/\/signal\/([A-Za-z0-9_-]{43})/)?.[1];
    assert.ok(signalToken, "signal reference missing from pairing guide");
    secretValues.push(signalToken);
    let registration;
    try { registration = JSON.parse(guide.split("\n").find((line) => line.startsWith("{"))); }
    catch { throw new Error("pairing guide did not contain registration data"); }
    assert.ok(typeof registration?.botId === "string" && typeof registration?.enrollToken === "string", "pairing data missing");
    redactionOnly.push(registration.botId);
    secretValues.push(registration.enrollToken);
    phase("pairing");
    const paired = await json("/api/external-bots/enroll", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(registration) });
    assert.ok(paired.response.ok && typeof paired.data.callbackToken === "string", "real pairing failed");
    const botToken = paired.data.callbackToken;
    secretValues.push(botToken);
    phase("bot-auth");
    for (const route of ["/api/ui/bots/external/capabilities", `/api/ui/bots/${encodeURIComponent(registration.botId)}/external`]) {
      const denied = await fetch(`${origin}${route}`, { headers: { authorization: `Bearer ${botToken}` } });
      assert.ok([401, 403].includes(denied.status), "Bot credentials must not grant owner UI access");
    }
    phase("bot-status");
    const duplicate = await fetch(`${origin}/api/external-bots/enroll`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(registration) });
    assert.ok(!duplicate.ok, "pairing token must be single-use");
    const botRpc = async (name, args, token = botToken) => json("/mcp", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
    const heartbeat = await botRpc("bot_heartbeat", {});
    assert.ok(heartbeat.response.ok && heartbeat.data?.result?.structuredContent?.ok === true, "real Bot heartbeat failed");
    const status = await json(`/api/ui/bots/${encodeURIComponent(registration.botId)}/external`, { headers: ownerHeaders });
    assert.equal(status.data?.external?.status, "active", "paired status missing");
    assert.equal(status.data?.external?.online, true, "heartbeat online status missing");
    assert.ok(status.data.external.tools.includes("read_file"), "selected tool scope missing");
    const listed = await json("/api/ui/bots", { headers: ownerHeaders });
    const bot = listed.data?.bots?.find((item) => item.botId === registration.botId);
    assert.ok(listed.response.ok && bot?.runtimeKind === "external", "created external profile is absent");
    assert.equal(bot.name, "Isolated external Bot");
    assert.equal(bot.description, "Isolated test profile");
    assert.equal(bot.avatar, "https://avatar.example/ui.svg");
    const storageCheck = await page.evaluate(async (values) => {
      let saved = JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } });
      if (typeof indexedDB.databases !== "function" || !globalThis.caches) return { inspected: false, leaked: false };
      for (const item of await indexedDB.databases()) {
        if (!item.name) return { inspected: false, leaked: false };
        const db = await new Promise((resolve, reject) => {
          const request = indexedDB.open(item.name);
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(new Error("indexed storage unavailable"));
        });
        try {
          const names = [...db.objectStoreNames];
          if (names.length) {
            const tx = db.transaction(names, "readonly");
            const rows = await Promise.all(names.map((name) => new Promise((resolve, reject) => {
              const request = tx.objectStore(name).getAll();
              request.onsuccess = () => resolve(request.result);
              request.onerror = () => reject(new Error("indexed storage read failed"));
            })));
            saved += JSON.stringify(rows);
          }
        } finally { db.close(); }
      }
      for (const name of await caches.keys()) {
        const cache = await caches.open(name);
        for (const request of await cache.keys()) {
          saved += request.url;
          const response = await cache.match(request);
          if (response) saved += await response.clone().text();
        }
      }
      return { inspected: true, leaked: values.some((value) => value && saved.includes(value)) };
    }, secretValues);
    assert.equal(storageCheck.inspected, true, "browser storage could not be fully inspected");
    assert.equal(storageCheck.leaked, false, "sensitive pairing material was persisted in browser storage");
    await page.locator('#bot-manager-modal [data-action="close-modals"]').first().click();
    assert.equal(await page.locator("#external-bot-guide").count(), 0, "guide remained visible after close");
    for (const [width, height] of viewports) {
      await page.setViewportSize({ width, height });
      await page.locator('[data-action="open-bot-manager"]').first().click();
      await page.locator(`[data-action="open-external-bot-details"][data-bot-id="${registration.botId}"]`).click();
      await page.locator("#external-bot-add-room-form").waitFor();
      const modal = page.locator("#bot-manager-modal");
      const statusText = await modal.locator('[role="status"]').innerText();
      assert.match(statusText, /Paired/);
      assert.match(statusText, /Online/);
      const box = await modal.boundingBox();
      assert.ok(box && box.x >= -1 && box.y >= -1 && box.x + box.width <= width + 1 && box.y + box.height <= height + 1, `modal outside ${width}x${height}`);
      assert.equal(await page.evaluate(() => {
        const body = document.querySelector("#bot-manager-modal .modal-body");
        return document.documentElement.scrollWidth <= innerWidth + 1 && body.scrollWidth <= body.clientWidth + 1;
      }), true, "details overflow");
      await modal.locator('[data-action="close-modals"]').first().click();
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator('[data-action="open-bot-manager"]').first().click();
    await page.locator(`[data-action="open-external-bot-details"][data-bot-id="${registration.botId}"]`).click();
    await page.locator("#external-bot-room").selectOption(roomId);
    phase("room-membership");
    const addedResponse = page.waitForResponse((response) => new URL(response.url()).pathname === `/api/ui/rooms/${roomId}/members` && response.request().method() === "POST", { timeout: 110000 });
    await page.locator('#external-bot-add-room-form button[type="submit"]').click();
    const added = await addedResponse;
    assert.equal(added.status(), 201, "real room membership failed");
    const roomDetail = await json(`/api/ui/rooms/${encodeURIComponent(roomId)}`, { headers: ownerHeaders });
    assert.ok(roomDetail.response.ok && Array.isArray(roomDetail.data.members), "real room detail unavailable");
    const members = roomDetail.data.members.filter((member) => member.botId === registration.botId);
    assert.equal(members.length, 1, "real membership must be unique");
    assert.ok(typeof members[0].alias === "string" && members[0].alias, "Bot alias missing");
    phase("delivery");
    const message = await json(`/api/ui/rooms/${encodeURIComponent(roomId)}/messages`, { method: "POST", headers: ownerHeaders, body: JSON.stringify({ content: `@${members[0].alias} isolated task` }) });
    assert.ok(message.response.ok && Array.isArray(message.data.dispatches) && typeof message.data.dispatches[0]?.deliveryId === "string", "real dispatch receipt missing");
    const deliveryId = message.data.dispatches[0].deliveryId;
    const pending = await json(`/api/external-bots/signal/${signalToken}`);
    assert.equal(pending.data?.count, 1, "signal did not expose pending delivery");
    const claim = await botRpc("bot_inbox_claim", { deliveryId, claimId: "ui-e2e-claim" });
    assert.equal(claim.data?.result?.structuredContent?.delivery?.deliveryId, deliveryId, "Bot could not claim the delivery");
    const replied = await botRpc("bot_reply", { deliveryId, content: "isolated response", status: "done" });
    assert.equal(replied.data?.result?.structuredContent?.status, "done", "Bot reply did not complete");
    const afterReply = await json(`/api/ui/rooms/${encodeURIComponent(roomId)}`, { headers: ownerHeaders });
    assert.ok(JSON.stringify(afterReply.data).includes("isolated response"), "room reply was not persisted");
    phase("reset-poll-revoke");
    await page.locator('[data-action="open-external-bot-details"]').waitFor();
    await page.locator(`[data-action="open-external-bot-details"][data-bot-id="${registration.botId}"]`).click();
    await page.locator('[data-action="external-bot-reset"]').waitFor();
    const resetResponse = page.waitForResponse((response) => new URL(response.url()).pathname === `/api/ui/bots/${registration.botId}/external/reset` && response.request().method() === "POST", { timeout: 110000 });
    await page.locator('[data-action="external-bot-reset"]').click();
    assert.equal((await resetResponse).status(), 200, "reset endpoint failed");
    await page.locator("#external-bot-guide").waitFor();
    const resetGuide = await page.locator("#external-bot-guide").inputValue();
    secretValues.push(resetGuide);
    const resetReg = JSON.parse(resetGuide.split("\n").find((line) => line.startsWith("{")));
    assert.equal(resetReg.botId, registration.botId);
    assert.notEqual(resetReg.enrollToken, registration.enrollToken);
    secretValues.push(resetReg.enrollToken);
    const oldTokenRejected = await fetch(`${origin}/mcp`, { method: "POST", headers: { authorization: `Bearer ${botToken}`, "content-type": "application/json", accept: "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }) });
    assert.equal(oldTokenRejected.status, 401, "old token must be invalidated by reset");
    const rePaired = await json("/api/external-bots/enroll", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(resetReg) });
    assert.equal(rePaired.response.ok, true);
    secretValues.push(rePaired.data.callbackToken);
    // Detail modal status polling should detect Paired and hide the consumed guide
    await page.locator('#bot-manager-modal [role="status"]').getByText(/Paired/).waitFor({ timeout: 15000 });
    assert.equal(await page.locator("#external-bot-guide").count(), 0, "consumed reset guide must disappear after pairing");
    const revokeResponse = page.waitForResponse((response) => new URL(response.url()).pathname === `/api/ui/bots/${registration.botId}/external/revoke` && response.request().method() === "POST", { timeout: 110000 });
    await page.locator('[data-action="external-bot-revoke"]').click();
    assert.equal((await revokeResponse).status(), 200, "revoke endpoint failed");
    await page.locator('#bot-manager-modal [role="status"]').getByText(/Revoked/).waitFor();
    const revokedMcp = await fetch(`${origin}/mcp`, { method: "POST", headers: { authorization: `Bearer ${rePaired.data.callbackToken}`, "content-type": "application/json", accept: "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }) });
    assert.equal(revokedMcp.status, 401, "revoked token must be rejected");
    await page.locator('#bot-manager-modal [data-action="close-modals"]').first().click();

    assert.equal(createRequests, 1, "UI automatically retried creation");
    assert.deepEqual(blockedOrigins, [], "unexpected browser network request was blocked");
    for (const [group, count] of diagnosticGroups) t.diagnostic(`error-group ${group} count=${count}`);
    assert.equal(consoleErrors.length, 0, `browser logged unexpected error(s): ${consoleErrors.slice(0, 3).join(" | ")}`);
    phase("lost-response");
    let committedStatus = 0;
    await page.route("**/api/ui/bots/external/enrollments", async (route) => {
      const actual = await route.fetch();
      committedStatus = actual.status();
      await route.abort("failed");
    });
    await page.locator('[data-action="open-bot-manager"]').first().click();
    await page.locator('[data-action="create-external-bot"]').click();
    await page.locator("#external-bot-name").fill("Lost response Bot");
    await page.locator('input[name="transport"][value="webhook"]').uncheck();
    await page.locator('input[name="transport"][value="signal_poll"]').check();
    await page.locator('#external-bot-create-form button[type="submit"]').click();
    await page.locator('#bot-manager-modal [role="alert"]').waitFor();
    assert.equal(committedStatus, 201, "failure case did not reach real backend");
    await page.waitForTimeout(500);
    assert.equal(createRequests, 2, "UI retried after losing a successful response");
    assert.equal(await page.locator('#external-bot-create-form button[type="submit"]').count(), 0, "uncertain creation allowed another submit");
    const afterLoss = await json("/api/ui/bots", { headers: ownerHeaders });
    assert.equal(afterLoss.data?.bots?.filter((item) => item.name === "Lost response Bot").length, 1, "lost response created an unexpected number of Bots");
    assert.ok(consoleErrors.every((message) => /net::ERR_FAILED/.test(message)), "unexpected browser error during intentional disconnect");
    assert.equal(consoleMessages.some((message) => secretValues.some((secret) => secret && message.includes(secret))), false, "sensitive pairing material reached browser logs");
    assert.equal(existsSync(path.join(temporary, "ui-cache.sqlite")), true, "isolated ui-cache.sqlite was not used");
    const realProfile = os.userInfo().homedir;
    const leakedAuthorityDir = process.platform === "win32"
      ? path.join(realProfile, "AppData", "Local", `LocalMCP-BotAuthority-Test-${namespace}`)
      : process.platform === "darwin"
        ? path.join(realProfile, "Library", "Application Support", `LocalMCP-BotAuthority-Test-${namespace}`)
        : path.join(realProfile, `.localmcp-bot-authority-test-${namespace}`);
    assert.equal(existsSync(leakedAuthorityDir), false, "real user profile must never receive test private authority");
    await stopService();
    assert.equal(serverOutputTruncated, false, "service output exceeded the in-memory inspection limit");
    const serverOutput = serverChunks.join("");
    assert.equal(secretValues.some((secret) => secret && serverOutput.includes(secret)), false, "sensitive pairing material reached service logs");
  } catch (error) {
    let message = String(error?.message || "isolated UI verification failed");
    for (const secret of [...secretValues, ...redactionOnly].filter(Boolean)) message = message.replaceAll(secret, "[redacted]");
    throw new Error(message);
  }
});
