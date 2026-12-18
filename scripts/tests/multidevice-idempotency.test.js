import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createAgentHub } from "../../src/agents/hub.js";
import { createAuditLogger } from "../../src/core/audit.js";
import { createAuthService } from "../../src/core/auth.js";
import { createRuntimeConfig } from "../../src/core/config.js";
import { isIdempotentPeerRpc } from "../../src/peers/transport.js";
import { createRoomService } from "../../src/rooms/service.js";
import { createUiRouter } from "../../src/ui/api.js";
import { createSessionController } from "../../src/ui/sessions.js";
import { openUiDb } from "../../src/ui/ui-db.js";

function createMockProvider(engineName, onAction) {
  let seq = 0;
  return {
    probe: () => ({
      engine: engineName,
      installed: true,
      available: true,
      running: true,
      supportsPush: true,
      foregroundPush: false,
      queueSupported: false,
      transport: "mock",
    }),
    async dispatch(params) {
      seq += 1;
      const sessionId = `${engineName}-s-${seq}`;
      if (onAction) await onAction({ kind: "dispatch", params, sessionId });
      return {
        sessionId,
        status: "working",
        statusMessage: "running",
        transport: "mock",
        remoteStopSupported: true,
      };
    },
    async pushMessage(params) {
      if (onAction) await onAction({ kind: "push", params, sessionId: params.targetId });
      return {
        status: "working",
        statusMessage: "running",
        transport: "mock",
        remoteStopSupported: true,
      };
    },
    async respondToInteraction(params) {
      if (onAction) await onAction({ kind: "permission", params, sessionId: params.sessionId });
      return { ok: true, applied: true, sessionId: params.sessionId };
    },
  };
}

