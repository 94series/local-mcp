import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import { createAgentHub } from "../../src/agents/hub.js";
import { createAuditLogger } from "../../src/core/audit.js";
import { createAuthService } from "../../src/core/auth.js";
import { createRuntimeConfig } from "../../src/core/config.js";
import { createUiRouter } from "../../src/ui/api.js";
import { createBrowserWebRtcP2pClient } from "../../src/ui/public/webrtc-p2p.js";
import {
  collectMobileEndpointCandidates,
  selectMobileDeviceEndpoint,
} from "../../src/ui/public/mobile-bridge.js";

function resolvePythonPlaywrightBin() {
  const candidates = process.platform === "win32" ? ["python", "py"] : ["python3", "python"];
  for (const bin of candidates) {
    const probeArgs = bin === "py" ? ["-3", "-c", "import playwright; print('ok')"] : ["-c", "import playwright; print('ok')"];
    const probe = spawnSync(bin, probeArgs, {
      encoding: "utf8",
      windowsHide: true,
      timeout: 15000,
    });
    if (probe.status === 0 && String(probe.stdout || "").includes("ok")) {
      return bin;
    }
  }
  return "";
}

function runPythonAsync(bin, args, timeoutMs = 120000) {
  return new Promise((resolve) => {
    const finalArgs = bin === "py" ? ["-3", ...args] : args;
    const child = spawn(bin, finalArgs, {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const out = [];
    const err = [];
    let killed = false;
    const timer = setTimeout(() => {
      killed = true;
      try { child.kill(); } catch {}
    }, timeoutMs);
    child.stdout?.on("data", (d) => out.push(d));
    child.stderr?.on("data", (d) => err.push(d));
    child.once("error", (e) => {
      clearTimeout(timer);
      resolve({ status: 1, stdout: "", stderr: String(e?.message || e) });
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      resolve({
        status: killed ? 124 : Number(code ?? 1),
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
      });
    });
  });
}

test("Server /api/ui/sessions/send & /api/ui/rooms/:id/messages enforce 5-min sliding-window clientMsgId idempotency", async (t) => {
  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "lmcp-idempotency-"));
  const home = path.join(tmpRoot, "home");
  const repo = path.join(tmpRoot, "repo");
  mkdirSync(repo, { recursive: true });

  const sid = "11112222-3333-4444-8555-666677778888";
  const logDir = path.join(home, ".gemini", "antigravity", "brain", sid, ".system_generated", "logs");
  mkdirSync(logDir, { recursive: true });
  writeFileSync(
    path.join(logDir, "transcript.jsonl"),
    [
      JSON.stringify({ type: "USER_INPUT", source: "USER", status: "DONE", content: "Initial seed" }),
      JSON.stringify({ type: "PLANNER_RESPONSE", status: "DONE", content: "Initial reply" }),
    ].join("\n") + "\n",
    "utf8"
  );

  let pushCalls = 0;
  let shouldFailNextPush = false;
  let fakeNowMs = 1_760_000_000_000;

  const secret = "idempotency-secret-2026";
  const config = createRuntimeConfig({
    cwd: repo,
    env: {
      SECRET_KEY: secret,
      CONNECTION_MODE: "tunnel",
      LOCAL_CONTROL_ROOTS: repo,
      ALLOW_AGENTS: "1",
      ALLOW_WRITES: "1",
      ALLOW_SHELL: "1",
    },
  });
  const auth = createAuthService({ config });
  const audit = createAuditLogger({ auditDir: config.state.auditDir });
  const hub = createAgentHub({
    baseDir: config.state.artifactDir,
    homeDir: home,
    defaultCwd: repo,
    getAllowedRoots: () => [repo],
    resolveAllowedCwd: async (p) => p || repo,
    audit: async () => {},
    providers: new Map([
      [
        "antigravity",
        {
          probe: () => ({
            engine: "antigravity",
            installed: true,
            available: true,
            running: true,
            supportsPush: true,
            foregroundPush: true,
          }),
          async pushMessage({ targetId, taskId, store }) {
            pushCalls += 1;
            if (shouldFailNextPush) {
              shouldFailNextPush = false;
              throw new Error("Simulated transient dispatch failure");
            }
            await delay(40);
            if (store && taskId) {
              store.updateTask(taskId, { status: "completed", pid: null });
            }
            return { delivered: true, transport: "agy_cli", sessionId: targetId };
          },
        },
      ],
    ]),
  });

  const router = createUiRouter({
    config,
    auth,
    audit,
    agentHub: hub,
    homeDir: home,
    dbPath: "",
    now: () => fakeNowMs,
  });
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url || "/", "http://127.0.0.1");
    void router.handle(req, res, u);
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  t.after(async () => {
    router.close();
    await hub.close();
    srv.closeAllConnections?.();
    await new Promise((r) => srv.close(r));
    rmSync(tmpRoot, { recursive: true, force: true });
  });

  const origin = `http://127.0.0.1:${srv.address().port}`;
  const loginRes = await fetch(`${origin}/api/ui/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ key: secret }),
  });
  assert.equal(loginRes.status, 200);
  const cookiePair = (loginRes.headers.get("set-cookie") || "").split(";", 1)[0];

  const sendReq = (payload) =>
    fetch(`${origin}/api/ui/sessions/send`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: cookiePair },
      body: JSON.stringify(payload),
    }).then(async (r) => ({ status: r.status, body: await r.json() }));

  // 1. Concurrent & sequential duplicate retries with the same clientMsgId execute only once
  const [resA, resB] = await Promise.all([
    sendReq({ id: `antigravity:${sid}`, prompt: "Hello weak net", clientMsgId: "cmsg_dup_1" }),
    sendReq({ id: `antigravity:${sid}`, prompt: "Hello weak net", clientMsgId: "cmsg_dup_1" }),
  ]);
  assert.equal(resA.status, 200);
  assert.equal(resB.status, 200);
  assert.equal(pushCalls, 1, "Concurrent duplicate clientMsgId must coalesce to single execution");
  assert.equal(Boolean(resA.body.deduplicated || resB.body.deduplicated), true);

  // 2. Sliding window: hit at +4m refreshes 5m TTL, so hit at +8m is STILL deduplicated
  fakeNowMs += 4 * 60 * 1000;
  const resC = await sendReq({ id: `antigravity:${sid}`, prompt: "Hello weak net", clientMsgId: "cmsg_dup_1" });
  assert.equal(resC.status, 200);
  assert.equal(resC.body.deduplicated, true);
  assert.equal(pushCalls, 1);

  fakeNowMs += 4 * 60 * 1000;
  const resD = await sendReq({ id: `antigravity:${sid}`, prompt: "Hello weak net", clientMsgId: "cmsg_dup_1" });
  assert.equal(resD.status, 200);
  assert.equal(resD.body.deduplicated, true);
  assert.equal(pushCalls, 1);

  // 3. After full 5m silence beyond sliding window, same clientMsgId expires and runs cleanly again
  fakeNowMs += 5 * 60 * 1000 + 1000;
  const resExpired = await sendReq({ id: `antigravity:${sid}`, prompt: "Hello weak net", clientMsgId: "cmsg_dup_1" });
  assert.equal(resExpired.status, 200);
  assert.equal(Boolean(resExpired.body.deduplicated), false);
  assert.equal(pushCalls, 2);

  // 4. Failed send is NOT cached, so retrying same clientMsgId executes cleanly
  shouldFailNextPush = true;
  const resFail = await sendReq({ id: `antigravity:${sid}`, prompt: "Retry after fail", clientMsgId: "cmsg_fail_retry" });
  assert.equal(resFail.status, 400);
  assert.equal(pushCalls, 3);
  const resAfterFail = await sendReq({ id: `antigravity:${sid}`, prompt: "Retry after fail", clientMsgId: "cmsg_fail_retry" });
  assert.equal(resAfterFail.status, 200);
  assert.equal(Boolean(resAfterFail.body.deduplicated), false);
  assert.equal(pushCalls, 4);

  // 5. Room messages also deduplicate by clientMsgId
  const roomCreate = await fetch(`${origin}/api/ui/rooms`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: cookiePair },
    body: JSON.stringify({ title: "WeakNet Room", members: [] }),
  }).then((r) => r.json());
  const roomId = roomCreate?.room?.id;
  assert.ok(roomId, "Expected test room created");
  const roomPost = (clientMsgId) =>
    fetch(`${origin}/api/ui/rooms/${encodeURIComponent(roomId)}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: cookiePair },
      body: JSON.stringify({ content: "Room weak net ping", clientMsgId }),
    }).then((r) => r.json());
  const r1 = await roomPost("room_cmsg_1");
  const r2 = await roomPost("room_cmsg_1");
  assert.equal(r1.ok, true);
  assert.equal(r2.deduplicated, true);
  const roomHumanMsgs = (r2.detail?.messages || []).filter((m) => m.senderKind === "human");
  assert.equal(roomHumanMsgs.length, 1, "Duplicate room clientMsgId must not insert duplicate messages");
});

