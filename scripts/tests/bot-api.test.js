import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createBotStore } from "../../src/bots/store.js";
import { createBotsHttpHandler } from "../../src/bots/router.js";
import { createRuntimeConfig } from "../../src/core/config.js";
import { createAuthService } from "../../src/core/auth.js";
import { createAuditLogger } from "../../src/core/audit.js";
import { createPeerStore } from "../../src/peers/store.js";
import { createUiRouter } from "../../src/ui/api.js";
import { DatabaseSync } from "node:sqlite";
import { createExternalBotAuthority } from "../../src/bots/external-authority.js";
import { createToolRegistry } from "../../src/tools/registry.js";
import { authenticateExternalBotBearer } from "../../src/bots/auth.js";
import { handleClassicStatelessRpc, readRpcBody } from "../../src/core/protocol.js";
import { randomInt } from "node:crypto";

async function listenIsolated(server) {
  for (let tries = 0; tries < 40; tries += 1) {
    const port = randomInt(40000, 60000);
    const result = await new Promise((resolve) => {
      const failed = () => resolve(false);
      server.once("error", failed);
      server.listen(port, "127.0.0.1", () => { server.off("error", failed); resolve(true); });
    });
    if (result) return;
  }
  throw new Error("No isolated test port is available");
}

test("external bot creation, wake, signal, claim and reply close through real local HTTP", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "localmcp-external-e2e-"));
  const db = new DatabaseSync(":memory:");
  const privateStore = { db, verify() {}, seal: (v) => `sealed:${Buffer.from(v).toString("base64")}`, unseal: (v) => Buffer.from(v.slice(7), "base64").toString() };
  const authority = createExternalBotAuthority(privateStore);
  const received = [];
  let router;
  let api;
  let receiver;
  let registry;
  try {
    receiver = http.createServer(async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      received.push({ authorization: req.headers.authorization, body: JSON.parse(body) });
      res.writeHead(204).end();
    });
    await listenIsolated(receiver);
    const receiverUrl = `http://127.0.0.1:${receiver.address().port}/wake`;
    const config = createRuntimeConfig({ cwd: root, env: { HOME: root, USERPROFILE: root, LOCALMCP_RUNTIME_DIR: root, SECRET_KEY: "integration-secret", ALLOW_AGENTS: "1", LOCALMCP_INSTANCE_ID: "external-e2e", LOCAL_MCP_DATA_DIR: path.join(root, "bots-data"), SENSITIVE_PATH_GUARD: "0" } });
    config.state.publicMcpUrl = "https://localmcp.example/mcp";
    const auth = createAuthService({ config });
    const audit = createAuditLogger({ auditDir: config.state.auditDir });
    router = createUiRouter({ config, auth, audit, agentHub: {}, homeDir: root, dbPath: ":memory:", botDataDir: path.join(root, "bots-data"), enableRoomScheduleTimer: false,
      getExternalAuthority: async () => authority,
      externalBotPost: async ({ bearer, payload }) => fetch(receiverUrl, { method: "POST", headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" }, body: JSON.stringify(payload) }),
      externalBotSendMail: async ({ to, subject, text }) => fetch(receiverUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ to, subject, text }) }) });
    api = http.createServer((req, res) => { void (async () => {
      const url = new URL(req.url, "http://localhost");
      if (url.pathname === "/mcp") {
        const authentication = await authenticateExternalBotBearer(auth.extractBearerToken(req), async () => authority);
        if (!authentication.authContext) { res.writeHead(401).end(); return; }
        const body = await readRpcBody(req);
        if (await handleClassicStatelessRpc(req, res, body, registry, authentication.authContext, config.state, auth)) return;
        res.writeHead(400).end();
        return;
      }
      await router.handle(req, res, url);
    })().catch(() => res.writeHead(500).end()); });
    await listenIsolated(api);
    const base = `http://127.0.0.1:${api.address().port}`;
    const owner = { "x-secret-key": "integration-secret", "content-type": "application/json" };
    const capabilities = await (await fetch(`${base}/api/ui/bots/external/capabilities`, { headers: owner })).json();
    assert.equal(capabilities.enabled, true);
    assert.equal(capabilities.transports.find((item) => item.type === "email").available, true);
    const createdRes = await fetch(`${base}/api/ui/bots/external/enrollments`, { method: "POST", headers: owner, body: JSON.stringify({ requestId: "e2e", name: "External", transports: [{ type: "webhook", url: "https://bot.example/wake", bearer: "Authorization: Bearer test-receiver" }, { type: "signal_poll" }] }) });
    assert.equal(createdRes.status, 201);
    const created = await createdRes.json();
    assert.equal(created.bot.runtimeKind, "external");
    const productionAdapter = await router.getExternalBotAdapter();
    assert.throws(() => productionAdapter.deliver({}), /Legacy external delivery is disabled/);
    const registration = JSON.parse(created.guide.split("\n").find((line) => line.startsWith("{")));
    const signal = created.guide.match(/\/signal\/([A-Za-z0-9_-]{43})/)[1];
    const pairedRes = await fetch(`${base}/api/external-bots/enroll`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(registration) });
    assert.equal(pairedRes.status, 200);
    const paired = await pairedRes.json();
    const room = router.roomService.createRoom({ title: "External integration" }).room;
    const member = await router.roomService.bindBotMember(room.id, { botId: created.bot.botId, alias: "outside" });
    const posted = await router.roomService.postHumanMessage(room.id, { content: "@outside private task" });
    assert.equal(posted.dispatches.length, 1);
    assert.equal(received.length, 1);
    assert.deepEqual(Object.keys(received[0].body), ["deliveryId"]);
    assert.equal(received[0].authorization, "Bearer test-receiver");
    const deliveryId = received[0].body.deliveryId;
    assert.equal(posted.dispatches[0].deliveryId, deliveryId);
    assert.deepEqual(await (await fetch(`${base}/api/external-bots/signal/${signal}`)).json(), { count: 1 });
    registry = createToolRegistry({ config, auth, audit, ensureRoomService: async () => router.roomService, getExternalAuthority: async () => authority, getExternalBotAdapter: () => router.getExternalBotAdapter(),
      projectBotReply: async (reply) => router.roomService.projectExternalBotReply(reply) });
    const createArgs = { config: JSON.stringify({ requestId: "agent-create", name: "Agent created", transports: [{ type: "signal_poll" }] }) };
    const agentCreated = await registry.callTool({ params: { name: "bot_create", arguments: createArgs } }, { kind: "secret-key" });
    assert.equal(agentCreated.structuredContent.bot.runtimeKind, "external");
    assert.ok(agentCreated.structuredContent.guide);
    const agentRepeated = await registry.callTool({ params: { name: "bot_create", arguments: createArgs } }, { kind: "secret-key" });
    assert.equal(agentRepeated.structuredContent.recovered, true);
    assert.equal(agentRepeated.structuredContent.guide, undefined);
    const conflictingArgs = { config: JSON.stringify({ requestId: "agent-create", name: "Agent created", transports: [{ type: "webhook", url: "https://bot.example/wake", bearer: "other" }] }) };
    assert.equal((await registry.callTool({ params: { name: "bot_create", arguments: conflictingArgs } }, { kind: "secret-key" })).isError, true);
    const callMcp = async (name, args, token = paired.callbackToken) => {
      const response = await fetch(`${base}/mcp`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
      return response.status === 200 ? (await response.json()).result : { httpStatus: response.status };
    };
    assert.equal((await callMcp("bot_heartbeat", {}, `lmb_${"x".repeat(43)}`)).httpStatus, 401);
    assert.equal((await callMcp("read_file", { path: "anything" })).isError, true);
    writeFileSync(path.join(root, "allowed.txt"), "scope test", "utf8");
    authority.setBotScopes(created.bot.botId, ["bot_inbox_claim", "bot_reply", "bot_heartbeat", "read_file", "list_directory"]);
    const scopedRead = await callMcp("read_file", { path: path.join(root, "allowed.txt") });
    assert.equal(scopedRead.isError, undefined);
    assert.match(JSON.stringify(scopedRead), /scope test/);
    mkdirSync(path.join(root, ".ssh"));
    writeFileSync(path.join(root, ".ssh", "private"), "sensitive", "utf8");
    symlinkSync(path.join(root, ".ssh"), path.join(root, "linked-secret"), process.platform === "win32" ? "junction" : "dir");
    assert.equal((await callMcp("read_file", { path: path.join(root, ".ssh", "private") })).isError, true);
    const directory = await callMcp("list_directory", { path: root, includeHidden: true });
    assert.equal(directory.isError, undefined);
    assert.equal(JSON.stringify(directory).includes("linked-secret"), false);
    assert.equal((await callMcp("read_file", { path: path.join(root, "bots-data", "bots", created.bot.botId, "MEMORY.md") })).isError, true);
    authority.setBotScopes(created.bot.botId, ["bot_inbox_claim", "bot_reply", "bot_heartbeat"]);
    assert.equal((await callMcp("read_file", { path: path.join(root, "allowed.txt") })).isError, true);
    authority.setBotScopes(created.bot.botId, []);
    assert.equal((await callMcp("bot_heartbeat", {})).isError, true);
    authority.setBotScopes(created.bot.botId, ["bot_inbox_claim", "bot_reply", "bot_heartbeat"]);
    config.state.allowAgents = false;
    assert.equal((await callMcp("bot_heartbeat", {})).isError, true);
    config.state.allowAgents = true;
    const heartbeat = await callMcp("bot_heartbeat", {});
    assert.equal(heartbeat.structuredContent.ok, true);
    const status = await (await fetch(`${base}/api/ui/bots/${created.bot.botId}/external`, { headers: owner })).json();
    assert.equal(status.external.online, true);
    const claim = await callMcp("bot_inbox_claim", { deliveryId, claimId: "claim-first" });
    assert.equal(claim.structuredContent.delivery.content, "@outside private task");
    const recovered = await callMcp("bot_inbox_claim", { claimId: "claim-first" });
    assert.equal(recovered.structuredContent.delivery.deliveryId, deliveryId);
    assert.equal(recovered.structuredContent.delivery.deduplicated, true);
    assert.equal((await callMcp("bot_inbox_claim", { deliveryId, claimId: "claim-other" })).structuredContent.delivery, null);
    assert.deepEqual(await (await fetch(`${base}/api/external-bots/signal/${signal}`)).json(), { count: 0 });
    await callMcp("bot_heartbeat", { deliveryId });
    assert.equal(db.prepare("SELECT state FROM ext_bot_inbox WHERE bot_id=? AND delivery_id=?").get(created.bot.botId, deliveryId).state, "running");
    const reply = await callMcp("bot_reply", { deliveryId, content: "finished", status: "done" });
    assert.equal(reply.structuredContent.status, "done");
    const deliveryStatus = await (await fetch(`${base}/api/ui/bots/${created.bot.botId}/deliveries/${deliveryId}`, { headers: owner })).json();
    assert.equal(deliveryStatus.status, "done");
    assert.equal(deliveryStatus.attempts[0].transport, "webhook");
    assert.equal((await callMcp("bot_inbox_claim", { claimId: "claim-first" })).structuredContent.delivery, null);
    const repeat = await callMcp("bot_reply", { deliveryId, content: "finished", status: "done" });
    assert.equal(repeat.structuredContent.status, "done");
    assert.equal(router.roomService.repo.getMessageByClientMsgId(room.id, `external_${(await import("node:crypto")).createHash("sha256").update(JSON.stringify([created.bot.botId, deliveryId])).digest("hex").slice(0, 48)}`).senderId, member.id);
    assert.equal(db.prepare("SELECT state FROM ext_bot_inbox WHERE bot_id=? AND delivery_id=?").get(created.bot.botId, deliveryId).state, "done");
    authority.setWakeSettings(created.bot.botId, [{ type: "email", address: "test@example.com" }]);
    await router.roomService.postHumanMessage(room.id, { content: "@outside email private text" });
    assert.equal(received.length, 2);
    assert.equal(received[1].body.to, "test@example.com");
    assert.equal(JSON.stringify(received[1].body).includes("email private text"), false);
    const emailClaim = await callMcp("bot_inbox_claim", { deliveryId: received[1].body.text });
    assert.equal(emailClaim.structuredContent.delivery.content, "@outside email private text");
    const nextSignal = authority.setWakeSettings(created.bot.botId, [{ type: "signal_poll" }]).signal;
    await router.roomService.postHumanMessage(room.id, { content: "@outside second task" });
    assert.deepEqual(await (await fetch(`${base}/api/external-bots/signal/${nextSignal}`)).json(), { count: 1 });
    const nextClaim = await callMcp("bot_inbox_claim", {});
    assert.equal(nextClaim.structuredContent.delivery.content, "@outside second task");
    assert.deepEqual(await (await fetch(`${base}/api/external-bots/signal/${nextSignal}`)).json(), { count: 0 });
    assert.equal(received.length, 2);
    await router.roomService.postHumanMessage(room.id, { content: "@outside blocked after removal" });
    authority.setBotScopes(created.bot.botId, ["bot_heartbeat"]);
    assert.equal((await callMcp("bot_inbox_claim", {})).isError, true);
    authority.setBotScopes(created.bot.botId, ["bot_inbox_claim", "bot_reply", "bot_heartbeat"]);
    router.roomService.repo.removeMember(member.id);
    assert.equal((await callMcp("bot_inbox_claim", {})).structuredContent.delivery, null);
    assert.deepEqual(await (await fetch(`${base}/api/external-bots/signal/${nextSignal}`)).json(), { count: 0 });
    const revoked = await fetch(`${base}/api/ui/bots/${created.bot.botId}/external/revoke`, { method: "POST", headers: owner });
    assert.equal(revoked.status, 200);
    assert.equal((await fetch(`${base}/api/external-bots/signal/${nextSignal}`)).status, 404);
    assert.equal((await callMcp("bot_heartbeat", {})).httpStatus, 401);
  } finally {
    if (api) await new Promise((resolve) => api.close(resolve));
    if (receiver) await new Promise((resolve) => receiver.close(resolve));
    router?.close();
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("bot routes validate owner, inject context, forward settings, and deduplicate", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "localmcp-bot-api-"));
  let store;
  try {
    const sent = [];
    const createdSessions = [];
    let live = true;
    const handler = createBotsHttpHandler({
      getStore: async () => store ||= createBotStore({ dataDir: root, deviceId: "home" }),
      getOwnerId: () => "owner-1",
      sessionCtl: {
        getPermissionMode: async ({ engine }) => ({ engine, available: engine !== "stale", live, mode: "on-request", options: [{ id: "on-request" }] }),
        resolveSessionTarget: (key) => ({ session: key === "codex:known" ? { engine: "codex", sessionId: "known", status: "ready" } : null }),
        getSessionDetail: (key) => ({ session: { id: key } }),
        sendToSession: async (args) => { sent.push(args); return { ok: true, taskId: `task-${sent.length}` }; },
        createNewSession: async (args) => { createdSessions.push(args); return { ok: true, task: { taskId: "created-task", engine: args.engine, sessionId: "created-session", status: "completed" } }; },
      },
      getTask: () => ({ status: "completed" }),
      readJsonBody: async (req) => req.body,
      sendJson: (res, status, payload) => { res.status = status; res.payload = payload; },
    });
    const call = async (method, uri, body, isOwner = true) => {
      const res = {};
      assert.equal(await handler({ method, body }, res, new URL(uri, "http://localhost"), { isOwner }), true);
      return res;
    };
    assert.equal((await call("GET", "/api/ui/bots", null, false)).status, 403);
    const created = await call("POST", "/api/ui/bots", { botId: "one", name: "One", ownerId: "spoof", defaultEngine: "codex", defaultModel: "model-test", defaultEffort: "high", permissions: { engineModes: { codex: "on-request" } } });
    assert.equal(created.payload.bot.ownerId, "owner-1");
    store.update("one", { permissions: { engineModes: { codex: "on-request", stale: "old-mode" } } });
    const retained = await call("PATCH", "/api/ui/bots/one", { name: "Renamed", permissions: { engineModes: { codex: "on-request", stale: "old-mode" } } });
    assert.equal(retained.status, 200);
    assert.equal(retained.payload.bot.permissions.engineModes.stale, "old-mode");
    assert.equal((await call("PATCH", "/api/ui/bots/one", { permissions: { engineModes: { codex: "on-request", stale: "changed" } } })).status, 400);
    assert.equal((await call("PATCH", "/api/ui/bots/one", { permissions: { engineModes: { codex: "on-request" } } })).status, 200);
    assert.equal((await call("PUT", "/api/ui/bots/one/documents", { name: "MEMORY.md", content: "x".repeat(9000) })).payload.content.length, 8000);
    await call("PUT", "/api/ui/bots/one/documents", { name: "SOUL.md", content: "identity" });
    const started = await call("POST", "/api/ui/bots/one/session", { content: "Start", deliveryId: "create1" });
    assert.equal(started.payload.runtime.sessionId, "created-session");
    assert.equal(createdSessions[0].model, "model-test");
    assert.equal(createdSessions[0].effort, "high");
    assert.equal(createdSessions[0].mode, "on-request");
    assert.match(createdSessions[0].prompt, /\[Bot SOUL\]\nidentity/);
    assert.equal((await call("POST", "/api/ui/bots/one/session", { content: "Start", deliveryId: "create1" })).payload.deduplicated, true);
    assert.equal((await call("GET", "/api/ui/bots/one", null, false)).status, 403);
    assert.equal((await call("POST", "/api/ui/bots", { botId: "two", name: "Two", permissions: { engineModes: { codex: "on-request" } } })).status, 201);
    assert.equal((await call("POST", "/api/ui/bots/two/bind", { sessionKey: "codex:known", pointerRevision: 0 })).status, 200);
    live = false;
    assert.equal((await call("POST", "/api/ui/bots/two/messages", { content: "blocked", deliveryId: "d1" })).status, 400);
    assert.equal(sent.length, 0);
  } finally { store?.close(); rmSync(root, { recursive: true, force: true }); }
});

