import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomInt, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";

test("external Bot creation keeps one-time guide private and stops on uncertain delivery", { timeout: 120000 }, async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "lmcp-external-ui-"));
  let port = 0;
  for (let attempt = 0; attempt < 40 && !port; attempt += 1) {
    const candidate = randomInt(40000, 60000);
    const probe = net.createServer();
    const available = await new Promise((resolve) => {
      probe.once("error", () => resolve(false));
      probe.listen(candidate, "127.0.0.1", () => resolve(true));
    });
    if (available) { port = candidate; await new Promise((resolve) => probe.close(resolve)); }
  }
  assert.ok(port, "isolated test port is available");
  const key = randomUUID();
  const env = {};
  for (const name of ["SystemRoot", "SYSTEMROOT", "WINDIR", "ComSpec", "PATHEXT"]) if (process.env[name]) env[name] = process.env[name];
  const systemRoot = env.SystemRoot || env.SYSTEMROOT || "C:\\Windows";
  Object.assign(env, { PATH: process.platform === "win32" ? path.join(systemRoot, "System32") : "/usr/bin:/bin",
    HOME: dir, USERPROFILE: dir, APPDATA: dir, LOCALAPPDATA: dir, CODEX_HOME: dir, XDG_CONFIG_HOME: dir, XDG_DATA_HOME: dir,
    TEMP: dir, TMP: dir, TMPDIR: dir, LOCALMCP_TEST_TEMP_PARENT: os.tmpdir(), LOCALMCP_UI_DB_PATH: path.join(dir, "ui-cache.sqlite"),
    PORT: String(port), HOST: "127.0.0.1", SECRET_KEY: key, CONNECTION_MODE: "tunnel", LOCALMCP_RUNTIME_DIR: dir,
    LOCAL_MCP_DATA_DIR: dir, LOCAL_CONTROL_ROOTS: dir, LOCALMCP_INSTANCE_ID: `test-${randomUUID()}`, ALLOW_AGENTS: "0",
    LOCAL_MCP_PEER_DISABLE_UDP_PUNCH: "1", LOCAL_MCP_PEER_DISABLE_DIRECT: "1", LOCAL_MCP_PEER_DISABLE_DISCOVERY: "1" });
  const bootstrap = pathToFileURL(path.resolve("scripts/tests/fixtures/external-bot-sandbox-bootstrap.mjs")).href;
  const child = spawn(process.execPath, ["--import", bootstrap, path.resolve("src/server.js")], { cwd: dir, windowsHide: true, stdio: "ignore", env });
  let browser;
  t.after(async () => {
    await browser?.close();
    if (child.exitCode === null) { child.kill(); await new Promise((resolve) => child.once("exit", resolve)); }
    rmSync(dir, { recursive: true, force: true });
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
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ locale: "en-US", viewport: { width: 1440, height: 900 } });
  await context.addInitScript(() => localStorage.setItem("lmcp_ui_lang", "en"));
  await context.addCookies([{ name: cookie[0], value: cookie.slice(1).join("="), url: origin }]);
  const secret = `guide-marker-${randomUUID()}`;
  const bearer = `bearer-marker-${randomUUID()}`;
  let mode = "success";
  let posts = 0;
  let created = false;
  let addedBot = "";
  const messages = [];
  const errors = [];
  const page = await context.newPage();
  page.on("console", (message) => { messages.push(message.text()); if (message.type() === "error") errors.push(message.text()); });
  page.on("pageerror", (error) => { messages.push(error.message); errors.push(error.message); });
  await page.route("**/api/ui/bots**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.pathname === "/api/ui/bots/external/capabilities") return route.fulfill({ json: { ok: true, enabled: true, transports: [{ type: "webhook", available: true }], tools: [{ name: "bot_reply", defaultEnabled: true }], avatar: { maxLength: 2048, schemes: ["https"] } } });
    if (url.pathname === "/api/ui/bots/external/enrollments" && req.method() === "POST") {
      posts += 1;
      if (mode === "abort") return route.abort("failed");
      if (mode === "failure") return route.fulfill({ status: 400, json: { ok: false, error: secret } });
      created = true;
      return route.fulfill({ status: 201, json: { ok: true, bot: { botId: "remote-1" }, guide: secret, expiresAt: Date.now() + 60000 } });
    }
    if (url.pathname === "/api/ui/bots/remote-1/external" && req.method() === "GET") return route.fulfill({ json: { ok: true, bot: { botId: "remote-1" }, external: { status: "active", online: true } } });
    if (url.pathname === "/api/ui/bots" && req.method() === "GET") return route.fulfill({ json: { ok: true, bots: created ? [{ botId: "remote-1", name: "External example", runtimeKind: "external" }] : [] } });
    return route.continue();
  });
  await page.route("**/api/ui/rooms**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.pathname === "/api/ui/rooms" && req.method() === "GET") return route.fulfill({ json: { ok: true, rooms: [{ id: "room-1", title: "Test room" }], templates: [] } });
    if (url.pathname === "/api/ui/rooms/room-1/members" && req.method() === "POST") { addedBot = req.postDataJSON().botId; return route.fulfill({ status: 201, json: { ok: true, member: { botId: addedBot } } }); }
    return route.continue();
  });
  await page.goto(`${origin}/remote/chat`);
  await page.locator('[data-action="mobile-switch-tab"][data-mobile-tab="contacts"]').first().evaluate((button) => button.click());
  const create = async () => {
    await page.locator('[data-action="open-bot-manager"]').first().click();
    await page.locator('[data-action="create-external-bot"]').click();
    await page.locator('#external-bot-name').fill('External example');
    await page.locator('#external-bot-advanced > summary').click();
    await page.locator('#external-bot-webhook').fill('https://example.test/wake');
    await page.locator('#external-bot-bearer').fill(bearer);
    await page.locator('#external-bot-create-form button[type="submit"]').click();
  };
  await create();
  await page.locator("#external-bot-guide").waitFor();
  assert.equal(await page.locator("#external-bot-guide").inputValue(), secret);
  const saved = await page.evaluate(() => JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }));
  assert.equal(saved.includes(secret), false, "guide must not be persisted");
  assert.equal(saved.includes(bearer), false, "transport credential must not be persisted");
  await page.locator('#bot-manager-modal [data-action="close-modals"]').first().click();
  assert.equal(await page.locator("#external-bot-guide").count(), 0);
  for (const [width, height] of [[375, 812], [768, 1024], [1024, 768], [1180, 820], [1440, 900], [2560, 1080], [812, 375]]) {
    await page.setViewportSize({ width, height });
    await page.locator('[data-action="open-bot-manager"]').first().click();
    await page.locator('#bot-manager-modal').waitFor({ state: "visible" });
    const detailLoaded = page.waitForResponse((response) => response.url().endsWith("/api/ui/bots/remote-1/external") && response.request().method() === "GET");
    await page.locator('#bot-manager-modal [data-action="open-external-bot-details"]').click();
    await detailLoaded;
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.locator('#bot-manager-modal [data-action="external-bot-reset"]').waitFor({ state: "visible" });
    assert.equal(await page.locator('#external-bot-add-room-form').count(), 0);
    const box = await page.locator('#bot-manager-modal').boundingBox();
    assert.ok(box && box.x >= -1 && box.y >= -1 && box.x + box.width <= width + 1 && box.y + box.height <= height + 1, `details outside ${width}x${height}: ${JSON.stringify(box)}`);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
    await page.locator('#bot-manager-modal [data-action="close-modals"]').first().click();
    await page.locator('#bot-manager-modal').waitFor({ state: "detached" });
  }
  assert.deepEqual(errors, [], "successful product flow must not log console errors");
  assert.equal(addedBot, "");
  for (mode of ["abort", "failure"]) {
    const before = posts;
    await create();
    await page.locator('#bot-manager-modal [role="alert"]').waitFor();
    assert.equal(posts, before + 1, "uncertain creation must not retry automatically");
    assert.equal(await page.locator('#external-bot-create-form button[type="submit"]').count(), 0);
    assert.equal((await page.locator("#bot-manager-modal").innerText()).includes(secret), false, "server errors must not reveal secrets");
    await page.locator('#bot-manager-modal [data-action="close-modals"]').first().click();
  }
  assert.equal(messages.some((message) => message.includes(secret)), false, "guide must not reach browser logs");
  assert.equal(messages.some((message) => message.includes(bearer)), false, "transport credential must not reach browser logs");
});
