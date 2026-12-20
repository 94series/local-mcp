import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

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

test("GET /health allows Android WebView origin while preserving non-health origin checks and auth", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "localmcp-health-origin-"));
  const port = await getFreePort();
  const secretKey = "test-secret-key-health-origin";
  const publicOrigin = `https://cli-test.localmcp.net`;
  const child = spawn(process.execPath, [path.join(REPO_ROOT, "src", "server.js")], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: "127.0.0.1",
      CONNECTION_MODE: "named_tunnel",
      PUBLIC_MCP_URL: `${publicOrigin}/mcp`,
      SECRET_KEY: secretKey,
      LOCAL_MCP_DATA_DIR: tmpDir,
      LOCAL_MCP_AUDIT_DIR: path.join(tmpDir, "audit"),
      LOCAL_MCP_ARTIFACT_DIR: path.join(tmpDir, "artifacts"),
      LOCAL_CONTROL_ROOTS: tmpDir,
      LOCALMCP_UI_DB_PATH: path.join(tmpDir, "ui-cache.sqlite"),
      LOCAL_MCP_PEER_DISABLE_UDP_PUNCH: "1",
      LOCAL_MCP_PEER_LAN_DISCOVERY_PORT: "0",
    },
    stdio: "ignore",
    windowsHide: true,
  });

  try {
    const baseHealth = await waitForHealth(port);
    assert.equal(baseHealth.ok, true);
    assert.ok(baseHealth.deviceId);

    const androidHealthRes = await fetch(`http://127.0.0.1:${port}/health`, {
      method: "GET",
      headers: {
        Origin: "https://appassets.androidplatform.net",
        "Sec-Fetch-Site": "cross-site",
      },
    });
    assert.equal(androidHealthRes.status, 200);
    assert.equal(androidHealthRes.headers.get("access-control-allow-origin"), "*");
    const androidHealth = await androidHealthRes.json();
    assert.equal(androidHealth.ok, true);
    assert.equal(androidHealth.deviceId, baseHealth.deviceId);

    const webHealthRes = await fetch(`http://127.0.0.1:${port}/health`, {
      method: "GET",
      headers: {
        Origin: "https://example.com",
      },
    });
    assert.equal(webHealthRes.status, 403);

    const crossSiteHealthRes = await fetch(`http://127.0.0.1:${port}/health`, {
      headers: { Origin: "https://example.com", "Sec-Fetch-Site": "cross-site" },
    });
    assert.equal(crossSiteHealthRes.status, 403);

    const configuredOriginRes = await fetch(`http://127.0.0.1:${port}/health`, {
      headers: { Origin: publicOrigin },
    });
    assert.equal(configuredOriginRes.status, 200);
    assert.equal((await configuredOriginRes.json()).deviceId, baseHealth.deviceId);

    const blockedMcpRes = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: "POST",
      headers: {
        Origin: "https://appassets.androidplatform.net",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
    });
    assert.equal(blockedMcpRes.status, 403);

    const unauthInfoRes = await fetch(`http://127.0.0.1:${port}/api/ui/connection-info`, {
      method: "GET",
      headers: {
        Origin: "https://appassets.androidplatform.net",
        "X-LocalMCP-Client": "mobile-app",
      },
    });
    assert.equal(unauthInfoRes.status, 401);
  } finally {
    child.kill("SIGTERM");
    await new Promise((resolve) => child.once("exit", resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