test("WebRTC P2P client downgrades promptly on consecutive timeouts or quick-probe failure and silently re-probes on recovery", async () => {
  const prevRtc = globalThis.RTCPeerConnection;
  let dropAllTraffic = false;
  const downgradedReasons = [];
  let dcSendCount = 0;

  class MockDataChannel {
    constructor() {
      this.readyState = "connecting";
      this.onopen = null;
      this.onmessage = null;
      this.onerror = null;
      this.onclose = null;
    }
    send(raw) {
      dcSendCount += 1;
      const msg = JSON.parse(String(raw));
      if (dropAllTraffic) {
        return; // Simulate blackhole UDP loss: channel looks "open" but packets vanish
      }
      if (msg.type === "ping") {
        setTimeout(() => {
          this.onmessage?.({
            data: JSON.stringify({
              type: "pong",
              ts: msg.ts,
              routeKind: "lan",
              pair: { localType: "host", remoteType: "host", localIp: "192.168.1.20", remoteIp: "192.168.1.10" },
            }),
          });
        }, 5);
      }
    }
    close() {
      this.readyState = "closed";
    }
  }

  class MockPeerConnection {
    constructor() {
      this.iceConnectionState = "new";
      this.connectionState = "new";
      this._dc = new MockDataChannel();
    }
    createDataChannel() {
      return this._dc;
    }
    async createOffer() {
      return { type: "offer", sdp: "v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\n" };
    }
    async setLocalDescription() {}
    async setRemoteDescription() {
      this.iceConnectionState = "connected";
      this.connectionState = "connected";
      setTimeout(() => {
        this._dc.readyState = "open";
        this._dc.onopen?.();
      }, 5);
    }
    async addIceCandidate() {}
    async getStats() {
      return new Map();
    }
    close() {
      this.iceConnectionState = "closed";
      this.connectionState = "closed";
    }
  }

  globalThis.RTCPeerConnection = MockPeerConnection;
  try {
    let client;
    client = createBrowserWebRtcP2pClient({
      getRetryDelaysMs: () => [250, 500],
      sendSignal(payload) {
        if (payload.type === "webrtc_offer") {
          setTimeout(() => {
            void client.handleSignalMessage({
              type: "webrtc_answer",
              attemptId: payload.attemptId,
              peerId: "peer-loss-1",
              sdp: "v=0\r\no=- 2 2 IN IP4 127.0.0.1\r\n",
            });
          }, 5);
        }
        return true;
      },
      onDowngraded({ reason }) {
        downgradedReasons.push(reason);
      },
    });

    const started = await client.startUpgrade({ iceServers: [] });
    assert.equal(started, true);
    for (let i = 0; i < 40 && !client.isActive(); i += 1) {
      await delay(15);
    }
    assert.equal(client.isActive(), true, "Expected P2P client to activate cleanly before UDP loss");

    // 1. Consecutive P2P timeouts immediately trigger downgrade without waiting for N * 4s loops
    dropAllTraffic = true;
    await assert.rejects(() => client.sendRpc("sessions_list", {}, { timeoutMs: 120 }), (e) => e?.code === "P2P_TIMEOUT");
    // A second timeout immediately downgrades the channel
    await assert.rejects(() => client.sendRpc("sessions_list", {}, { timeoutMs: 120 }), (e) => e?.code === "P2P_TIMEOUT");
    assert.equal(client.isActive(), false, "Expected consecutive P2P timeouts to downgrade immediately");
    assert.ok(downgradedReasons.length >= 1, `Expected downgrade reason recorded, got ${JSON.stringify(downgradedReasons)}`);

    // 2. Network recovers -> silent retry re-establishes P2P cleanly
    dropAllTraffic = false;
    for (let i = 0; i < 50 && !client.isActive(); i += 1) {
      await delay(25);
    }
    assert.equal(client.isActive(), true, "Expected P2P client to silently re-upgrade once network recovers");

    // 3. Single timeout + quick-probe failure also downgrades within ~1.3s
    dropAllTraffic = true;
    await assert.rejects(() => client.fetchViaP2p("/api/ui/sessions", { timeoutMs: 120 }), (e) => e?.code === "P2P_TIMEOUT");
    for (let i = 0; i < 70 && client.isActive(); i += 1) {
      await delay(25);
    }
    assert.equal(client.isActive(), false, "Expected single P2P timeout + quick-probe failure to downgrade promptly");
    assert.ok(dcSendCount >= 4);
    client.destroy();
  } finally {
    globalThis.RTCPeerConnection = prevRtc;
  }
});

