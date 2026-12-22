import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, lstatSync, mkdtempSync, realpathSync, readdirSync, rmdirSync, unlinkSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { openPrivateBotAuthorityTestSandbox } from "../../src/bots/private-store.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");

function sandboxPath(sandboxRoot, namespace) {
  const dir = realpathSync(sandboxRoot);
  const name = process.platform === "win32" || process.platform === "darwin"
    ? `LocalMCP-BotAuthority-Test-${namespace}`
    : `.localmcp-bot-authority-test-${namespace}`;
  return path.join(dir, name);
}
function removeSandbox(directory) {
  if (!existsSync(directory)) return;
  assert.ok(lstatSync(directory).isDirectory() && !lstatSync(directory).isSymbolicLink());
  const allowed = new Set(["authority.sqlite", "authority.sqlite-wal", "authority.sqlite-shm", "authority.sqlite-journal", ".authority.key"]);
  for (const name of readdirSync(directory)) {
    assert.ok(allowed.has(name));
    const file = path.join(directory, name);
    assert.ok(lstatSync(file).isFile() && !lstatSync(file).isSymbolicLink());
    unlinkSync(file);
  }
  rmdirSync(directory);
}

test("isolated production server authenticates an external bot over MCP", { timeout: 300000 }, async () => {
  const temporary = mkdtempSync(path.join(os.tmpdir(), "localmcp-external-server-"));
  writeFileSync(path.join(temporary, "allowed.txt"), "server allowed", "utf8");
  const namespace = randomBytes(16).toString("hex");
  const privateDir = sandboxPath(temporary, namespace);
  let port = 0;
  for (let tries = 0; tries < 40 && !port; tries += 1) {
    const candidate = 40000 + (randomBytes(2).readUInt16BE() % 20000);
    const probe = http.createServer();
    const available = await new Promise((resolve) => {
      probe.once("error", () => resolve(false));
      probe.listen(candidate, "127.0.0.1", () => resolve(true));
    });
    if (available) { port = candidate; await new Promise((resolve) => probe.close(resolve)); }
  }
  assert.ok(port, "No isolated test port is available");
  const env = {};
  for (const key of [
    "SystemRoot",
    "SYSTEMROOT",
    "WINDIR",
    "ComSpec",
    "PATHEXT",
    "LANG",
    "LC_ALL",
    "SYSTEMDRIVE",
    "HOMEDRIVE",
    "HOMEPATH",
    "USERDOMAIN",
    "USERDOMAIN_ROAMINGPROFILE",
    "USERNAME",
    "LOGONSERVER",
  ]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  const systemRoot = env.SystemRoot || env.SYSTEMROOT || "C:\\Windows";
  Object.assign(env, { PATH: process.platform === "win32" ? path.join(systemRoot, "System32") : "/usr/bin:/bin",
    HOME: temporary, USERPROFILE: temporary, APPDATA: temporary, LOCALAPPDATA: temporary, CODEX_HOME: temporary,
    XDG_CONFIG_HOME: temporary, XDG_DATA_HOME: temporary, TEMP: temporary, TMP: temporary, TMPDIR: temporary,
    LOCALMCP_TEST_TEMP_PARENT: os.tmpdir(), LOCALMCP_UI_DB_PATH: path.join(temporary, "ui-cache.sqlite"),
    LOCALMCP_TEST_BOT_NAMESPACE: namespace, LOCALMCP_RUNTIME_DIR: temporary, LOCAL_MCP_DATA_DIR: temporary,
    LOCALMCP_INSTANCE_ID: `bot-e2e-${namespace}`, CONNECTION_MODE: "local", HOST: "127.0.0.1", PORT: String(port), MCP_PATH: "/mcp",
    SECRET_KEY: "isolated-server-secret", PUBLIC_MCP_URL: "https://localmcp.example/mcp", LOCAL_CONTROL_ROOTS: temporary, ALLOW_AGENTS: "1", LOCAL_MCP_PEER_DISABLE_UDP_PUNCH: "1", LOCAL_MCP_PEER_DISABLE_DIRECT: "1", LOCAL_MCP_PEER_DISABLE_DISCOVERY: "1" });
  let output = "";
  const launch = () => {
    const processHandle = spawn(process.execPath, ["--import", pathToFileURL(path.join(here, "fixtures", "external-bot-test-loader.mjs")).href, path.join(root, "src", "server.js")], { cwd: temporary, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    processHandle.stdout.on("data", (chunk) => { output += chunk.toString(); });
    processHandle.stderr.on("data", (chunk) => { output += chunk.toString(); });
    return processHandle;
  };
  let child = launch();
  let sdkClient;
  const base = `http://127.0.0.1:${port}`;
  const owner = { "x-secret-key": "isolated-server-secret", "content-type": "application/json" };
  const request = async (url, options = {}) => {
    const response = await fetch(`${base}${url}`, options);
    const body = await response.json();
    const safeDiag = output.split(/\r?\n/).filter((l) => l.startsWith("[win-ps-bridge]")).slice(-3).join(" | ");
    assert.equal(response.ok, true, `HTTP ${response.status} from isolated server (${url}): ${body?.code || body?.error || "error"}${safeDiag ? " [" + safeDiag + "]" : ""}`);
    return body;
  };
  let primaryError = null;
  try {
    let ready = false;
    for (let i = 0; i < 100; i += 1) {
      if (child.exitCode !== null || child.signalCode !== null) break;
      try { const response = await fetch(`${base}/health`); if (response.ok) { ready = true; break; } } catch {}
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(ready, true, `isolated server did not start: ${output.replaceAll("isolated-server-secret", "[redacted]")}`);
    const capabilities = await request("/api/ui/bots/external/capabilities", { headers: owner });
    assert.equal(capabilities.transports.find((item) => item.type === "email").available, false);
    const pairingStarted = performance.now();
    const created = await request("/api/ui/bots/external/enrollments", { method: "POST", headers: owner, body: JSON.stringify({ requestId: "server-e2e", name: "Server Bot", permissions: { tools: ["bot_inbox_claim", "bot_reply", "bot_heartbeat", "read_file"] }, transports: [{ type: "signal_poll" }] }) });
    const registration = JSON.parse(created.guide.split("\n").find((line) => line.startsWith("{")));
    const signal = created.guide.match(/\/signal\/([A-Za-z0-9_-]{43})/)[1];
    const paired = await request("/api/external-bots/enroll", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(registration) });
    console.log(`external-bot create-and-pair ms: ${Math.round(performance.now() - pairingStarted)}`);
    const botUi = await fetch(`${base}/api/ui/bots`, { headers: { authorization: `Bearer ${paired.callbackToken}` } });
    assert.equal(botUi.status, 403);
    const roomDisabled = await fetch(`${base}/api/ui/rooms`, { method: "POST", headers: owner, body: JSON.stringify({ title: "Server integration" }) });
    assert.equal(roomDisabled.status, 404, "room HTTP routes must stay disabled in preview");
    const rpc = async (name, args) => (await request("/mcp", { method: "POST", headers: { authorization: `Bearer ${paired.callbackToken}`, "content-type": "application/json", accept: "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) })).result;
    const wrongToken = await fetch(`${base}/mcp`, { method: "POST", headers: { authorization: `Bearer lmb_${"x".repeat(43)}`, "content-type": "application/json", accept: "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }) });
    assert.equal(wrongToken.status, 401);
    const listed = await request("/mcp", { method: "POST", headers: { authorization: `Bearer ${paired.callbackToken}`, "content-type": "application/json", accept: "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }) });
    assert.deepEqual(listed.result.tools.map((tool) => tool.name).sort(), ["bot_heartbeat", "bot_inbox_claim", "bot_reply", "read_file"]);
    sdkClient = new Client({ name: "external-bot-e2e", version: "1" });
    await sdkClient.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${paired.callbackToken}` } } }));
    assert.deepEqual((await sdkClient.listTools()).tools.map((tool) => tool.name).sort(), ["bot_heartbeat", "bot_inbox_claim", "bot_reply", "read_file"]);
    assert.match(JSON.stringify(await rpc("read_file", { path: path.join(temporary, "allowed.txt") })), /server allowed/);
    assert.equal((await rpc("read_file", { path: path.join(temporary, "bots", created.bot.botId, "MEMORY.md") })).isError, true);
    assert.equal((await rpc("run_shell", { command: "whoami" })).isError, true);
    assert.equal((await sdkClient.callTool({ name: "bot_heartbeat", arguments: {} })).structuredContent.ok, true);
    assert.deepEqual(await request(`/api/external-bots/signal/${signal}`), { count: 0 });
    assert.equal(existsSync(path.join(temporary, "ui-cache.sqlite")), true);
    const realProfile = os.userInfo().homedir;
    const leakedAuthorityDir = process.platform === "win32"
      ? path.join(realProfile, "AppData", "Local", `LocalMCP-BotAuthority-Test-${namespace}`)
      : process.platform === "darwin"
        ? path.join(realProfile, "Library", "Application Support", `LocalMCP-BotAuthority-Test-${namespace}`)
        : path.join(realProfile, `.localmcp-bot-authority-test-${namespace}`);
    assert.equal(existsSync(leakedAuthorityDir), false, "real user profile must never receive test private authority");
    assert.equal(output.includes(paired.callbackToken), false);
    assert.equal(output.includes(registration.enrollToken), false);
    assert.equal(output.includes(signal), false);
    assert.equal(output.includes("isolated-server-secret"), false);
  } catch (error) {
    primaryError = error;
    throw error;
  } finally {
    await sdkClient?.close().catch(() => {});
    if (child.exitCode === null && child.signalCode === null) {
      const exited = new Promise((resolve) => child.once("exit", resolve));
      child.kill();
      await exited;
    }
    removeSandbox(privateDir);
    assert.equal(path.dirname(realpathSync(temporary)), realpathSync(os.tmpdir()));
    assert.match(path.basename(temporary), /^localmcp-external-server-/);
    assert.equal(lstatSync(temporary).isSymbolicLink(), false);
    try {
      rmSync(temporary, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    } catch (cleanupError) {
      if (!primaryError) throw cleanupError;
      console.error(`external-bot-server cleanup warning: ${cleanupError?.message || cleanupError}`);
    }
  }
});
