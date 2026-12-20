import assert from "node:assert/strict";
import { randomInt } from "node:crypto";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import { UI_LOCALES } from "../../src/ui/copy.js";
import { externalBotCapabilities, renderExternalBotCreate } from "../../src/ui/public/external-bot-create.js";

throw new Error("External Bot browser tests are disabled pending verified operating-system isolation");

const caps = externalBotCapabilities({ ok: true, enabled: true,
  transports: [{ type: "webhook", available: true }, { type: "signal_poll", available: true }],
  tools: ["bot_inbox_claim", "bot_reply", "bot_heartbeat"].map((name) => ({ name, defaultEnabled: true })),
  avatar: { maxLength: 2048, schemes: ["https"] },
});
const escape = (value) => String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const viewports = [[375, 812], [768, 1024], [1024, 768], [1180, 820], [1440, 900], [2560, 1080], [812, 375]];

test("external Bot form stays inside all seven viewports in nine languages", async (t) => {
  const root = path.resolve("src/ui/public");
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://127.0.0.1");
      if (url.pathname === "/favicon.ico") { res.writeHead(204).end(); return; }
      if (url.pathname === "/") {
        const locale = Object.hasOwn(UI_LOCALES, url.searchParams.get("lang")) ? url.searchParams.get("lang") : "en";
        const copy = UI_LOCALES[locale].workbench.rooms;
        const form = renderExternalBotCreate({ copy, capabilities: caps, escape });
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(`<!doctype html><html lang="${locale}"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/assets/styles.css"></head><body><div class="modal-backdrop"><div class="modal-card room-modal-card room-modal-wide" role="dialog"><div class="modal-head hg-hatch"><h3 class="modal-title">${escape(copy.externalBotCreate)}</h3></div>${form}</div></div></body></html>`);
        return;
      }
      const allowed = new Set(["/assets/styles.css", "/assets/fonts/chakra-petch-500.woff2", "/assets/fonts/chakra-petch-600.woff2", "/assets/fonts/chakra-petch-700.woff2"]);
      if (!allowed.has(url.pathname)) { res.writeHead(404).end(); return; }
      const bytes = await readFile(path.join(root, url.pathname.slice("/assets/".length)));
      res.writeHead(200, { "content-type": url.pathname.endsWith(".css") ? "text/css" : "font/woff2" });
      res.end(bytes);
    } catch { res.writeHead(500).end(); }
  });
  let listening = false;
  for (let attempt = 0; attempt < 40 && !listening; attempt += 1) {
    listening = await new Promise((resolve) => {
      const onError = () => resolve(false);
      server.once("error", onError);
      server.listen(randomInt(40000, 60000), "127.0.0.1", () => { server.off("error", onError); resolve(true); });
    });
  }
  assert.ok(listening, "isolated test port is available");
  let browser;
  t.after(async () => { await browser?.close(); server.closeAllConnections?.(); await new Promise((resolve) => server.close(resolve)); });
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  for (const [width, height] of viewports) {
    await page.setViewportSize({ width, height });
    for (const locale of Object.keys(UI_LOCALES)) {
      await page.goto(`http://127.0.0.1:${server.address().port}/?lang=${encodeURIComponent(locale)}`);
      await page.evaluate(() => document.fonts.ready);
      const result = await page.evaluate(() => {
        const rect = document.querySelector("[role=dialog]").getBoundingClientRect();
        const body = document.querySelector(".modal-body");
        return { pageOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
          bodyOverflow: body.scrollWidth > body.clientWidth, rect: { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom } };
      });
      assert.equal(result.pageOverflow, false, `${locale} ${width}x${height}: page overflow`);
      assert.equal(result.bodyOverflow, false, `${locale} ${width}x${height}: form overflow`);
      assert.ok(result.rect.left >= -0.5 && result.rect.right <= width + 0.5 && result.rect.top >= -0.5 && result.rect.bottom <= height + 0.5, `${locale} ${width}x${height}: modal outside viewport`);
    }
  }
  assert.deepEqual(errors, []);
});
