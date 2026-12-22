import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  SUPPORTED_UI_LOCALES,
  normalizeUiLocale,
  resolveUiLocale,
  resolveRuntimeLocale,
} from "../../src/core/locale.js";
import {
  SUPPORTED_UI_LOCALES as COPY_LOCALES,
  normalizeUiLocale as copyNormalizeUiLocale,
  resolveUiLocale as copyResolveUiLocale,
  resolveRuntimeLocale as copyResolveRuntimeLocale,
} from "../../src/ui/copy.js";
import { createRuntimeConfig } from "../../src/core/config.js";
import { createAuditLogger } from "../../src/core/audit.js";
import { createAuthService } from "../../src/core/auth.js";
import { createToolRegistry } from "../../src/tools/registry.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..", "..");

function getFreePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const addr = s.address();
      s.close(() => resolve(addr.port));
    });
    s.on("error", reject);
  });
}

async function waitForHealth(port, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`);
      if (res.status === 200) return await res.json();
    } catch {}
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`Server on port ${port} did not become healthy within ${timeoutMs}ms`);
}

test("src/core/locale.js matches src/ui/copy.js locale resolution behavior", () => {
  assert.deepEqual(SUPPORTED_UI_LOCALES, COPY_LOCALES);

  for (const raw of ["zh", "zh-CN", "zh_TW", "zh-Hant", "en-US", "ja-JP", "ko-KR", "fr", "de-DE", "es", "pt-BR", "auto", ""]) {
    assert.equal(normalizeUiLocale(raw), copyNormalizeUiLocale(raw));
  }
  for (const [pref, sys] of [
    ["auto", "ja-JP"],
    ["auto", "zh-TW"],
    ["auto", ""],
    ["zh-Hant", "en-US"],
    ["en", "zh-CN"],
  ]) {
    assert.equal(resolveUiLocale(pref, sys), copyResolveUiLocale(pref, sys));
    assert.equal(resolveRuntimeLocale(pref, sys), copyResolveRuntimeLocale(pref, sys));
  }
});

test("createToolRegistry lazy-loads Ajv, MCP SDK, and getAgentHub on first use", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "localmcp-lazy-reg-"));
  try {
    const config = createRuntimeConfig({
      env: {
        ...process.env,
        LOCAL_MCP_DATA_DIR: tmpDir,
        LOCAL_MCP_AUDIT_DIR: path.join(tmpDir, "audit"),
        LOCAL_MCP_ARTIFACT_DIR: path.join(tmpDir, "artifacts"),
        LOCAL_MCP_ALLOWED_ROOTS: tmpDir,
        LOCAL_MCP_SECRET_KEY: "lazy-test-secret",
      },
    });
    const audit = createAuditLogger({ auditDir: config.state.auditDir });
    const auth = createAuthService({ config });

    let hubLoadedCount = 0;
    let roomServiceLoadedCount = 0;
    const fakeHub = {
      roomService: null,
      async listAgents() {
        return { ok: true, engines: [], sessions: [], tasks: [] };
      },
    };
    const registry = createToolRegistry({
      config,
      auth,
      audit,
      getAgentHub: async () => {
        hubLoadedCount += 1;
        return fakeHub;
      },
      getLoadedAgentHub: () => (hubLoadedCount > 0 ? fakeHub : null),
      ensureRoomService: async () => {
        roomServiceLoadedCount += 1;
        fakeHub.roomService = {
          getRoomDetail: (id) => ({ room: { id }, messages: [] }),
          listRooms: () => [],
          createPendingQuestion: async (payload) => ({ ok: true, questionId: "q-demo", ...payload }),
        };
        return fakeHub.roomService;
      },
      portProxy: null,
      peerGateway: null,
    });

    const authCtx = { kind: "secret-key", scope: "local.control" };
    // Listing descriptors & hashing must not trigger getAgentHub or roomService
    const list = registry.descriptorsFor(authCtx);
    assert.ok(list.length >= 20);
    assert.ok(registry.computeToolsHash(authCtx).length === 16);
    assert.equal(hubLoadedCount, 0);
    assert.equal(roomServiceLoadedCount, 0);

    // First callTool triggers lazy Ajv validation and catches invalid schema args
    const invalidRes = await registry.callTool(
      { params: { name: "agent_list", arguments: { unknown_bad_prop: 123 } } },
      authCtx
    );
    assert.equal(invalidRes.isError, true);
    assert.match(invalidRes.content?.[0]?.text || "", /unknown property 'unknown_bad_prop'/);
    assert.equal(hubLoadedCount, 0, "schema validation failure must happen before loading agentHub");

    // Valid call triggers getAgentHub exactly once
    const validRes = await registry.callTool(
      { params: { name: "agent_list", arguments: {} } },
      authCtx
    );
    assert.equal(validRes.isError, undefined);
    assert.equal(hubLoadedCount, 1);
    assert.equal(roomServiceLoadedCount, 0);

    // Preview disables group rooms on agent_list(room_id) without lazily loading roomService
    const roomRes = await registry.callTool(
      { params: { name: "agent_list", arguments: { room_id: "r-demo" } } },
      authCtx
    );
    assert.equal(roomRes.isError, true);
    assert.match(roomRes.content?.[0]?.text || "", /disabled in this preview/i);
    assert.equal(roomServiceLoadedCount, 0);

    // Active ask_user flow still triggers ensureRoomService lazily on first use
    const askRes = await registry.callTool(
      { params: { name: "agent_notify", arguments: { action: "ask_user", message: "Proceed with release?" } } },
      authCtx
    );
    assert.equal(askRes.isError, undefined);
    assert.equal(roomServiceLoadedCount, 1);

    // createStatelessMcpServer lazily loads @modelcontextprotocol/sdk
    const mcpServer = await registry.createStatelessMcpServer(authCtx, { includeInstructions: false });
    assert.equal(typeof mcpServer.connect, "function");
    assert.equal(typeof mcpServer.close, "function");
    await mcpServer.close().catch(() => {});
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("isolated src/server.js lazy-loads agentHub, uiRouter, and preserves /health, /mcp, and /__local_admin/reload", async () => {
  const port = await getFreePort();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "localmcp-lazy-srv-"));
  const secretKey = "lazy-e2e-secret-key";
  const child = spawn(process.execPath, [path.join(REPO_ROOT, "src", "server.js")], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      PORT: String(port),
      LOCAL_MCP_DATA_DIR: tmpDir,
      LOCAL_MCP_AUDIT_DIR: path.join(tmpDir, "audit"),
      LOCAL_MCP_ARTIFACT_DIR: path.join(tmpDir, "artifacts"),
      LOCAL_MCP_ALLOWED_ROOTS: tmpDir,
      SECRET_KEY: secretKey,
      LOCAL_MCP_PEER_DISABLE_UDP_PUNCH: "1",
      LOCAL_MCP_PEER_LAN_DISCOVERY_PORT: "0",
    },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });

  try {
    const health = await waitForHealth(port, 15000);
    assert.equal(health.ok, true);

    const authHeaders = {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${secretKey}`,
    };

    // 1. /mcp tools/list works without loading heavy UI/SDK modules
    const listRes = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    assert.equal(listRes.status, 200);
    const listJson = await listRes.json();
    assert.ok(Array.isArray(listJson.result?.tools) && listJson.result.tools.length >= 20);

    // 2. /__local_admin/reload works cleanly
    const reloadRes = await fetch(`http://127.0.0.1:${port}/__local_admin/reload`, {
      method: "POST",
      headers: { authorization: `Bearer ${secretKey}` },
    });
    assert.equal(reloadRes.status, 200);
    const reloadJson = await reloadRes.json();
    assert.equal(reloadJson.ok, true);

    // 3. First UI route lazily initializes uiRouter + agentHub
    const chatRes = await fetch(`http://127.0.0.1:${port}/remote/chat`, {
      headers: { accept: "text/html" },
    });
    assert.equal(chatRes.status, 200);
    const chatHtml = await chatRes.text();
    assert.match(chatHtml, /<html/i);

    // 4. /__local_admin/shares works through lazy uiRouter
    const sharesRes = await fetch(`http://127.0.0.1:${port}/__local_admin/shares`, {
      headers: { authorization: `Bearer ${secretKey}` },
    });
    assert.equal(sharesRes.status, 200);
    const sharesJson = await sharesRes.json();
    assert.equal(sharesJson.ok, true);
    assert.equal(typeof sharesJson.activeCount, "number");
  } finally {
    try { child.kill("SIGTERM"); } catch {}
    await new Promise((r) => setTimeout(r, 300));
    try { child.kill("SIGKILL"); } catch {}
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
});