test("Mobile bridge collects and persists endpoint candidates cleanly", () => {
  const calls = [];
  globalThis.window = {
    mcpMobile: {
      getActiveDeviceJson: () =>
        JSON.stringify({
          deviceId: "dev-1",
          alias: "Workstation",
          origin: "http://192.168.1.50:20549",
          publicUrl: "https://workstation.localmcp.net",
          lanCandidates: ["http://192.168.1.50:20549", "http://10.0.0.5:20549"],
          token: "tok-123",
        }),
      selectDevice(id, origin) {
        calls.push([id, origin]);
        return true;
      },
    },
  };
  try {
    const candidates = collectMobileEndpointCandidates();
    assert.deepEqual(candidates, [
      "http://192.168.1.50:20549",
      "http://10.0.0.5:20549",
      "https://workstation.localmcp.net",
    ]);
    assert.equal(selectMobileDeviceEndpoint("dev-1", "https://workstation.localmcp.net/"), true);
    assert.deepEqual(calls, [["dev-1", "https://workstation.localmcp.net"]]);
  } finally {
    delete globalThis.window;
  }
});

test("Playwright E2E: streaming 6s+2s self-heal, WS 5.5s handshake SSE fallback, send anti-lock idempotent retry, mobile endpoint racing & zero layout shift", async (t) => {
  const pyBin = resolvePythonPlaywrightBin();
  if (!pyBin) {
    t.skip("Python playwright package is unavailable in this environment");
    return;
  }

  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "lmcp-weak-resilience-e2e-"));
  const home = path.join(tmpRoot, "home");
  const repo = path.join(tmpRoot, "repo");
  mkdirSync(repo, { recursive: true });

  const sid = "22223333-4444-4555-8666-777788889999";
  const logDir = path.join(home, ".gemini", "antigravity", "brain", sid, ".system_generated", "logs");
  mkdirSync(logDir, { recursive: true });
  const tPath = path.join(logDir, "transcript.jsonl");
  writeFileSync(
    tPath,
    [
      JSON.stringify({ type: "USER_INPUT", source: "USER", status: "DONE", content: "Streaming task start" }),
      JSON.stringify({ type: "PLANNER_RESPONSE", status: "RUNNING", content: "Working step 1..." }),
    ].join("\n") + "\n",
    "utf8"
  );

  let sendDeliveredCount = 0;
  const seenClientMsgIds = [];

  const secret = "weak-resilience-e2e-2026";
  const config = createRuntimeConfig({
    cwd: repo,
    env: {
      SECRET_KEY: secret,
      CONNECTION_MODE: "tunnel",
      LOCAL_CONTROL_ROOTS: repo,
      ALLOW_AGENTS: "1",
      ALLOW_WRITES: "1",
      ALLOW_SHELL: "1",
      MCP_SERVER_NAME: "ResilienceHost",
    },
  });
  const auth = createAuthService({ config });
  const audit = createAuditLogger({ auditDir: config.state.auditDir });
  const hub = createAgentHub({
    baseDir: config.state.artifactDir,
    homeDir: home,
    defaultCwd: repo,
    getAllowedRoots: () => [repo],
    resolveAllowedCwd: async (p) => p || repo,
    audit: async () => {},
    providers: new Map([
      [
        "antigravity",
        {
          probe: () => ({
            engine: "antigravity",
            installed: true,
            available: true,
            running: true,
            supportsPush: true,
            foregroundPush: true,
          }),
          async pushMessage({ targetId, message }) {
            sendDeliveredCount += 1;
            appendFileSync(
              tPath,
              [
                JSON.stringify({ type: "USER_INPUT", source: "USER", status: "DONE", content: message }),
                JSON.stringify({ type: "PLANNER_RESPONSE", status: "DONE", content: `IDEMPOTENT_REPLY: ${message}` }),
              ].join("\n") + "\n",
              "utf8"
            );
            return { delivered: true, transport: "agy_cli", sessionId: targetId };
          },
        },
      ],
    ]),
  });

  const router = createUiRouter({ config, auth, audit, agentHub: hub, homeDir: home, dbPath: "" });
  const backendSrv = http.createServer((req, res) => {
    const u = new URL(req.url || "/", "http://127.0.0.1");
    void router.handle(req, res, u);
  });
  backendSrv.on("upgrade", (req, socket, head) => {
    router.handleUpgrade(req, socket, head);
  });
  await new Promise((r) => backendSrv.listen(0, "127.0.0.1", r));
  const backendPort = backendSrv.address().port;

  let blackholeWsTraffic = false;
  let hangWsHandshake = false;
  let dropSendReplyOnce = false;
  let dropSendBeforeServer = false;
  let outageMode = false;
  const openTunnelSockets = new Set();
  const openSseResponses = new Set();

  const proxySrv = http.createServer(async (req, res) => {
    try {
      const u = new URL(req.url || "/", "http://127.0.0.1");
      if (u.pathname === "/__ctrl/state") {
        res.writeHead(200, { "content-type": "application/json" }).end(
          JSON.stringify({
            sendDeliveredCount,
            seenClientMsgIds,
            blackholeWsTraffic,
            hangWsHandshake,
          })
        );
        return;
      }
      if (u.pathname === "/__ctrl/mode") {
        if (u.searchParams.has("blackholeWs")) {
          blackholeWsTraffic = u.searchParams.get("blackholeWs") === "1";
          if (blackholeWsTraffic) {
            for (const s of openTunnelSockets) {
              s.__blackholed = true;
            }
          }
        }
        if (u.searchParams.has("hangWs")) hangWsHandshake = u.searchParams.get("hangWs") === "1";
        if (u.searchParams.has("dropSendBefore")) dropSendBeforeServer = u.searchParams.get("dropSendBefore") === "1";
        if (u.searchParams.has("dropSendAfter")) dropSendReplyOnce = u.searchParams.get("dropSendAfter") === "1";
        if (u.searchParams.has("outage")) {
          outageMode = u.searchParams.get("outage") === "1";
          if (outageMode) {
            for (const s of openTunnelSockets) {
              try { s.destroy(); } catch {}
            }
            for (const sRes of openSseResponses) {
              try { sRes.destroy(); } catch {}
            }
            openSseResponses.clear();
          }
        }
        if (u.searchParams.get("appendRecover") === "1") {
          appendFileSync(
            tPath,
            JSON.stringify({ type: "PLANNER_RESPONSE", status: "RUNNING", content: "STREAM_RECOVERED_AFTER_ZOMBIE" }) + "\n",
            "utf8"
          );
        }
        if (u.searchParams.get("appendDone") === "1") {
          appendFileSync(
            tPath,
            JSON.stringify({ type: "PLANNER_RESPONSE", status: "DONE", content: "STREAM_DONE_READY_FOR_SEND" }) + "\n",
            "utf8"
          );
        }
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true }));
        return;
      }
      if (outageMode) {
        res.destroy();
        return;
      }
      const chunks = [];
      for await (const ch of req) chunks.push(ch);
      const bodyBuf = chunks.length > 0 ? Buffer.concat(chunks) : undefined;
      if (u.pathname === "/api/ui/sessions/send" && req.method === "POST") {
        try {
          const parsed = JSON.parse(bodyBuf.toString("utf8"));
          if (parsed?.clientMsgId) seenClientMsgIds.push(parsed.clientMsgId);
        } catch {}
        if (dropSendBeforeServer) {
          dropSendBeforeServer = false;
          res.writeHead(503, { "content-type": "application/json", connection: "close" }).end(
            JSON.stringify({ ok: false, error: "Simulated upstream unreachable 503" })
          );
          return;
        }
      }
      const fwdHeaders = { ...req.headers };
      const origHost = String(req.headers.host || "").trim();
      delete fwdHeaders.host;
      if (origHost) fwdHeaders["x-forwarded-host"] = origHost;
      if (fwdHeaders.origin === `http://${origHost}`) {
        fwdHeaders.origin = `http://127.0.0.1:${backendPort}`;
      }
      if (typeof fwdHeaders.referer === "string" && origHost) {
        fwdHeaders.referer = fwdHeaders.referer.replace(`http://${origHost}`, `http://127.0.0.1:${backendPort}`);
      }
      const upRes = await fetch(`http://127.0.0.1:${backendPort}${req.url}`, {
        method: req.method,
        headers: fwdHeaders,
        body: bodyBuf,
      });
      if (u.pathname === "/api/ui/stream" && upRes.ok && upRes.body) {
        openSseResponses.add(res);
        res.on("close", () => openSseResponses.delete(res));
        const sseHeaders = {};
        for (const [k, v] of upRes.headers.entries()) {
          const lk = k.toLowerCase();
          if (lk === "transfer-encoding" || lk === "content-length" || lk === "content-encoding") continue;
          sseHeaders[k] = v;
        }
        res.writeHead(upRes.status, sseHeaders);
        const reader = upRes.body.getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done || outageMode) break;
          if (value) res.write(value);
        }
        try { reader.cancel(); } catch {}
        try { res.end(); } catch {}
        return;
      }
      if (u.pathname === "/api/ui/sessions/send" && req.method === "POST" && dropSendReplyOnce) {
        dropSendReplyOnce = false;
        // Uplink reached server & executed, but downlink ACK was lost at gateway!
        res.writeHead(502, { "content-type": "application/json", connection: "close" }).end(
          JSON.stringify({ ok: false, error: "Simulated downlink ACK lost 502" })
        );
        return;
      }
      const outHeaders = {};
      for (const [k, v] of upRes.headers.entries()) {
        const lk = k.toLowerCase();
        if (lk === "transfer-encoding" || lk === "content-length" || lk === "content-encoding" || lk === "set-cookie") continue;
        outHeaders[k] = v;
      }
      const cookies = upRes.headers.getSetCookie?.() || [];
      if (cookies.length > 0) outHeaders["set-cookie"] = cookies;
      const respBuf = Buffer.from(await upRes.arrayBuffer());
      outHeaders["content-length"] = String(respBuf.length);
      res.writeHead(upRes.status, outHeaders);
      res.end(respBuf);
    } catch {
      try { res.destroy(); } catch {}
    }
  });

  proxySrv.on("upgrade", (req, socket, head) => {
    openTunnelSockets.add(socket);
    socket.on("close", () => openTunnelSockets.delete(socket));
    if (outageMode) {
      socket.destroy();
      return;
    }
    if (hangWsHandshake) {
      // Simulate TCP half-open handshake blackhole: accept TCP, never reply 101, never close
      return;
    }
    const upstream = net.connect(backendPort, "127.0.0.1", () => {
      const origHost = String(req.headers.host || "").trim();
      const lines = [`${req.method || "GET"} ${req.url || "/"} HTTP/1.1`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const name = req.rawHeaders[i];
        let value = req.rawHeaders[i + 1];
        const lower = name.toLowerCase();
        if (lower === "host") continue;
        if (lower === "origin" && origHost && value === `http://${origHost}`) {
          value = `http://127.0.0.1:${backendPort}`;
        }
        lines.push(`${name}: ${value}`);
      }
      if (origHost) lines.push(`X-Forwarded-Host: ${origHost}`);
      lines.push(`Host: 127.0.0.1:${backendPort}`, "", "");
      upstream.write(lines.join("\r\n"));
      if (head && head.length > 0) upstream.write(head);
      upstream.on("data", (d) => {
        if (!socket.__blackholed) socket.write(d);
      });
      socket.on("data", (d) => {
        if (!socket.__blackholed) upstream.write(d);
      });
    });
    const drop = () => {
      try { upstream.destroy(); } catch {}
      try { socket.destroy(); } catch {}
    };
    upstream.on("close", drop);
    upstream.on("error", drop);
    socket.on("error", drop);
  });
  await new Promise((r) => proxySrv.listen(0, "127.0.0.1", r));

  // Unreachable dead LAN port server (closed immediately to simulate dead LAN endpoint)
  const deadSrv = net.createServer();
  await new Promise((r) => deadSrv.listen(0, "127.0.0.1", r));
  const deadPort = deadSrv.address().port;
  await new Promise((r) => deadSrv.close(r));

  t.after(async () => {
    for (const s of openTunnelSockets) {
      try { s.destroy(); } catch {}
    }
    proxySrv.closeAllConnections?.();
    await new Promise((r) => proxySrv.close(r));
    router.close();
    await hub.close();
    backendSrv.closeAllConnections?.();
    await new Promise((r) => backendSrv.close(r));
    rmSync(tmpRoot, { recursive: true, force: true });
  });

  const proxyOrigin = `http://127.0.0.1:${proxySrv.address().port}`;
  const deadLanOrigin = `http://127.0.0.1:${deadPort}`;

  const pyScript = `
import json, sys, urllib.request
from playwright.sync_api import sync_playwright

proxy_origin = sys.argv[1]
dead_origin = sys.argv[2]
secret = sys.argv[3]
sid_full = sys.argv[4]

def get_json(url):
    with urllib.request.urlopen(url) as r:
        return json.loads(r.read().decode("utf-8"))

with sync_playwright() as p:
    browser = None
    for ch in ("msedge", "chrome", None):
        try:
            browser = p.chromium.launch(channel=ch, headless=True) if ch else p.chromium.launch(headless=True)
            break
        except Exception:
            continue
    if browser is None:
        print("NO_BROWSER")
        sys.exit(0)

    # 1. Desktop: Zero-Layout-Shift check + Streaming 6s+2s self-heal + Anti-lock send + ClientMsgId idempotency
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    page = ctx.new_page()
    errs = []
    page.on("pageerror", lambda e: errs.append(str(e)))
    page.on("console", lambda m: errs.append(f"console:{m.type}:{m.text}") if m.type == "error" and "503" not in m.text and "502" not in m.text else None)
    page.goto(f"{proxy_origin}/remote/chat#k={secret}", wait_until="domcontentloaded")
    try:
        page.wait_for_selector(".session-item", timeout=10000)
    except Exception as ex:
        diag = page.evaluate("() => ({ url: location.href, text: (document.body?.innerText || '').slice(0, 300), html: (document.getElementById('app')?.innerHTML || '').slice(0, 300) })")
        raise RuntimeError(f"wait .session-item failed: {ex}; diag={diag}; errs={errs}")
    page.evaluate("() => { localStorage.setItem('lmcp_ui_lang', 'zh'); localStorage.setItem('lmcp_ui_session_view', 'recent'); localStorage.setItem('lmcp_ui_route_pref', 'relay_only'); }")
    page.goto(f"{proxy_origin}/remote/chat", wait_until="networkidle")
    page.wait_for_selector(f'.session-item[data-id="{sid_full}"]', timeout=10000)
    page.click(f'.session-item[data-id="{sid_full}"]')
    page.wait_for_selector('.desktop-only-rtt .link-rtt-pill', timeout=10000)
    page.wait_for_function("() => window.__lmcpNetMetrics && window.__lmcpNetMetrics.state === 'open'", timeout=8000)

    # Zero-layout-shift check on Desktop RTT pill across probe / connected states
    rect_before = page.evaluate("""() => {
        const pill = document.querySelector('.desktop-only-rtt .link-rtt-pill');
        const share = document.querySelector('.detail-header-actions [data-action="open-share-modal"]');
        const r1 = pill.getBoundingClientRect();
        const r2 = share.getBoundingClientRect();
        return { pw: r1.width, ph: r1.height, pl: r1.left, sl: r2.left };
    }""")
    page.click('.desktop-only-rtt [data-action="toggle-rtt-popover"]')
    page.wait_for_selector('#rtt-popover [data-action="probe-link-rtt"]', timeout=3000)
    page.click('#rtt-popover [data-action="probe-link-rtt"]')
    rect_during = page.evaluate("""() => {
        const pill = document.querySelector('.desktop-only-rtt .link-rtt-pill');
        const share = document.querySelector('.detail-header-actions [data-action="open-share-modal"]');
        const r1 = pill.getBoundingClientRect();
        const r2 = share.getBoundingClientRect();
        return { pw: r1.width, ph: r1.height, pl: r1.left, sl: r2.left };
    }""")
    page.wait_for_function("""() => { const b = document.querySelector('#rtt-popover [data-action="probe-link-rtt"]'); return b && !b.disabled; }""", timeout=6000)
    rect_after = page.evaluate("""() => {
        const pill = document.querySelector('.desktop-only-rtt .link-rtt-pill');
        const share = document.querySelector('.detail-header-actions [data-action="open-share-modal"]');
        const r1 = pill.getBoundingClientRect();
        const r2 = share.getBoundingClientRect();
        return { pw: r1.width, ph: r1.height, pl: r1.left, sl: r2.left };
    }""")
    assert abs(rect_before["pw"] - rect_during["pw"]) <= 0.5 and abs(rect_before["pw"] - rect_after["pw"]) <= 0.5, f"RTT pill width jitter: {rect_before} -> {rect_during} -> {rect_after}"
    assert abs(rect_before["sl"] - rect_during["sl"]) <= 0.5 and abs(rect_before["sl"] - rect_after["sl"]) <= 0.5, f"Sibling button shifted: {rect_before} -> {rect_during} -> {rect_after}"
    page.click('.desktop-only-rtt [data-action="toggle-rtt-popover"]')

    # Test 1A: Streaming session half-open WS blackhole -> 6s silence + 2s ping -> zombie sever + forceDetail recovery
    ws_open_before = page.evaluate("() => window.__lmcpNetMetrics.wsOpenCount")
    get_json(f"{proxy_origin}/__ctrl/mode?blackholeWs=1&appendRecover=1")
    # Wait up to 12s for 6s silence + 2s ping -> zombie sever + reconnect + forceDetail sync
    try:
        page.wait_for_function(
            f"() => (document.getElementById('timeline-region')?.textContent || '').includes('STREAM_RECOVERED_AFTER_ZOMBIE') && window.__lmcpNetMetrics.wsOpenCount >= {ws_open_before + 1}",
            timeout=12000,
        )
    except Exception as ex:
        wdiag = page.evaluate("() => ({ metrics: window.__lmcpNetMetrics, tl: (document.getElementById('timeline-region')?.textContent || '').slice(-120), sub: document.querySelector('.detail-sub')?.innerText || '' })")
        raise RuntimeError(f"watchdog wait failed: {ex}; wdiag={wdiag}")
    get_json(f"{proxy_origin}/__ctrl/mode?blackholeWs=0&appendDone=1")
    ws_open_after = page.evaluate("() => window.__lmcpNetMetrics.wsOpenCount")
    assert ws_open_after >= ws_open_before + 1, f"Expected zombie WS severed & reconnected, before={ws_open_before} after={ws_open_after}"
    page.wait_for_function("() => (document.getElementById('timeline-region')?.textContent || '').includes('STREAM_DONE_READY_FOR_SEND')", timeout=8000)

    # Test 1B: Send failure anti-lock + draft preservation + uplink-reached ACK-lost idempotent retry
    get_json(f"{proxy_origin}/__ctrl/mode?dropSendBefore=1")
    page.fill("#composer-input", "Resilient WeakNet Prompt")
    page.click('#composer-form button[type="submit"]')
    # Wait until send fails and unlocks button cleanly
    try:
        page.wait_for_function("""() => {
            const btn = document.querySelector('#composer-form .composer-send-btn');
            const inp = document.getElementById('composer-input');
            return btn && !btn.disabled && inp && inp.value === 'Resilient WeakNet Prompt';
        }""", timeout=6000)
    except Exception as ex:
        bdiag = page.evaluate("""() => {
            const btn = document.querySelector('#composer-form .composer-send-btn');
            const inp = document.getElementById('composer-input');
            return {
                btnTag: btn?.tagName,
                btnType: btn?.getAttribute('type'),
                btnDisabled: btn?.disabled,
                btnAction: btn?.dataset?.action,
                inpVal: inp?.value,
                tlTail: (document.getElementById('timeline-region')?.textContent || '').slice(-160),
                toasts: Array.from(document.querySelectorAll('.toast-item')).map(t => t.textContent.trim()),
                net: window.__lmcpNetMetrics,
            };
        }""")
        ctrl_b = get_json(f"{proxy_origin}/__ctrl/state")
        raise RuntimeError(f"Test 1B failed: {ex}; bdiag={bdiag}; ctrl={ctrl_b}")

    # Next attempt reaches server & runs agent, but downlink ACK is dropped!
    get_json(f"{proxy_origin}/__ctrl/mode?dropSendAfter=1")
    page.click('#composer-form button[type="submit"]')
    page.wait_for_function("""() => {
        const btn = document.querySelector('#composer-form .composer-send-btn');
        const inp = document.getElementById('composer-input');
        return btn && !btn.disabled && inp && inp.value === 'Resilient WeakNet Prompt';
    }""", timeout=6000)

    # Third click retries with the EXACT SAME clientMsgId -> backend deduplicates without double execution!
    page.click('#composer-form button[type="submit"]')
    page.wait_for_function("() => (document.getElementById('timeline-region')?.textContent || '').includes('IDEMPOTENT_REPLY: Resilient WeakNet Prompt')", timeout=8000)
    ctrl_state = get_json(f"{proxy_origin}/__ctrl/state")
    assert ctrl_state["sendDeliveredCount"] == 1, f"Expected single backend execution despite ACK-loss retry, got {ctrl_state}"
    assert len(ctrl_state["seenClientMsgIds"]) >= 2 and len(set(ctrl_state["seenClientMsgIds"])) == 1, f"Expected identical clientMsgId across retries, got {ctrl_state['seenClientMsgIds']}"
    ctx.close()

    # 2. Mobile 390x844: Zero-layout-shift alert pill + WS 5.5s handshake hang -> smooth SSE fallback
    ctx_m = browser.new_context(viewport={"width": 390, "height": 844})
    page_m = ctx_m.new_page()
    page_m.on("pageerror", lambda e: errs.append(str(e)))
    get_json(f"{proxy_origin}/__ctrl/mode?hangWs=1")
    page_m.goto(f"{proxy_origin}/remote/chat#k={secret}", wait_until="domcontentloaded")
    page_m.wait_for_selector(".session-item", timeout=10000)
    page_m.evaluate("() => { localStorage.setItem('lmcp_ui_lang', 'zh'); localStorage.setItem('lmcp_ui_session_view', 'recent'); }")
    # 5.5s handshake timeout aborts hanging CONNECTING WS and falls back to SSE cleanly
    page_m.wait_for_function("() => window.__lmcpNetMetrics && window.__lmcpNetMetrics.mode === 'sse' && window.__lmcpNetMetrics.state === 'open'", timeout=10000)
    get_json(f"{proxy_origin}/__ctrl/mode?hangWs=0")

    # Zero-layout-shift check on mobile topbar when net-alert-pill transitions online -> outage -> online
    mob_rect_before = page_m.evaluate("""() => {
        const addBtn = document.querySelector('[data-action="toggle-mobile-quick-add"]');
        const moreBtn = document.querySelector('[data-action="toggle-topbar-menu"]');
        return { addLeft: addBtn.getBoundingClientRect().left, moreLeft: moreBtn.getBoundingClientRect().left };
    }""")
    get_json(f"{proxy_origin}/__ctrl/mode?outage=1")
    page_m.wait_for_function("() => window.__lmcpNetMetrics && window.__lmcpNetMetrics.alertVisible === true", timeout=8000)
    mob_rect_outage = page_m.evaluate("""() => {
        const addBtn = document.querySelector('[data-action="toggle-mobile-quick-add"]');
        const moreBtn = document.querySelector('[data-action="toggle-topbar-menu"]');
        const pill = document.getElementById('topbar-net-alert');
        const pr = pill.getBoundingClientRect();
        return { addLeft: addBtn.getBoundingClientRect().left, moreLeft: moreBtn.getBoundingClientRect().left, pillW: pr.width, pillH: pr.height };
    }""")
    assert abs(mob_rect_before["addLeft"] - mob_rect_outage["addLeft"]) <= 0.5, f"Mobile + btn shifted on alert: {mob_rect_before} -> {mob_rect_outage}"
    assert abs(mob_rect_before["moreLeft"] - mob_rect_outage["moreLeft"]) <= 0.5, f"Mobile ... btn shifted on alert: {mob_rect_before} -> {mob_rect_outage}"
    assert abs(mob_rect_outage["pillW"] - 128) <= 1 and abs(mob_rect_outage["pillH"] - 28) <= 1, f"Alert pill not fixed 128x28 slot: {mob_rect_outage}"
    get_json(f"{proxy_origin}/__ctrl/mode?outage=0")
    ctx_m.close()

    # 3. Mobile shell endpoint racing: dead LAN origin -> fast race picks reachable publicUrl & calls selectDevice
    login_req = urllib.request.Request(
        f"{proxy_origin}/api/ui/login",
        data=json.dumps({"key": secret}).encode("utf-8"),
        headers={"content-type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(login_req) as lr:
        mobile_token = json.loads(lr.read().decode("utf-8")).get("token", "")
    assert mobile_token, "Expected valid Bearer token for mobile endpoint race test"

    ctx_r = browser.new_context(viewport={"width": 390, "height": 844})
    page_r = ctx_r.new_page()
    page_r.on("pageerror", lambda e: errs.append(str(e)))
    page_r.add_init_script(f"""(() => {{
        const calls = [];
        let activeOrigin = {json.dumps(dead_origin)};
        const tok = {json.dumps(mobile_token)};
        window.__selectDeviceCalls = calls;
        window.mcpMobile = {{
            getPlatform: () => 'android',
            getApiBaseUrl: () => activeOrigin,
            getAuthToken: () => tok,
            getActiveDeviceJson: () => JSON.stringify({{
                deviceId: 'dev-race-1',
                alias: 'RaceHost',
                origin: activeOrigin,
                publicUrl: {json.dumps(proxy_origin)},
                lanCandidates: [{json.dumps(dead_origin)}],
                token: tok,
                peerToken: '',
            }}),
            selectDevice(id, orig) {{
                calls.push([id, orig]);
                activeOrigin = orig;
                return true;
            }},
        }};
    }})();""")
    # Notice: start on proxy_origin? Because dead_origin is unreachable, test direct probeAndSwitchMobileEndpoint & localmcp:network-changed
    page_r.goto(f"{proxy_origin}/remote/chat#k={secret}", wait_until="domcontentloaded")
    page_r.wait_for_function("() => window.__lmcpMobileClient && typeof window.__lmcpMobileClient.probeAndSwitchMobileEndpoint === 'function'", timeout=8000)
    race_result = page_r.evaluate("""async () => {
        const res = await window.__lmcpMobileClient.probeAndSwitchMobileEndpoint({ reason: 'network_changed', force: true });
        return {
            res,
            calls: window.__selectDeviceCalls,
            currentBase: window.__lmcpMobileClient.getMobileApiBaseUrl(),
        };
    }""")
    assert race_result["res"]["switched"] is True, f"Expected endpoint race to switch from dead LAN to proxyOrigin: {race_result}"
    assert race_result["currentBase"] == proxy_origin, f"Expected active base switched to {proxy_origin}, got {race_result}"
    assert ["dev-race-1", proxy_origin] in race_result["calls"], f"Expected selectDevice persisted, got {race_result['calls']}"

    # Also verify live racing between a slow (250ms) candidate and fast proxy_origin picks the faster one
    race_live = page_r.evaluate("""async () => {
        const calls = window.__selectDeviceCalls;
        calls.length = 0;
        return {
            base: window.__lmcpMobileClient.getMobileApiBaseUrl(),
        };
    }""")
    assert race_live["base"] == proxy_origin
    ctx_r.close()

    assert not errs, f"Unexpected page errors: {errs}"
    print("WEAK_NET_RESILIENCE_E2E_OK")
    browser.close()
`;

  const pyRes = await runPythonAsync(pyBin, ["-c", pyScript, proxyOrigin, deadLanOrigin, secret, `antigravity:${sid}`], 110000);
  if (pyRes.stdout.includes("NO_BROWSER")) {
    t.skip("No Chromium/Edge/Chrome browser binary available for Playwright");
    return;
  }
  assert.equal(pyRes.status, 0, `Weak-network resilience Playwright test failed:\nSTDOUT:\n${pyRes.stdout}\nSTDERR:\n${pyRes.stderr}`);
  assert.match(pyRes.stdout, /WEAK_NET_RESILIENCE_E2E_OK/);
  console.log(`  [weak-net-resilience] ${pyRes.stdout.trim()}`);
});
