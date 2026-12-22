import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomInt, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";
import { validateAvatar } from "../../src/ui/public/bot-avatar-runtime.js";
import {
  BOT_AVATAR_GALLERY,
  BOT_AVATAR_PALETTE,
  BOT_AVATAR_STATES,
  randomBotAvatar,
  seedBotAvatar,
} from "../../src/ui/public/bot-avatar-gallery.js";
import {
  mapBotRuntimeToAvatarState,
  normalizeBotAvatar,
  validateAvatarUpload,
} from "../../src/bots/avatar.js";
import { createBotStore } from "../../src/bots/store.js";
import { createBotsHttpHandler } from "../../src/bots/router.js";
import { externalBotCapabilities, externalBotCreatePayload, renderExternalBotCreate } from "../../src/ui/public/external-bot-create.js";
import { UI_LOCALES } from "../../src/ui/copy.js";

test("open-bot-avatar gallery ships 16 validated shapes and deterministic name seeding", () => {
  assert.equal(BOT_AVATAR_GALLERY.length, 16);
  for (const shape of BOT_AVATAR_GALLERY) {
    const res = validateAvatar(shape);
    assert.equal(res.ok, true, `gallery shape ${shape.id} must validate`);
  }
  const seededA = seedBotAvatar("Arbiter Bot");
  const seededB = seedBotAvatar("Arbiter Bot");
  assert.deepEqual(seededA, seededB);
  assert.equal(seededA.kind, "open-bot-avatar");
  assert.equal(seededA.material, "flat");
  assert.ok(BOT_AVATAR_PALETTE.some((item) => item.value === seededA.color));

  const rand = randomBotAvatar({ excludeShapeId: seededA.definition.id, excludeColor: seededA.color });
  assert.equal(rand.kind, "open-bot-avatar");
  assert.equal(rand.material, "flat");
  assert.notEqual(rand.definition.id, seededA.definition.id);
});