async function startRouterServer({ tmpDir, dbPath, onAction }) {
  const secretKey = "test-secret-idempotency-key";
  const config = createRuntimeConfig({
    env: {
      LOCAL_CONTROL_ROOTS: tmpDir,
      SECRET_KEY: secretKey,
      ALLOW_AGENTS: "1",
      ALLOW_WRITES: "1",
      LOCALMCP_RUNTIME_DIR: tmpDir,
      UI_RUNNING_SEND_MODE: "queue",
    },
  });
  const auth = createAuthService({ config });
  const audit = createAuditLogger({ auditDir: path.join(tmpDir, "audit") });
  const hub = createAgentHub({
    baseDir: path.join(tmpDir, "hub"),
    defaultCwd: tmpDir,
    getAllowedRoots: () => [tmpDir],
    resolveAllowedCwd: async (p) => p || tmpDir,
    providers: new Map([
      ["mockeng", createMockProvider("mockeng", onAction)],
      ["antigravity", createMockProvider("antigravity", onAction)],
    ]),
  });
  const router = createUiRouter({
    config,
    auth,
    audit,
    agentHub: hub,
    homeDir: tmpDir,
    dbPath,
    attachmentsDir: path.join(tmpDir, "attachments"),
    enableRoomScheduleTimer: false,
  });
  const sessionCtl = router.sessionCtl;
  const roomService = router.roomService;
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
      const handled = await router.handle(req, res, url);
      if (!handled && !res.writableEnded) {
        res.writeHead(404).end("not found");
      }
    } catch (err) {
      if (!res.writableEnded) {
        res.writeHead(500, { "content-type": "application/json" }).end(
          JSON.stringify({ error: String(err?.stack || err?.message || err) })
        );
      }
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const authHeaders = { "x-secret-key": secretKey };

  return {
    baseUrl,
    authHeaders,
    hub,
    sessionCtl,
    roomService,
    async close() {
      try {
        server.closeAllConnections?.();
      } catch {}
      try {
        router.close?.();
      } catch {}
      try {
        roomService.close?.();
      } catch {}
      try {
        sessionCtl.close?.();
      } catch {}
      try {
        await hub.close?.();
      } catch {}
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

test("multi-device persistent idempotency survives concurrent retries and backend reload across create/send/room", async () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "lmcp-md-idemp-"));
  const dbPath = path.join(tmpDir, "ui.sqlite");
  let dispatchCalls = 0;
  let pushCalls = 0;

  let srv1 = await startRouterServer({
    tmpDir,
    dbPath,
    onAction: async ({ kind }) => {
      await new Promise((r) => setTimeout(r, 35));
      if (kind === "dispatch") dispatchCalls += 1;
      if (kind === "push") pushCalls += 1;
    },
  });

  try {
    const postJson = async (srv, p, body, extraHeaders = {}) => {
      const res = await fetch(`${srv.baseUrl}${p}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...srv.authHeaders,
          ...extraHeaders,
        },
        body: JSON.stringify(body),
      });
      return { status: res.status, data: await res.json() };
    };

    // 1. Concurrent POST /api/ui/sessions/create with identical clientMsgId -> single dispatch
    const [c1, c2] = await Promise.all([
      postJson(srv1, "/api/ui/sessions/create", {
        engine: "mockeng",
        cwd: tmpDir,
        prompt: "init task",
        clientMsgId: "cm-create-001",
      }),
      postJson(srv1, "/api/ui/sessions/create", {
        engine: "mockeng",
        cwd: tmpDir,
        prompt: "init task",
        clientMsgId: "cm-create-001",
      }),
    ]);
    assert.equal(c1.status, 200);
    assert.equal(c2.status, 200);
    assert.equal(dispatchCalls, 1);
    assert.equal(c1.data.sessionKey, c2.data.sessionKey);
    assert.ok(c1.data.deduplicated || c2.data.deduplicated);

    // 2. Room message with clientMsgId persisted in SQLite with unique index + clientMsgId echoed
    const roomCreated = srv1.roomService.createRoom({ title: "Idemp Room", cwd: tmpDir });
    const room = roomCreated.room || roomCreated;
    const [r1, r2] = await Promise.all([
      postJson(srv1, `/api/ui/rooms/${encodeURIComponent(room.id)}/messages`, {
        content: "hello room",
        clientMsgId: "cm-room-001",
      }),
      postJson(
        srv1,
        `/api/ui/rooms/${encodeURIComponent(room.id)}/messages`,
        { content: "hello room" },
        { "X-Idempotency-Key": "cm-room-001" }
      ),
    ]);
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    assert.equal(r1.data.message.seq, r2.data.message.seq);
    assert.equal(r1.data.message.clientMsgId, "cm-room-001");
    assert.equal(srv1.roomService.getRoomDetail(room.id).messages.length, 1);

    // 3. Simulate backend reload / restart (fresh in-memory caches, same SQLite DB)
    const createdSessionKey = c1.data.sessionKey;
    const roomId = room.id;
    const roomSeq = r1.data.message.seq;
    await srv1.close();
    srv1 = null;

    const srv2 = await startRouterServer({
      tmpDir,
      dbPath,
      onAction: async ({ kind }) => {
        if (kind === "dispatch") dispatchCalls += 1;
        if (kind === "push") pushCalls += 1;
      },
    });
    try {
      // Replaying create with same clientMsgId after reload returns persisted result without re-dispatching
      const c3 = await postJson(
        srv2,
        "/api/ui/sessions/create",
        { engine: "mockeng", cwd: tmpDir, prompt: "init task" },
        { "X-Idempotency-Key": "cm-create-001" }
      );
      assert.equal(c3.status, 200);
      assert.equal(c3.data.deduplicated, true);
      assert.equal(c3.data.sessionKey, createdSessionKey);
      assert.equal(dispatchCalls, 1);

      // Replaying room message after reload hits SQLite unique client_msg_id without creating seq 2
      const r3 = await postJson(srv2, `/api/ui/rooms/${encodeURIComponent(roomId)}/messages`, {
        content: "hello room",
        clientMsgId: "cm-room-001",
      });
      assert.equal(r3.status, 200);
      assert.equal(r3.data.deduplicated, true);
      assert.equal(r3.data.message.seq, roomSeq);
      assert.equal(srv2.roomService.getRoomDetail(roomId).messages.length, 1);
      assert.equal(pushCalls, 0);
    } finally {
      await srv2.close();
    }
  } finally {
    if (srv1) await srv1.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("CORS preflight allows X-Idempotency-Key and POST /api/ui/sessions/permission deduplicates across reload", async () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "lmcp-perm-idemp-"));
  const dbPath = path.join(tmpDir, "ui.sqlite");
  let permissionCalls = 0;

  let srv1 = await startRouterServer({
    tmpDir,
    dbPath,
    onAction: async ({ kind }) => {
      if (kind === "permission") {
        await new Promise((r) => setTimeout(r, 30));
        permissionCalls += 1;
      }
    },
  });

  try {
    // 1. Android WebView cross-origin CORS preflight allows X-Idempotency-Key & Idempotency-Key
    const preflight = await fetch(`${srv1.baseUrl}/api/ui/sessions/send`, {
      method: "OPTIONS",
      headers: {
        Origin: "https://appassets.androidplatform.net",
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "content-type,x-idempotency-key",
      },
    });
    assert.equal(preflight.status, 204);
    const allowHeaders = String(preflight.headers.get("access-control-allow-headers") || "");
    assert.match(allowHeaders, /X-Idempotency-Key/i);
    assert.match(allowHeaders, /Idempotency-Key/i);

    // 2. Concurrent POST /api/ui/sessions/permission with same X-Idempotency-Key -> single provider call
    const agId = "antigravity:11111111-1111-4111-8111-111111111111";
    const sendPerm = async (srv, extraHeaders = {}) => {
      const res = await fetch(`${srv.baseUrl}/api/ui/sessions/permission`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...srv.authHeaders,
          ...extraHeaders,
        },
        body: JSON.stringify({
          id: agId,
          clientMsgId: "cm-perm-001",
          interactionType: "ask_question",
          allow: true,
          responses: [{ question: "proceed?", answer: "yes" }],
        }),
      });
      return { status: res.status, data: await res.json() };
    };
    const [p1, p2] = await Promise.all([
      sendPerm(srv1, { "X-Idempotency-Key": "cm-perm-001" }),
      sendPerm(srv1, { "X-Idempotency-Key": "cm-perm-001" }),
    ]);
    assert.equal(p1.status, 200);
    assert.equal(p2.status, 200);
    assert.equal(permissionCalls, 1);
    assert.ok(p1.data.deduplicated || p2.data.deduplicated);

    // 3. Replay after reload hits SQLite persisted record
    await srv1.close();
    srv1 = null;
    const srv2 = await startRouterServer({
      tmpDir,
      dbPath,
      onAction: async ({ kind }) => {
        if (kind === "permission") permissionCalls += 1;
      },
    });
    try {
      const p3 = await sendPerm(srv2, { "X-Idempotency-Key": "cm-perm-001" });
      assert.equal(p3.status, 200);
      assert.equal(p3.data.deduplicated, true);
      assert.equal(permissionCalls, 1);
    } finally {
      await srv2.close();
    }
  } finally {
    if (srv1) await srv1.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("per-session send lock serializes concurrent messages from two devices to the same idle session", async () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "lmcp-md-lock-"));
  const dbPath = path.join(tmpDir, "ui.sqlite");
  let pushCalls = 0;

  const srv = await startRouterServer({
    tmpDir,
    dbPath,
    onAction: async ({ kind }) => {
      await new Promise((r) => setTimeout(r, 45));
      if (kind === "push") pushCalls += 1;
    },
  });

  try {
    // Seed an idle session in SQLite
    const sessionKey = "mockeng:idle-session-1";
    srv.sessionCtl.uiDb.upsertSessions([
      {
        id: sessionKey,
        sessionId: "idle-session-1",
        engine: "mockeng",
        title: "Shared Idle Session",
        cwd: tmpDir,
        status: "ready",
        mtimeMs: Date.now(),
        sourcePath: path.join(tmpDir, "mock.jsonl"),
      },
    ]);

    const sendFromDevice = async (prompt, clientMsgId) => {
      const res = await fetch(`${srv.baseUrl}/api/ui/sessions/send`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...srv.authHeaders,
          "X-Idempotency-Key": clientMsgId,
        },
        body: JSON.stringify({ id: sessionKey, prompt, clientMsgId }),
      });
      return { status: res.status, data: await res.json() };
    };

    // Device A and Device B send two distinct messages concurrently to the same idle session
    const [devA, devB] = await Promise.all([
      sendFromDevice("from phone A", "cm-dev-a-1"),
      sendFromDevice("from desktop B", "cm-dev-b-1"),
    ]);

    assert.equal(devA.status, 200);
    assert.equal(devB.status, 200);
    // Exactly one dispatched immediately, the second saw active working task under the lock and queued cleanly
    assert.equal(pushCalls, 1);
    const queuedFlags = [Boolean(devA.data.queued), Boolean(devB.data.queued)].sort();
    assert.deepEqual(queuedFlags, [false, true]);

    // Retrying Device A's message after DB persistence deduplicates cleanly without extra push/queue
    const retryA = await sendFromDevice("from phone A", "cm-dev-a-1");
    assert.equal(retryA.status, 200);
    assert.equal(retryA.data.deduplicated, true);
    assert.equal(pushCalls, 1);
  } finally {
    await srv.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("isIdempotentPeerRpc permits failover only for explicitly keyed message POSTs and blocks unkeyed/arbitrary writes", () => {
  assert.equal(
    isIdempotentPeerRpc({
      method: "ui/http",
      params: {
        method: "POST",
        path: "/api/ui/sessions/send",
        headers: { "X-Idempotency-Key": "cm-123" },
      },
    }),
    true
  );
  assert.equal(
    isIdempotentPeerRpc({
      method: "ui/http",
      params: {
        method: "POST",
        path: "/api/ui/rooms/room_1/messages",
        body: JSON.stringify({ content: "hi", clientMsgId: "cm-room-9" }),
      },
    }),
    true
  );
  assert.equal(
    isIdempotentPeerRpc({
      method: "ui/http",
      params: {
        method: "POST",
        subPath: "/sessions/send",
        headers: { "X-Idempotency-Key": "cm-sub-1" },
      },
    }),
    true
  );
  assert.equal(
    isIdempotentPeerRpc({
      method: "peer/ui/http",
      params: {
        method: "POST",
        subPath: "/sessions/permission",
        headers: { "X-Idempotency-Key": "cm-perm-9" },
      },
    }),
    true
  );
  assert.equal(
    isIdempotentPeerRpc({
      method: "ui/http",
      params: {
        method: "POST",
        path: "/api/ui/sessions/create",
        bodyBase64: Buffer.from(JSON.stringify({ prompt: "hi", clientMsgId: "cm-new-1" })).toString("base64"),
      },
    }),
    true
  );
  // Missing idempotency key -> NOT safe for failover replay
  assert.equal(
    isIdempotentPeerRpc({
      method: "ui/http",
      params: {
        method: "POST",
        path: "/api/ui/sessions/send",
        body: JSON.stringify({ prompt: "no key" }),
      },
    }),
    false
  );
  // Non-whitelisted mutating endpoint even with header -> NOT safe
  assert.equal(
    isIdempotentPeerRpc({
      method: "ui/http",
      params: {
        method: "POST",
        path: "/api/ui/workspace/delete",
        headers: { "X-Idempotency-Key": "cm-del-1" },
      },
    }),
    false
  );
});

test("ui-db idempotency table stores, expires, and prunes records cleanly", () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "lmcp-uidb-idemp-"));
  const uiDb = openUiDb(path.join(tmpDir, "ui.sqlite"));
  try {
    const t0 = 1_700_000_000_000;
    assert.equal(
      uiDb.putIdempotencyRecord("send::s1::k1", { statusCode: 200, result: { ok: true, taskId: "t1" }, ttlMs: 10_000, nowMs: t0 }),
      true
    );
    const hit = uiDb.getIdempotencyRecord("send::s1::k1", t0 + 5_000);
    assert.equal(hit?.statusCode, 200);
    assert.equal(hit?.result?.taskId, "t1");
    assert.equal(uiDb.getIdempotencyRecord("send::s1::k1", t0 + 15_000), null);
    assert.equal(uiDb.pruneIdempotencyRecords(t0 + 15_000), 1);
  } finally {
    uiDb.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
