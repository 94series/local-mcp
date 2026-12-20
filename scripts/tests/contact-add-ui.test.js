import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import { buildPairingUri } from "../../src/peers/store.js";

test("contact invite preview and confirmation fit seven viewports", { timeout: 120000 }, async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "lmcp-contact-ui-"));
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  const key = randomUUID();
  const child = spawn(process.execPath, [path.resolve("src/server.js")], {
    cwd: dir, windowsHide: true, stdio: "ignore",
    env: { ...process.env, HOME: dir, USERPROFILE: dir, APPDATA: dir, LOCALAPPDATA: dir, PORT: String(port), HOST: "127.0.0.1", SECRET_KEY: key, CONNECTION_MODE: "tunnel", LOCALMCP_RUNTIME_DIR: dir, LOCAL_CONTROL_ROOTS: dir, LOCALMCP_INSTANCE_ID: `test-${randomUUID()}`, ALLOW_AGENTS: "0" },
  });
  let browser;
  t.after(async () => {
    await browser?.close();
    if (child.exitCode === null) {
      child.kill();
      await new Promise((resolve) => child.once("exit", resolve));
    }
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
  for (const channel of ["msedge", "chrome", undefined]) {
    try { browser = await chromium.launch({ ...(channel ? { channel } : {}), headless: true }); break; } catch {}
  }
  if (!browser) { t.skip("Chromium is unavailable"); return; }
  const context = await browser.newContext();
  await context.addCookies([{ name: cookie[0], value: cookie.slice(1).join("="), url: origin }]);
  const invite = buildPairingUri({ hubId: "external_device", name: "Remote device", platform: "linux", token: "preview-test-token", expiresAt: Date.now() + 60000 });
  for (const [width, height] of [[375,812],[768,1024],[1024,768],[1180,820],[1440,900],[2560,1080],[812,375]]) {
    t.diagnostic(`viewport ${width}x${height}`);
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    await page.setViewportSize({ width, height });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    let joins = 0;
    let updateBody;
    let templateBody;
    if (width === 375) {
      await page.route("**/api/ui/bootstrap?*", async (route) => {
        const response = await route.fetch();
        const body = await response.json();
        body.engines = [{ engine: "codex", installed: true, available: true }, { engine: "claude", installed: true, available: true }, { engine: "not-installed", installed: false, available: false }];
        body.modelsByEngine = {
          codex: { supportsEffort: true, models: [{ id: "model-a", label: "Model A", efforts: ["low", "high"] }], efforts: ["low", "high"] },
          claude: { supportsEffort: false, models: [{ id: "model-b", label: "Model B" }] },
        };
        await route.fulfill({ response, json: body });
      });
      await page.route("**/api/ui/bot-templates", async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        templateBody = route.request().postDataJSON();
        await route.fulfill({ json: { ok: true, template: { name: templateBody.name } } });
      });
      await page.route("**/api/ui/peers", async (route) => {
        const response = await route.fetch();
        const body = await response.json();
        const peer = { deviceId: "ext_test", alias: "Existing contact", contactType: "contact", permission: "readonly", allowedEngines: ["codex", "claude"], contactProfile: { ownerLabel: "Original", defaultEngine: "codex", defaultSessionId: "sess-existing", allowedEngines: ["codex", "claude"], note: "note" } };
        if (Array.isArray(body.devices)) body.devices.push(peer);
        else body.peers = [...(body.peers || []), peer];
        await route.fulfill({ response, json: body });
      });
      await page.route("**/api/peers/ext_test", async (route) => {
        updateBody = route.request().postDataJSON();
        await route.fulfill({ json: { ok: true, peer: { deviceId: "ext_test", alias: updateBody.alias } } });
      });
    }
    await page.route("**/api/peers/join", async (route) => {
      joins++;
      await route.fulfill({ json: { ok: true, peer: { deviceId: "external_device", alias: "Remote device" } } });
    });
    await page.goto(`${origin}/remote/chat`, { waitUntil: "domcontentloaded" });
    await page.locator('[data-action="mobile-switch-tab"][data-mobile-tab="contacts"]').first().evaluate((button) => button.click());
    if (width === 375) {
      await page.locator('[data-action="edit-external-contact"]').click();
      const edit = page.locator("#external-contact-modal");
      await edit.locator("#ext-contact-owner").fill("Updated");
      await edit.locator('button[type="submit"]').click();
      await page.waitForTimeout(500);
      assert.equal(updateBody.contactProfile.ownerLabel, "Updated");
      assert.equal(updateBody.contactProfile.defaultSessionId, "sess-existing");
      assert.deepEqual(updateBody.allowedEngines, ["codex", "claude"]);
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
    await modal.locator("#ext-contact-uri").fill(invite);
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
      await page.locator('[data-action="room-open-templates-modal"]').click();
      const template = page.locator("#room-template-form");
      await template.locator("#tpl-name").fill("Test Bot");
      await template.locator("#tpl-engine").selectOption("claude");
      assert.equal(await template.locator("#tpl-effort-group").isVisible(), false);
      await template.locator("#tpl-engine").selectOption("codex");
      await template.locator("#tpl-model").selectOption("model-a");
      assert.equal(await template.locator("#tpl-effort-group").isVisible(), true);
      await template.locator("#tpl-effort").selectOption("high");
      assert.equal(await template.locator('#tpl-engine option[value="not-installed"]').count(), 0);
      await page.locator('button[form="room-template-form"]').click();
      await page.waitForTimeout(500);
      assert.equal(templateBody.engine, "codex");
      assert.equal(templateBody.defaultModel, "model-a");
      assert.equal(templateBody.defaultEffort, "high");
    }
    assert.deepEqual(errors, []);
    await page.close();
  }
});