test("bot avatar validation, upload magic bytes, and bot_runtime state mapping", async () => {
  const validDef = BOT_AVATAR_GALLERY[0];
  const normalized = normalizeBotAvatar({ kind: "open-bot-avatar", definition: validDef, color: "#1FBF68", material: "flat" });
  assert.equal(normalized.color, "#1fbf68");
  assert.equal(normalized.material, "flat");
  assert.equal(normalizeBotAvatar("https://example.com/a.png"), "https://example.com/a.png");
  assert.equal(normalizeBotAvatar("/api/ui/bots/avatars/0123456789abcdef0123456789abcdef.png"), "/api/ui/bots/avatars/0123456789abcdef0123456789abcdef.png");
  assert.throws(() => normalizeBotAvatar("http://example.com/a.png"));
  assert.throws(() => normalizeBotAvatar("data:image/png;base64,abc"));
  assert.throws(() => normalizeBotAvatar({ version: 1, id: "bad", name: "Bad", body: { path: "" }, eyes: { x: 50, y: 50, spacing: 10, scale: 1 } }));

  const tinyPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
  assert.equal(validateAvatarUpload({ dataBase64: tinyPng.toString("base64"), mimeType: "image/png" }).ext, "png");
  assert.throws(() => validateAvatarUpload({ dataBase64: Buffer.from("<svg></svg>").toString("base64"), mimeType: "image/svg+xml" }));

  const now = 1_000_000;
  assert.equal(mapBotRuntimeToAvatarState({ bot: { enabled: true }, now }), "idle");
  assert.equal(mapBotRuntimeToAvatarState({ bot: { enabled: false }, now }), "blocked");
  assert.equal(mapBotRuntimeToAvatarState({ bot: { enabled: true }, delivery: { status: "failed" }, now }), "blocked");
  assert.equal(mapBotRuntimeToAvatarState({ bot: { enabled: true }, delivery: { status: "queued" }, now }), "waiting");
  assert.equal(mapBotRuntimeToAvatarState({ bot: { enabled: true }, session: { status: "waiting" }, now }), "waiting");
  assert.equal(mapBotRuntimeToAvatarState({ bot: { enabled: true }, runtime: { state: { memoryDistill: { status: "running" } } }, now }), "thinking");
  assert.equal(mapBotRuntimeToAvatarState({ bot: { enabled: true }, member: { status: "arbitrating" }, now }), "thinking");
  assert.equal(mapBotRuntimeToAvatarState({ bot: { enabled: true }, delivery: { status: "running", task_id: "t1" }, now }), "working");
  assert.equal(mapBotRuntimeToAvatarState({ bot: { enabled: true }, delivery: { status: "completed", updated_at: now - 5000 }, now }), "done");
  assert.equal(mapBotRuntimeToAvatarState({ bot: { enabled: true }, delivery: { status: "completed", updated_at: now - 60000 }, now }), "idle");

  const dir = mkdtempSync(path.join(os.tmpdir(), "lmcp-bot-avatar-store-"));
  try {
    const store = createBotStore({ dataDir: dir, deviceId: "home", now: () => now });
    const handler = createBotsHttpHandler({
      getStore: async () => store,
      getOwnerId: () => "owner-1",
      sessionCtl: {
        getPermissionMode: async () => ({ available: true, live: true, mode: "on-request", options: [{ id: "on-request" }] }),
        resolveSessionTarget: (key) => ({ session: key === "codex:s1" ? { engine: "codex", sessionId: "s1", status: "running" } : null }),
      },
      getTask: () => null,
      readJsonBody: async (req) => req.body,
      sendJson: (res, status, payload) => { res.status = status; res.payload = payload; },
    });
    const call = async (method, uri, body) => {
      const res = { _lmcpUiHeaders: {}, writeHead(s, h) { this.status = s; this.headers = h; }, end(b) { this.raw = b; } };
      await handler({ method, body }, res, new URL(uri, "http://localhost"), { isOwner: true });
      return res;
    };
    const created = await call("POST", "/api/ui/bots", {
      botId: "b1",
      name: "Builder",
      avatar: normalized,
      defaultEngine: "codex",
      permissions: { engineModes: { codex: "on-request" } },
    });
    assert.equal(created.status, 201);
    assert.deepEqual(created.payload.bot.avatar, normalized);
    await call("POST", "/api/ui/bots/b1/bind", { sessionKey: "codex:s1", pointerRevision: 0 });
    const listRes = await call("GET", "/api/ui/bots");
    assert.equal(listRes.status, 200);
    assert.equal(listRes.payload.bots[0].avatarState, "working");
    const uploadRes = await call("POST", "/api/ui/bots/avatar-upload", { dataBase64: `data:image/png;base64,${tinyPng.toString("base64")}`, mimeType: "image/png" });
    assert.equal(uploadRes.status, 201);
    assert.match(uploadRes.payload.url, /^\/api\/ui\/bots\/avatars\/[a-f0-9]+\.png$/);
    const getImg = await call("GET", uploadRes.payload.url);
    assert.equal(getImg.status, 200);
    assert.equal(getImg.headers["Content-Security-Policy"], "default-src 'none'");
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("external bot form collapses advanced settings and allows 1-click signal_poll defaults", () => {
  const caps = externalBotCapabilities({
    ok: true,
    enabled: true,
    transports: [{ type: "webhook", available: true }, { type: "signal_poll", available: true }],
    tools: [{ name: "bot_inbox_claim", defaultEnabled: true }, { name: "bot_reply", defaultEnabled: true }],
    avatar: { maxLength: 2048, schemes: ["https"] },
  });
  const copy = UI_LOCALES.zh.workbench.rooms;
  const escape = (v) => String(v ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
  const html = renderExternalBotCreate({ copy, capabilities: caps, escape });
  assert.match(html, /<details id="external-bot-advanced" class="external-bot-advanced">/);
  assert.doesNotMatch(html, /<details id="external-bot-advanced"[^>]*\bopen\b/);
  assert.match(html, /data-oba-picker="1"/);
  assert.doesNotMatch(html, /oba-material-row|bot-avatar-select-material/);

  const oldFormData = globalThis.FormData;
  globalThis.FormData = class {
    constructor(values) { this.values = values; }
    get(name) { const v = this.values[name]; return Array.isArray(v) ? v[0] : v ?? null; }
    getAll(name) { const v = this.values[name]; return v === undefined ? [] : Array.isArray(v) ? v : [v]; }
  };
  try {
    const payload = externalBotCreatePayload({
      name: "Simple External",
      avatar: "",
      avatarConfig: JSON.stringify(seedBotAvatar("Simple External")),
      description: "",
      transport: "signal_poll",
      "priority:signal_poll": "2",
      tool: ["bot_inbox_claim", "bot_reply"],
    }, caps, "req-1");
    assert.deepEqual(payload.transports, [{ type: "signal_poll" }]);
    assert.equal(payload.avatar.kind, "open-bot-avatar");
  } finally {
    globalThis.FormData = oldFormData;
  }
});

test("real UI renders open-bot-avatar picker, 4 template presets, state transitions, and zero console errors", { timeout: 120000 }, async (t) => {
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
  Object.assign(env, {
    PATH: process.platform === "win32" ? path.join(systemRoot, "System32") : "/usr/bin:/bin",
    HOME: dir, USERPROFILE: dir, APPDATA: dir, LOCALAPPDATA: dir, CODEX_HOME: dir, XDG_CONFIG_HOME: dir, XDG_DATA_HOME: dir,
    TEMP: dir, TMP: dir, TMPDIR: dir, LOCALMCP_TEST_TEMP_PARENT: os.tmpdir(), LOCALMCP_UI_DB_PATH: path.join(dir, "ui-cache.sqlite"),
    PORT: String(port), HOST: "127.0.0.1", SECRET_KEY: key, CONNECTION_MODE: "tunnel", LOCALMCP_RUNTIME_DIR: dir,
    LOCAL_MCP_DATA_DIR: dir, LOCAL_CONTROL_ROOTS: dir, LOCALMCP_INSTANCE_ID: `test-${randomUUID()}`, ALLOW_AGENTS: "0",
    LOCAL_MCP_PEER_DISABLE_UDP_PUNCH: "1", LOCAL_MCP_PEER_DISABLE_DIRECT: "1", LOCAL_MCP_PEER_DISABLE_DISCOVERY: "1",
  });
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
  const context = await browser.newContext({ locale: "zh-CN", viewport: { width: 1280, height: 860 } });
  await context.addInitScript(() => localStorage.setItem("lmcp_ui_lang", "zh"));
  await context.addCookies([{ name: cookie[0], value: cookie.slice(1).join("="), url: origin }]);
  const page = await context.newPage();
  const errors = [];
  page.on("console", (msg) => { if (msg.type() === "error") errors.push(msg.text()); });
  page.on("pageerror", (err) => errors.push(err.message));

  let botListState = "working";
  let savedBotPayload = null;
  const initialBot = {
    botId: "bot-demo-1",
    name: "Worker Bot",
    avatar: seedBotAvatar("Worker Bot"),
    defaultEngine: "codex",
    enabled: true,
    runtime: { engine: "codex", sessionId: "sess-1" },
    avatarState: "working",
  };
  await page.route("**/api/ui/bots**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.pathname === "/api/ui/bots/external/capabilities") {
      return route.fulfill({
        json: {
          ok: true,
          enabled: true,
          transports: [{ type: "webhook", available: true }, { type: "signal_poll", available: true }],
          tools: [{ name: "bot_inbox_claim", defaultEnabled: true }, { name: "bot_reply", defaultEnabled: true }],
          avatar: { maxLength: 2048, schemes: ["https"] },
        },
      });
    }
    if (url.pathname === "/api/ui/bots/permission-options") {
      return route.fulfill({ json: { ok: true, available: true, live: true, mode: "on-request", options: [{ id: "on-request", label: "On request" }] } });
    }
    if (url.pathname === "/api/ui/bots" && req.method() === "GET") {
      return route.fulfill({ json: { ok: true, bots: [{ ...initialBot, avatarState: botListState }] } });
    }
    if (url.pathname === "/api/ui/bots" && req.method() === "POST") {
      savedBotPayload = req.postDataJSON();
      return route.fulfill({ status: 201, json: { ok: true, bot: { ...savedBotPayload, botId: savedBotPayload.botId || "bot-new", enabled: true }, runtime: {} } });
    }
    if (url.pathname.endsWith("/documents") && req.method() === "PUT") {
      return route.fulfill({ json: { ok: true, changed: true, content: "" } });
    }
    return route.continue();
  });

  const shotDir = process.env.LMCP_AVATAR_SHOT_DIR ? path.resolve(process.env.LMCP_AVATAR_SHOT_DIR) : "";
  if (shotDir) mkdirSync(shotDir, { recursive: true });

  await page.goto(`${origin}/remote/chat`, { waitUntil: "domcontentloaded" });
  await page.locator('[data-action="mobile-switch-tab"][data-mobile-tab="contacts"]').first().evaluate((b) => b.click());
  await page.locator('[data-contact-key="bot:bot-demo-1"]').waitFor();
  assert.equal(await page.locator('[data-contact-key="bot:bot-demo-1"] [data-oba-avatar]').getAttribute("data-oba-state"), "working");
  await page.waitForSelector('[data-contact-key="bot:bot-demo-1"] [data-oba-avatar] canvas');
  if (shotDir) await page.screenshot({ path: path.join(shotDir, "contacts-bot-list.png") });

  // Open templates modal via session pane More menu (group scope strip is hidden in preview) and verify 4 preset cards
  await page.locator('[data-action="mobile-switch-tab"][data-mobile-tab="messages"]').first().evaluate((b) => b.click());
  await page.locator('[data-action="toggle-session-pane-menu"]').first().click();
  await page.locator('[data-action="room-open-templates-modal"]').first().click();
  await page.locator(".room-modal-card .tpl-preset-card").first().waitFor();
  assert.equal(await page.locator(".room-modal-card .tpl-preset-card").count(), 4);
  if (shotDir) await page.screenshot({ path: path.join(shotDir, "templates-presets.png") });
  await page.locator('.room-modal-card [data-action="close-modals"]').first().click();
  await page.locator(".room-modal-card").waitFor({ state: "detached" });
  await page.locator('[data-action="mobile-switch-tab"][data-mobile-tab="contacts"]').first().evaluate((b) => b.click());

  // Open Bot Manager -> Create Bot -> verify 16 shapes, 11 colors, name seed, shuffle
  await page.locator('[data-action="open-bot-manager"]').first().click();
  await page.locator('#bot-manager-modal [data-action="create-bot"]').click();
  await page.locator("#bot-editor-form").waitFor();
  assert.equal(await page.locator('#bot-editor-form [data-action="bot-avatar-select-shape"]').count(), 16);
  assert.equal(await page.locator('#bot-editor-form [data-action="bot-avatar-select-color"]').count(), 11);

  await page.locator("#bot-name").fill("Rocket Reviewer");
  const seededVal = await page.locator('#bot-editor-form input[name="avatarConfig"]').inputValue();
  await page.locator("#bot-name").fill("Another Name");
  const seededVal2 = await page.locator('#bot-editor-form input[name="avatarConfig"]').inputValue();
  assert.notEqual(seededVal, seededVal2, "name-seeded avatar updates while clean");

  await page.locator('#bot-editor-form [data-action="bot-avatar-select-shape"][data-shape-id="rocket"]').click();
  await page.locator('#bot-editor-form [data-action="bot-avatar-select-color"][data-color="#1fbf68"]').click();
  const pickedCfg = JSON.parse(await page.locator('#bot-editor-form input[name="avatarConfig"]').inputValue());
  assert.equal(pickedCfg.definition.id, "rocket");
  assert.equal(pickedCfg.color, "#1fbf68");
  assert.equal(pickedCfg.material, "flat");
  if (shotDir) await page.screenshot({ path: path.join(shotDir, "bot-avatar-picker.png") });

  await page.locator('#bot-editor-form [data-action="bot-avatar-shuffle"]').click();
  await page.locator('#bot-manager-modal [data-action="close-modals"]').first().click();
  await page.locator("#bot-manager-modal").waitFor({ state: "detached" });

  // Open External Bot form -> verify advanced settings collapsed by default
  await page.locator('[data-action="open-bot-manager"]').first().click();
  await page.locator('[data-action="create-external-bot"]').click();
  await page.locator("#external-bot-create-form").waitFor();
  const isAdvOpen = await page.locator("#external-bot-advanced").evaluate((el) => el.open);
  assert.equal(isAdvOpen, false);
  if (shotDir) await page.screenshot({ path: path.join(shotDir, "external-bot-collapsed.png") });
  await page.locator('#bot-manager-modal [data-action="close-modals"]').first().click();
  await page.locator("#bot-manager-modal").waitFor({ state: "detached" });

  // Verify 1-click preset template creation from Arbiter card via session pane More menu
  await page.locator('[data-action="mobile-switch-tab"][data-mobile-tab="messages"]').first().evaluate((b) => b.click());
  await page.locator('[data-action="toggle-session-pane-menu"]').first().click();
  await page.locator('[data-action="room-open-templates-modal"]').first().click();
  const tplSavedPromise = page.waitForResponse((res) => res.url().endsWith("/api/ui/bot-templates") && res.request().method() === "POST");
  await page.locator('.room-modal-card [data-action="room-create-preset-template"][data-preset="arbiter"]').click();
  const tplSavedRes = await tplSavedPromise;
  assert.equal(tplSavedRes.status(), 201);
  await page.locator(".room-modal-card .room-tpl-row").first().waitFor();
  await page.locator('.room-modal-card [data-action="close-modals"]').first().click();
  await page.locator('[data-action="mobile-switch-tab"][data-mobile-tab="contacts"]').first().evaluate((b) => b.click());

  // Verify state transition on Bot list (working -> done -> blocked)
  for (const nextState of ["done", "blocked", "idle", "thinking", "waiting"]) {
    botListState = nextState;
    await page.locator('[data-action="open-bot-manager"]').first().click();
    await page.locator("#bot-manager-modal [data-oba-avatar]").first().waitFor();
    assert.equal(await page.locator("#bot-manager-modal [data-oba-avatar]").first().getAttribute("data-oba-state"), nextState);
    if (nextState === "done" && shotDir) {
      await page.screenshot({ path: path.join(shotDir, "bot-manager-done.png") });
    }
    await page.locator('#bot-manager-modal [data-action="close-modals"]').first().click();
    await page.locator("#bot-manager-modal").waitFor({ state: "detached" });
  }

  assert.deepEqual(errors, []);
});
