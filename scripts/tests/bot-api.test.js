import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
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
        getPermissionMode: async ({ engine }) => ({ engine, available: true, live, mode: "on-request", options: [{ id: "on-request" }] }),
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
    const config = createRuntimeConfig({ cwd: root, env: { SECRET_KEY: "bot-test-secret", ALLOW_AGENTS: "1", LOCALMCP_INSTANCE_ID: "bot-api-test" } });
    const peerStore = createPeerStore({ config, artifactDir: path.join(root, ".mcp-artifacts") });
    peerStore.upsertPeer({ deviceId: "external", contactType: "contact", alias: "External" });
    const auth = createAuthService({ config, peerStore });
    const audit = createAuditLogger({ auditDir: config.state.auditDir });
    router = createUiRouter({ config, auth, audit, agentHub: {}, peerStore, homeDir: root, botDataDir: path.join(root, "bots-data"), dbPath: "", enableRoomScheduleTimer: false });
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
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    router?.close();
    rmSync(root, { recursive: true, force: true });
  }
});
