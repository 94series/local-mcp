import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  BOT_TEMPLATE_CATEGORIES,
  BOT_TEMPLATES,
  buildTemplateAutomations,
  getBotTemplate,
  listBotTemplates,
} from "../../src/bots/templates.js";
import { createBotStore } from "../../src/bots/store.js";
import { createBotsHttpHandler } from "../../src/bots/router.js";

test("Orca 24 Bot templates catalog completeness and disabled-by-default schedules", () => {
  assert.equal(BOT_TEMPLATES.length, 24);
  assert.deepEqual([...BOT_TEMPLATE_CATEGORIES], ["coding", "releases", "support", "planning", "ops", "personal"]);
  const ids = new Set(BOT_TEMPLATES.map((t) => t.id));
  assert.equal(ids.size, 24);
  for (const tpl of BOT_TEMPLATES) {
    assert.ok(tpl.name && tpl.line && tpl.watches && tpl.does && tpl.reports);
    assert.equal(tpl.avatar?.kind, "open-bot-avatar");
    for (const s of tpl.schedules) {
      assert.equal(s.enabled, false, `template ${tpl.id} schedule ${s.id} must default off`);
      assert.ok(s.rrule && s.prompt);
    }
    for (const e of tpl.events) {
      assert.equal(e.enabled, false, `template ${tpl.id} event ${e.id} must default off`);
    }
  }
  assert.equal(listBotTemplates({ category: "coding" }).length, 6);
  assert.equal(listBotTemplates({ category: "releases" }).length, 4);
  assert.equal(listBotTemplates({ category: "support" }).length, 4);
  assert.equal(listBotTemplates({ category: "planning" }).length, 4);
  assert.equal(listBotTemplates({ category: "ops" }).length, 2);
  assert.equal(listBotTemplates({ category: "personal" }).length, 4);
  assert.ok(listBotTemplates({ query: "flaky" }).some((t) => t.id === "ci-failures"));
  const tpl = getBotTemplate("dependency-updates");
  const autos = buildTemplateAutomations(tpl);
  assert.ok(autos.length >= 1);
  assert.ok(autos.every((a) => a.enabled === false));
});

test("Bot home folder structure stores SOUL/MEMORY/CLAUDE/memory/automations cleanly", () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "lmcp-orca-b1-"));
  const store = createBotStore({ dataDir: tmp, deviceId: "dev-local" });
  try {
    const bot = store.create({
      botId: "tpl-ci",
      name: "CI Watcher",
      templateId: "ci-failures",
      purpose: "Watch CI checks",
      defaultEngine: "codex",
    });
    const botDir = path.join(tmp, "bots", bot.botId);
    assert.ok(existsSync(path.join(botDir, "bot.json")));
    assert.ok(existsSync(path.join(botDir, "SOUL.md")));
    assert.ok(existsSync(path.join(botDir, "MEMORY.md")));
    assert.ok(existsSync(path.join(botDir, "CLAUDE.md")));
    assert.ok(existsSync(path.join(botDir, "memory")));
    assert.ok(existsSync(path.join(botDir, "automations.json")));
    assert.equal(readFileSync(path.join(botDir, "CLAUDE.md"), "utf8"), "@AGENTS.md\n");
    assert.equal(bot.templateId, "ci-failures");
    assert.equal(bot.firstRun, true);
    const autos = store.readAutomations(bot.botId);
    assert.ok(autos.length >= 2);
    assert.ok(autos.every((a) => a.enabled === false));
    assert.ok(store.readDocument(bot.botId, "SOUL.md").includes("CI Watcher"));
    assert.equal(store.writeMemoryTopic(bot.botId, "flaky.md", "# Flaky\n- test-a\n"), true);
    assert.deepEqual(store.listMemoryTopics(bot.botId), ["flaky.md"]);
    assert.ok(store.readMemoryTopic(bot.botId, "flaky.md").includes("test-a"));
  } finally {
    store.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("Bot router serves GET /api/ui/bots/templates and automations CRUD", async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "lmcp-orca-b1-api-"));
  const store = createBotStore({ dataDir: tmp, deviceId: "dev-local" });
  const handler = createBotsHttpHandler({
    getStore: () => store,
    getOwnerId: () => "owner-1",
    sessionCtl: { getPermissionMode: async () => ({ available: true, mode: "auto", options: [{ id: "auto" }] }) },
    readJsonBody: async (req) => req._body || {},
    sendJson: (res, status, data) => { res.status = status; res.data = data; },
  });
  try {
    const resList = {};
    await handler({ method: "GET" }, resList, new URL("http://127.0.0.1/api/ui/bots/templates"), { isOwner: true });
    assert.equal(resList.status, 200);
    assert.equal(resList.data.total, 24);
    assert.equal(resList.data.templates.length, 24);

    const resCreate = {};
    await handler(
      { method: "POST", _body: { botId: "b1", name: "PR Bot", templateId: "pr-review", defaultEngine: "codex" } },
      resCreate,
      new URL("http://127.0.0.1/api/ui/bots"),
      { isOwner: true }
    );
    assert.equal(resCreate.status, 201);
    assert.equal(resCreate.data.bot.templateId, "pr-review");
    assert.ok(resCreate.data.automations.every((a) => a.enabled === false));

    const resPut = {};
    const nextAutos = resCreate.data.automations.map((a) => ({ ...a, enabled: true }));
    await handler(
      { method: "PUT", _body: { automations: nextAutos } },
      resPut,
      new URL("http://127.0.0.1/api/ui/bots/b1/automations"),
      { isOwner: true }
    );
    assert.equal(resPut.status, 200);
    assert.ok(resPut.data.automations.every((a) => a.enabled === true));
  } finally {
    store.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("THIRD_PARTY_NOTICES.md preserves Lovecast Inc. MIT attribution", () => {
  const notices = readFileSync("THIRD_PARTY_NOTICES.md", "utf8");
  assert.ok(notices.includes("Copyright (c) 2026 Lovecast Inc."));
  assert.ok(notices.includes("MIT License"));
  const tplSrc = readFileSync("src/bots/templates.js", "utf8");
  assert.ok(tplSrc.includes("Copyright (c) 2026 Lovecast Inc."));
});