test("bot HTTP API permits the owner and blocks peer access to private documents", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "localmcp-bot-owner-"));
  let router;
  let server;
  try {
    const config = createRuntimeConfig({ cwd: root, env: { HOME: root, USERPROFILE: root, LOCALMCP_RUNTIME_DIR: root, SECRET_KEY: "bot-test-secret", ALLOW_AGENTS: "1", LOCALMCP_INSTANCE_ID: "bot-api-test" } });
    const peerStore = createPeerStore({ config, artifactDir: path.join(root, ".mcp-artifacts") });
    peerStore.upsertPeer({ deviceId: "external", contactType: "contact", alias: "External" });
    const auth = createAuthService({ config, peerStore });
    const audit = createAuditLogger({ auditDir: config.state.auditDir });
    router = createUiRouter({ config, auth, audit, agentHub: {}, peerStore, homeDir: root, botDataDir: path.join(root, "bots-data"), dbPath: ":memory:", enableRoomScheduleTimer: false });
    server = http.createServer((req, res) => {
      const peer = req.headers["x-test-peer"] ? { peerDeviceId: "external", permission: "readonly", localRecord: peerStore.getPeer("external") } : null;
      void router.handle(req, res, new URL(req.url, "http://localhost"), { peerContext: peer }).catch(() => res.writeHead(500).end());
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const created = await fetch(`${base}/api/ui/bots`, { method: "POST", headers: { "x-secret-key": "bot-test-secret", "content-type": "application/json" }, body: JSON.stringify({ botId: "private", name: "Private" }) });
    assert.equal(created.status, 201);
    const denied = await fetch(`${base}/api/ui/bots/private`, { headers: { "x-test-peer": "external" } });
    assert.equal(denied.status, 403);
    router.sessionCtl.resolveSessionTarget = () => ({ session: { engine: "codex", sessionId: "active" } });
    const ownerHeaders = { "x-secret-key": "bot-test-secret", "content-type": "application/json" };
    const bound = await fetch(`${base}/api/ui/bots/private/bind`, { method: "POST", headers: ownerHeaders, body: JSON.stringify({ sessionKey: "codex:active", pointerRevision: 0 }) });
    assert.equal(bound.status, 200);
    const roomResponse = await fetch(`${base}/api/ui/rooms`, { method: "POST", headers: ownerHeaders, body: JSON.stringify({ title: "Test room" }) });
    assert.equal(roomResponse.status, 201);
    const room = (await roomResponse.json()).room;
    const memberResponse = await fetch(`${base}/api/ui/rooms/${room.id}/members`, { method: "POST", headers: ownerHeaders, body: JSON.stringify({ botId: "private", engine: "spoof", sessionId: "wrong" }) });
    assert.equal(memberResponse.status, 201);
    const member = (await memberResponse.json()).member;
    assert.equal(member.botId, "private");
    assert.equal(member.sessionKey, "codex:active");
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    router?.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("UI restart reconciles a pending private memory task before permitting shares", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "localmcp-bot-recovery-"));
  const dataDir = path.join(root, "bot-data");
  const config = createRuntimeConfig({ cwd: root, env: { HOME: root, USERPROFILE: root, LOCALMCP_RUNTIME_DIR: root, SECRET_KEY: "bot-recovery-secret", ALLOW_AGENTS: "1", LOCALMCP_INSTANCE_ID: "bot-recovery" } });
  let bots = createBotStore({ dataDir, deviceId: config.state.deviceId || "local" });
  let router;
  let server;
  try {
    bots.create({ botId: "one", name: "One" });
    const pending = bots.beginPrivateMemory("one");
    bots.attachPrivateTask("one", pending, "task-recovered");
    bots.close();
    bots = null;
    const agentHub = { store: { getTask: (id) => id === "task-recovered" ? { taskId: id, engine: "codex", sessionId: "private-after-restart", status: "completed" } : null, onTaskUpdate: () => () => {} } };
    router = createUiRouter({ config, auth: createAuthService({ config }), audit: createAuditLogger({ auditDir: config.state.auditDir }), agentHub, homeDir: root, botDataDir: dataDir, dbPath: ":memory:", enableRoomScheduleTimer: false });
    server = http.createServer((req, res) => { void router.handle(req, res, new URL(req.url, "http://localhost")).catch(() => res.writeHead(500).end()); });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/ui/bots/privacy`, { headers: { "x-secret-key": "bot-recovery-secret" } });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).publicSharingBlocked, false);
    const check = createBotStore({ dataDir, deviceId: config.state.deviceId || "local" });
    try { assert.equal(check.isPrivateSession("codex:private-after-restart"), true); } finally { check.close(); }
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    router?.close();
    bots?.close();
    rmSync(root, { recursive: true, force: true });
  }
});
