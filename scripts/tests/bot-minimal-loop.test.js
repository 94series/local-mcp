import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { randomInt, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { chromium } from "playwright";
import { createRuntimeConfig } from "../../src/core/config.js";
import { createAuthService } from "../../src/core/auth.js";
import { createAuditLogger } from "../../src/core/audit.js";
import { createAgentHub } from "../../src/agents/hub.js";
import { createUiRouter } from "../../src/ui/api.js";
import { createToolRegistry } from "../../src/tools/registry.js";
import { createExternalBotAuthority } from "../../src/bots/external-authority.js";
import { authenticateExternalBotBearer } from "../../src/bots/auth.js";
import { handleClassicStatelessRpc, readRpcBody } from "../../src/core/protocol.js";

async function listenIsolated(server) {
  for (let i = 0; i < 40; i += 1) {
    const port = randomInt(40000, 60000);
    const ok = await new Promise((resolve) => {
      const fail = () => resolve(false);
      server.once("error", fail);
      server.listen(port, "127.0.0.1", () => {
        server.off("error", fail);
        resolve(true);
      });
    });
    if (ok) return port;
  }
  throw new Error("No isolated port available");
}

test("minimal bot UI, engine config copy, top pinning, agent bot_create/dispatch, and email wake E2E", { timeout: 120000 }, async (t) => {
  const root = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), "lmcp-bot-minimal-loop-")));
  const projA = path.join(root, "proj-alpha");
  const projB = path.join(root, "proj-beta");
  mkdirSync(projA, { recursive: true });
  mkdirSync(projB, { recursive: true });

  const db = new DatabaseSync(":memory:");
  const privateStore = {
    db,
    verify() {},
    seal: (v) => `sealed:${Buffer.from(v).toString("base64")}`,
    unseal: (v) => Buffer.from(v.slice(7), "base64").toString(),
  };
  const authority = createExternalBotAuthority(privateStore);
  const sentEmails = [];
  const dispatchedCalls = [];
  const sessionTurns = new Map();

  const fakeCodexProvider = {
    probe: () => ({
      engine: "codex",
      available: true,
      installed: true,
      cliInstalled: true,
      cliReady: true,
      appServerSupported: true,
      transport: "codex_app_server",
    }),
    dispatch: async (args) => {
      dispatchedCalls.push(args);
      const sessionId = args.targetId && args.targetId !== "codex" ? args.targetId : `sess-${dispatchedCalls.length}`;
      const promptText = String(args.prompt || args.message || "");
      const reply = `BotAck(${sessionId}): received "${promptText.slice(-60)}" in ${args.cwd}`;
      const list = sessionTurns.get(sessionId) || [];
      list.push(
        { kind: "user", seq: list.length + 1, text: promptText },
        { kind: "assistant", seq: list.length + 2, text: reply }
      );
      sessionTurns.set(sessionId, list);
      return {
        status: "completed",
        sessionId,
        initialOutput: reply,
        summary: reply,
        transport: "codex_app_server",
      };
    },
  };

  let hub;
  let router;
  let server;
  let browser;
  let registry;

  t.after(async () => {
    await browser?.close();
    if (server) await new Promise((resolve) => server.close(resolve));
    router?.close();
    await hub?.close?.();
    db.close();
    rmSync(root, { recursive: true, force: true });
  });

  const secretKey = `secret-${randomUUID()}`;
  const config = createRuntimeConfig({
    cwd: root,
    env: {
      HOME: root,
      USERPROFILE: root,
      LOCALMCP_RUNTIME_DIR: root,
      LOCAL_MCP_DATA_DIR: path.join(root, "data"),
      LOCAL_CONTROL_ROOTS: `${projA}${path.delimiter}${projB}`,
      SECRET_KEY: secretKey,
      ALLOW_AGENTS: "1",
      LOCALMCP_INSTANCE_ID: "minimal-loop-test",
      SENSITIVE_PATH_GUARD: "0",
    },
  });
  config.state.publicMcpUrl = "https://localmcp.example/mcp";

  const auth = createAuthService({ config });
  const audit = createAuditLogger({ auditDir: config.state.auditDir });
  hub = createAgentHub({
    baseDir: path.join(root, "hub"),
    defaultCwd: root,
    homeDir: root,
    getAllowedRoots: () => [projA, projB],
    resolveAllowedCwd: async (p) => path.resolve(p || projA),
    providers: new Map([["codex", fakeCodexProvider]]),
  });

  router = createUiRouter({
    config,
    auth,
    audit,
    agentHub: hub,
    homeDir: root,
    botDataDir: path.join(root, "bots-data"),
    dbPath: ":memory:",
    enableRoomScheduleTimer: false,
    getExternalAuthority: async () => authority,
    externalBotSendMail: async ({ to, subject, text }) => {
      sentEmails.push({ to, subject, text });
      return { ok: true };
    },
  });

  // Override session reading so UI #bot-chat-form sees the assistant reply in timeline
  const origGetSessionDetail = router.sessionCtl.getSessionDetail.bind(router.sessionCtl);
  router.sessionCtl.getSessionDetail = (sessionKey, opts) => {
    const [, sid] = String(sessionKey || "").split(":");
    if (sid && sessionTurns.has(sid)) {
      return {
        session: {
          id: sessionKey,
          engine: "codex",
          sessionId: sid,
          cwd: projA,
          status: "ready",
          canReply: true,
          timeline: sessionTurns.get(sid),
        },
      };
    }
    return origGetSessionDetail(sessionKey, opts);
  };
  const origResolveTarget = router.sessionCtl.resolveSessionTarget.bind(router.sessionCtl);
  router.sessionCtl.resolveSessionTarget = (sessionKey) => {
    const [, sid] = String(sessionKey || "").split(":");
    if (sid && sessionTurns.has(sid)) {
      return {
        session: {
          id: sessionKey,
          engine: "codex",
          sessionId: sid,
          status: "ready",
        },
        engines: [],
      };
    }
    return origResolveTarget(sessionKey);
  };
  router.sessionCtl.getModelsCatalog = async () => ({
    codex: {
      engine: "codex",
      defaultModel: "gpt-5.4",
      defaultEffort: "high",
      models: [{ id: "gpt-5.4", label: "GPT-5.4", efforts: ["low", "medium", "high"] }],
      efforts: ["low", "medium", "high"],
      supportsEffort: true,
    },
  });

  registry = createToolRegistry({
    config,
    auth,
    audit,
    agentHub: hub,
    getAgentHub: async () => hub,
    getLoadedAgentHub: () => hub,
    ensureRoomService: async () => router.roomService,
    getSessionController: async () => router.sessionCtl,
    getBotStore: async () => router.getBotStore(),
    getOwnerId: () => router.roomService.getOwnerProfile()?.ownerId || "owner",
    onBotsChanged: () => router.broadcastEvent?.({ type: "bots_updated" }),
    getExternalAuthority: async () => authority,
    getExternalBotAdapter: () => router.getExternalBotAdapter(),
    projectBotReply: async (reply) => router.roomService.projectExternalBotReply(reply),
  });

  server = http.createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url, "http://127.0.0.1");
      if (url.pathname === "/mcp") {
        const botAuth = await authenticateExternalBotBearer(auth.extractBearerToken(req), async () => authority);
        const authContext = botAuth.handled ? botAuth.authContext : { kind: "secret-key" };
        if (botAuth.handled && !botAuth.authContext) {
          res.writeHead(401).end();
          return;
        }
        const body = await readRpcBody(req);
        if (await handleClassicStatelessRpc(req, res, body, registry, authContext, config.state, auth)) return;
        res.writeHead(400).end();
        return;
      }
      await router.handle(req, res, url);
    })().catch((err) => {
      res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ ok: false, error: err?.message }));
    });
  });

  const port = await listenIsolated(server);
  const origin = `http://127.0.0.1:${port}`;
  const login = await fetch(`${origin}/api/ui/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ key: secretKey }),
  });
  assert.equal(login.status, 200);
  const cookiePair = login.headers.get("set-cookie").split(";", 1)[0].split("=");

  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ locale: "zh-CN", viewport: { width: 1440, height: 900 } });
  await context.addInitScript(() => localStorage.setItem("lmcp_ui_lang", "zh"));
  await context.addCookies([{ name: cookiePair[0], value: cookiePair.slice(1).join("="), url: origin }]);
  const page = await context.newPage();

  // 1. Manual Bot creation via minimal UI + Copy Engine Config + Top Pinning + Dispatch Reply
  await page.goto(`${origin}/remote/chat`, { waitUntil: "domcontentloaded" });
  await page.locator('[data-action="mobile-switch-tab"][data-mobile-tab="contacts"]').first().evaluate((b) => b.click());
  await page.locator('[data-contacts-bots-top="1"] [data-action="create-bot"]').click();
  await page.locator("#bot-editor-form").waitFor();

  // Verify advanced settings are collapsed by default
  assert.equal(await page.locator("#bot-advanced").evaluate((el) => el.open), false);
  assert.equal(await page.locator("#bot-permission").isVisible(), false);

  await page.locator("#bot-name").fill("Manual UI Bot");
  await page.locator('#bot-editor-form [data-action="bot-avatar-select-shape"][data-shape-id="rocket"]').click();
  await page.locator('#bot-editor-form [data-action="bot-avatar-select-color"][data-color="#1fbf68"]').click();
  await page.locator('#bot-editor-form [data-action="bot-copy-engine-config"]').click();
  await page.locator("#bot-cwd").selectOption(projA);
  await page.locator("#bot-soul").fill("Manual SOUL rule");
  await page.locator("#bot-memory").fill("Manual MEMORY fact");

  // Verify copied model & effort inside advanced (without user manually setting them)
  assert.equal(await page.locator("#bot-model").inputValue(), "gpt-5.4");
  assert.equal(await page.locator("#bot-effort").inputValue(), "high");

  const createdPromise = page.waitForResponse((r) => r.url().endsWith("/api/ui/bots") && r.request().method() === "POST");
  await page.locator('#bot-editor-form button[type="submit"]').click();
  const createdRes = await createdPromise;
  assert.equal(createdRes.status(), 201);
  const manualBot = (await createdRes.json()).bot;
  assert.equal(manualBot.defaultCwd, projA);
  assert.equal(manualBot.defaultModel, "gpt-5.4");
  assert.equal(manualBot.defaultEffort, "high");

  await page.locator("#bot-editor-form").waitFor({ state: "detached" });
  await page.locator('#bot-manager-modal [data-action="close-modals"]').first().click();
  await page.locator("#bot-manager-modal").waitFor({ state: "detached" });

  // Verify Bot is #1 in Contacts and clicking avatar, name, or row selects it and shows profile card
  const evidenceDir = process.env.LMCP_EVIDENCE_DIR || "";
  if (evidenceDir) mkdirSync(evidenceDir, { recursive: true });
  const firstContactKey = await page.locator('[data-tab-panel="contacts"] [data-contact-key]').first().getAttribute("data-contact-key");
  assert.equal(firstContactKey, `bot:${manualBot.botId}`);
  const engineRow = page.locator('[data-tab-panel="contacts"] [data-contact-key="engine:codex"]');
  await engineRow.locator(".mobile-contact-avatar").click();
  await page.locator('[data-contact-detail-key="engine:codex"]').waitFor();
  const botRow = page.locator(`[data-tab-panel="contacts"] [data-contact-key="bot:${manualBot.botId}"]`);
  await botRow.locator(".mobile-contact-title").click();
  await page.locator(`[data-contact-detail-key="bot:${manualBot.botId}"]`).waitFor();
  // Also click blank area on row after switching away
  await engineRow.click();
  await page.locator('[data-contact-detail-key="engine:codex"]').waitFor();
  const box = await botRow.boundingBox();
  assert.ok(box && box.width > 120 && box.height > 30);
  await page.mouse.click(box.x + box.width - 12, box.y + box.height / 2);
  await page.locator(`[data-contact-detail-key="bot:${manualBot.botId}"]`).waitFor();
  if (evidenceDir) await page.screenshot({ path: path.join(evidenceDir, "01-contacts-profile-card.png") });

  // Click "发消息" in profile card -> directly enters chat page with composer focused, NO modal popup!
  await page.locator(`[data-contact-detail-key="bot:${manualBot.botId}"] [data-action="chat-bot"]`).click();
  await page.locator("#composer-input").waitFor({ timeout: 5000 });
  assert.equal(await page.locator("#bot-manager-modal").count(), 0);
  assert.equal(await page.locator("#bot-chat-form").count(), 0);
  await page.waitForFunction(() => document.activeElement?.id === "composer-input", { timeout: 5000 });
  const firstRunChips = await page.locator('[data-bot-first-run="1"] [data-action="bot-first-run-suggest"]').evaluateAll((els) =>
    els.map((el) => ({ text: (el.textContent || "").trim(), prompt: String(el.dataset.prompt || "") }))
  );
  assert.equal(firstRunChips.length, 2);
  assert.equal(firstRunChips[0].text, "总结近期变更");
  assert.equal(firstRunChips[1].text, "排查风险与失败测试");
  for (const chip of firstRunChips) {
    assert.doesNotMatch(chip.text, /Summarize recent changes|Check risky areas/i);
    assert.doesNotMatch(chip.prompt, /Summarize recent changes|Check failing tests/i);
  }
  await page.locator('[data-bot-first-run="1"] [data-action="bot-first-run-suggest"]').first().click();
  assert.equal(await page.locator("#composer-input").inputValue(), firstRunChips[0].prompt);
  assert.equal(await page.locator('#composer-form button[type="submit"]').isDisabled(), false);
  if (evidenceDir) await page.screenshot({ path: path.join(evidenceDir, "02-direct-bot-chat-focused.png") });

  // Send a message right in the main chat pane and verify reply lands in #timeline-region
  await page.locator("#composer-input").fill("Run manual task");
  const sessionReq = page.waitForResponse((r) => r.url().endsWith(`/api/ui/bots/${manualBot.botId}/session`) && r.request().method() === "POST");
  await page.locator('#composer-form button[type="submit"]').click();
  await sessionReq;
  await page.locator("#timeline-region").getByText(/BotAck\(/).waitFor({ timeout: 8000 });
  if (evidenceDir) await page.screenshot({ path: path.join(evidenceDir, "03-bot-chat-reply.png") });

  // Verify Bot is grouped INSIDE its own project section (projA) at position #1 BEFORE ordinary sessions
  // Seed an ordinary session in projA via UI route override so we prove Bot sorts ABOVE ordinary sessions
  const normProjA = projA.replaceAll("\\", "/").toLowerCase();
  const injectOrdinaryAlpha = async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    const ordinary = {
      id: "codex:ordinary-alpha-1",
      engine: "codex",
      sessionId: "ordinary-alpha-1",
      cwd: projA,
      projectKey: normProjA,
      projectPath: projA,
      projectName: "proj-alpha",
      title: "Ordinary Alpha Session",
      preview: "Regular chat in proj-alpha",
      status: "ready",
      canReply: true,
      updatedAt: new Date().toISOString(),
    };
    const existing = Array.isArray(body.sessions) ? body.sessions.filter((s) => s?.id !== ordinary.id) : [];
    body.sessions = [...existing, ordinary];
    body.stats = {
      ...(body.stats || {}),
      totalCount: body.sessions.length,
      projectGroups: [
        { key: normProjA, path: projA, name: "proj-alpha", isUngrouped: false, totalCount: body.sessions.length, runningCount: 0, waitingCount: 0, activeCount: 0 },
      ],
    };
    await route.fulfill({ response: res, json: body });
  };
  await page.route("**/api/ui/bootstrap?*", injectOrdinaryAlpha);
  await page.route("**/api/ui/sessions?*", async (route) => {
    const u = new URL(route.request().url());
    if (u.searchParams.has("detail")) return route.continue();
    return injectOrdinaryAlpha(route);
  });
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.locator('[data-action="mobile-switch-tab"][data-mobile-tab="messages"]').first().click();
  const pinnedBotRow = page.locator(`.pinned-bots-section [data-bot-pin-row][data-bot-id="${manualBot.botId}"]`).first();
  await pinnedBotRow.waitFor({ timeout: 5000 });
  const avatarDisplay = await pinnedBotRow.locator(".session-avatar.is-oba").evaluate((el) => getComputedStyle(el).display);
  assert.notEqual(avatarDisplay, "none", "bot avatar icon in pinned sidebar row must be visible");
  const projSection = page.locator(".project-section").filter({ hasText: "proj-alpha" }).first();
  await projSection.waitFor({ timeout: 5000 });
  const projItems = projSection.locator(".project-section-body .session-item");
  await projItems.nth(0).waitFor({ timeout: 5000 });
  assert.equal(await projItems.count(), 1);
  assert.equal(await projItems.nth(0).getAttribute("data-id"), "codex:ordinary-alpha-1");
  // Re-open the bound bot session directly from the top pinned bots section and confirm header shows bot name + composer ready
  await pinnedBotRow.click();
  await page.locator("#composer-input").waitFor({ timeout: 5000 });
  assert.match(await page.locator("#detail-header-region .detail-title").innerText(), /Manual UI Bot/);
  if (evidenceDir) await page.screenshot({ path: path.join(evidenceDir, "04-bot-pinned-top-with-icon.png") });

  // 2. Agent self-registration via MCP bot_create + agent_dispatch -> reply
  const agentCreateCall = await registry.callTool(
    {
      params: {
        name: "bot_create",
        arguments: {
          requestId: "agent-self-reg-1",
          name: "Agent Self Bot",
          engine: "codex",
          cwd: projB,
          soul: "Agent SOUL prompt",
          memory: "Agent MEMORY note",
        },
      },
    },
    { kind: "secret-key" }
  );
  assert.equal(agentCreateCall.isError, undefined);
  const agentBot = agentCreateCall.structuredContent;
  assert.ok(agentBot.botId);
  assert.equal(agentBot.avatar.kind, "open-bot-avatar");
  assert.equal(agentBot.bot.defaultCwd, projB);

  // Idempotent repeat returns same botId
  const agentRepeatCall = await registry.callTool(
    {
      params: {
        name: "bot_create",
        arguments: {
          requestId: "agent-self-reg-1",
          name: "Agent Self Bot",
          engine: "codex",
          cwd: projB,
          soul: "Agent SOUL prompt",
          memory: "Agent MEMORY note",
        },
      },
    },
    { kind: "secret-key" }
  );
  assert.equal(agentRepeatCall.structuredContent.recovered, true);
  assert.equal(agentRepeatCall.structuredContent.botId, agentBot.botId);

  const agentDispatchRes = await registry.callTool(
    {
      params: {
        name: "agent_dispatch",
        arguments: {
          target: agentBot.botId,
          prompt: "Execute agent self-bot task",
          wait_seconds: 5,
        },
      },
    },
    { kind: "secret-key" }
  );
  assert.equal(agentDispatchRes.isError, undefined);
  assert.equal(agentDispatchRes.structuredContent.botId, agentBot.botId);
  assert.match(agentDispatchRes.structuredContent.task.result.summary, /BotAck\(/);

  // Verify the newly active Agent Self Bot moves to #1 in /api/ui/bots (most recently active)
  const botsList = await (await fetch(`${origin}/api/ui/bots`, { headers: { "x-secret-key": secretKey } })).json();
  assert.equal(botsList.bots[0].botId, agentBot.botId);

  // 3. External Web Bot via Email trigger -> bot_inbox_claim -> bot_reply
  const extCreateCall = await registry.callTool(
    {
      params: {
        name: "bot_create",
        arguments: {
          requestId: "ext-mail-bot-1",
          name: "Grok Mail Bot",
          engine: "external",
          cwd: projA,
          soul: "Grok Web Bot SOUL",
          memory: "Grok Web Bot MEMORY",
          email: "grok-bot@example.com",
        },
      },
    },
    { kind: "secret-key" }
  );
  assert.equal(extCreateCall.isError, undefined);
  const extCreated = extCreateCall.structuredContent;
  assert.ok(extCreated.botId);
  assert.equal(extCreated.avatar.kind, "open-bot-avatar");
  const registration = JSON.parse(extCreated.guide.split("\n").find((line) => line.startsWith("{")));
  const enrollRes = await fetch(`${origin}/api/external-bots/enroll`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(registration),
  });
  assert.equal(enrollRes.status, 200);
  const { callbackToken } = await enrollRes.json();

  const room = router.roomService.createRoom({ title: "Email Wake Room", cwd: projA }).room;
  await router.roomService.bindBotMember(room.id, { botId: extCreated.botId, alias: "grok" });
  const posted = await router.roomService.postHumanMessage(room.id, { content: "@grok summarize status" });
  assert.equal(posted.dispatches.length, 1);
  assert.equal(sentEmails.length, 1);
  assert.equal(sentEmails[0].to, "grok-bot@example.com");
  const deliveryRef = sentEmails[0].text;
  assert.equal(deliveryRef, posted.dispatches[0].deliveryId);
  assert.equal(JSON.stringify(sentEmails[0]).includes("summarize status"), false, "email wake must only carry delivery reference");

  const mcpBotCall = async (name, args) => {
    const res = await fetch(`${origin}/mcp`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${callbackToken}`,
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    });
    assert.equal(res.status, 200);
    return (await res.json()).result;
  };

  const claimed = await mcpBotCall("bot_inbox_claim", { deliveryId: deliveryRef, claimId: "mail-claim-1" });
  assert.equal(claimed.structuredContent.ok, true);
  assert.match(claimed.structuredContent.delivery.content, /\[Bot SOUL\]\nGrok Web Bot SOUL/);
  assert.match(claimed.structuredContent.delivery.content, /\[Bot MEMORY\]\nGrok Web Bot MEMORY/);
  assert.match(claimed.structuredContent.delivery.content, /@grok summarize status/);

  const replied = await mcpBotCall("bot_reply", {
    deliveryId: deliveryRef,
    content: "Grok Mail Bot completed task via email wake.",
    status: "done",
  });
  assert.equal(replied.structuredContent.status, "done");

  const roomDetail = router.roomService.getRoomDetail(room.id);
  assert.ok(roomDetail.messages.some((m) => m.content === "Grok Mail Bot completed task via email wake."));
});
