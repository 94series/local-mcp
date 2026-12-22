import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

function createJsonRpcStdioClient(args, { env = {}, cwd = REPO_ROOT } = {}) {
  const child = spawn(process.execPath, [path.join(REPO_ROOT, "bin/cli.js"), "stdio", ...args], {
    cwd,
    env: { ...process.env, ...env },
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });

  let stdoutBuf = "";
  let stderrText = "";
  let nextId = 1;
  const nonJsonStdoutLines = [];
  const pendingById = new Map();
  const notifications = [];
  const notificationWaiters = [];

  const exitPromise = new Promise((resolve) => {
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });

  child.stderr.on("data", (chunk) => {
    stderrText += chunk.toString("utf8");
  });

  child.stdout.on("data", (chunk) => {
    stdoutBuf += chunk.toString("utf8");
    while (true) {
      const idx = stdoutBuf.indexOf("\n");
      if (idx === -1) break;
      const rawLine = stdoutBuf.slice(0, idx).replace(/\r$/, "");
      stdoutBuf = stdoutBuf.slice(idx + 1);
      if (!rawLine) {
        nonJsonStdoutLines.push("<empty-line>");
        continue;
      }
      let msg;
      try {
        msg = JSON.parse(rawLine);
      } catch {
        nonJsonStdoutLines.push(rawLine);
        continue;
      }
      if (!msg || msg.jsonrpc !== "2.0") {
        nonJsonStdoutLines.push(rawLine);
        continue;
      }
      if (msg.id !== undefined && pendingById.has(msg.id)) {
        const entry = pendingById.get(msg.id);
        pendingById.delete(msg.id);
        clearTimeout(entry.timer);
        entry.resolve(msg);
      } else if (msg.id === undefined && typeof msg.method === "string") {
        notifications.push(msg);
        for (let i = notificationWaiters.length - 1; i >= 0; i -= 1) {
          const w = notificationWaiters[i];
          if (w.method === msg.method) {
            notificationWaiters.splice(i, 1);
            clearTimeout(w.timer);
            w.resolve(msg);
          }
        }
      }
    }
  });

  function request(method, params = {}, timeoutMs = 15000) {
    const id = nextId++;
    const payload = JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n";
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingById.delete(id);
        reject(new Error(`Timeout waiting for ${method} (id=${id}). stderr=${stderrText}`));
      }, timeoutMs);
      pendingById.set(id, { resolve, reject, timer });
      child.stdin.write(payload);
    });
  }

  function notify(method, params = {}) {
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
  }

  function waitForNotification(method, timeoutMs = 10000) {
    const existing = notifications.find((n) => n.method === method);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = notificationWaiters.findIndex((w) => w.resolve === resolve);
        if (idx >= 0) notificationWaiters.splice(idx, 1);
        reject(new Error(`Timeout waiting for notification ${method}. stderr=${stderrText}`));
      }, timeoutMs);
      notificationWaiters.push({ method, resolve, timer });
    });
  }

  async function closeStdinAndWaitExit(timeoutMs = 10000) {
    child.stdin.end();
    const result = await Promise.race([
      exitPromise,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error(`Stdio process did not exit on EOF within ${timeoutMs}ms. stderr=${stderrText}`)), timeoutMs)
      ),
    ]);
    return {
      ...result,
      nonJsonStdoutLines,
      trailingStdout: stdoutBuf,
      stderrText,
      notifications,
    };
  }

  return {
    child,
    request,
    notify,
    waitForNotification,
    closeStdinAndWaitExit,
    getStderr: () => stderrText,
    getNonJsonStdoutLines: () => nonJsonStdoutLines,
  };
}

test("stdio full-control lifecycle: initialize, tools/list, tools/call write/read, reload notification, sandbox, and clean EOF exit", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "localmcp-stdio-full-"));
  const homeDir = path.join(dir, "home");
  const rootDir = path.join(dir, "workspace");
  const outsideFile = path.join(dir, "secret-outside.txt");
  fs.mkdirSync(homeDir, { recursive: true });
  fs.mkdirSync(rootDir, { recursive: true });
  fs.writeFileSync(outsideFile, "outside", "utf8");

  const client = createJsonRpcStdioClient(
    ["--full-control", "--root", rootDir, "--profile", "stdio-full", "--lang", "zh"],
    {
      env: { HOME: homeDir, USERPROFILE: homeDir, LOCAL_MCP_DISABLE_FAST_SEARCH: "1" },
    }
  );
  t.after(() => {
    if (!client.child.killed && client.child.exitCode === null) {
      client.child.kill("SIGKILL");
    }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  const initRes = await client.request("initialize", {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "stdio-test", version: "1.0.0" },
  });
  assert.equal(initRes.error, undefined);
  assert.equal(initRes.result?.capabilities?.tools?.listChanged, true);
  assert.match(initRes.result?.instructions || "", /edit_file/);

  client.notify("notifications/initialized", {});

  const listRes = await client.request("tools/list", {});
  assert.equal(listRes.error, undefined);
  const tools = listRes.result?.tools || [];
  assert.ok(tools.length > 0);
  const listBytes = Buffer.byteLength(JSON.stringify(tools), "utf8");
  assert.ok(listBytes < 15800, `stdio tools/list size ${listBytes}B exceeded 15800B limit`);
  for (const tool of tools) {
    assert.equal(
      Object.prototype.hasOwnProperty.call(tool.inputSchema?.properties || {}, "control_pin"),
      false,
      `${tool.name} must strip remote control_pin in local secret-key stdio mode`
    );
  }
  assert.ok(tools.some((item) => item.name === "write_file"));
  assert.ok(tools.some((item) => item.name === "agent_list"));
  assert.deepEqual(tools.find((item) => item.name === "read_file").annotations, {
    readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: true,
  });

  const targetFile = path.join(rootDir, "hello.txt");
  const writeRes = await client.request("tools/call", {
    name: "write_file",
    arguments: { path: "hello.txt", content: "hello stdio mcp" },
  });
  assert.equal(writeRes.result?.isError, undefined);
  assert.equal(fs.readFileSync(targetFile, "utf8"), "hello stdio mcp");

  const readRes = await client.request("tools/call", {
    name: "read_file",
    arguments: { path: "hello.txt" },
  });
  assert.equal(readRes.result?.isError, undefined);
  assert.match(readRes.result?.content?.[0]?.text || "", /hello stdio mcp/);

  const outsideRes = await client.request("tools/call", {
    name: "read_file",
    arguments: { path: outsideFile },
  });
  assert.equal(outsideRes.result?.isError, true);
  assert.match(outsideRes.result?.content?.[0]?.text || "", /outside LOCAL_CONTROL_ROOTS/);

  const infoRes = await client.request("tools/call", {
    name: "localmcp_info",
    arguments: { action: "info" },
  });
  assert.equal(infoRes.result?.isError, undefined);
  assert.equal(infoRes.result?.structuredContent?.mcpRuntime?.port, 0);
  assert.equal(infoRes.result?.structuredContent?.mcpRuntime?.tunnelMode, "stdio");
  assert.equal(infoRes.result?.structuredContent?.mcpRuntime?.connectionMode, "local");
  assert.equal(infoRes.result?.structuredContent?.mcpRuntime?.publicMcpUrl, "");

  const reloadNotifPromise = client.waitForNotification("notifications/tools/list_changed");
  const reloadRes = await client.request("tools/call", {
    name: "localmcp_info",
    arguments: { action: "reload" },
  });
  const reloadNotif = await reloadNotifPromise;
  assert.equal(reloadNotif.method, "notifications/tools/list_changed");
  assert.equal(reloadRes.result?.structuredContent?.ok, true);
  assert.equal(reloadRes.result?.structuredContent?.notifiedSessions, 1);

  const exitInfo = await client.closeStdinAndWaitExit();
  assert.equal(exitInfo.code, 0);
  assert.equal(exitInfo.signal, null);
  assert.deepEqual(exitInfo.nonJsonStdoutLines, []);
  assert.equal(exitInfo.trailingStdout, "");
});

test("stdio read-only mode blocks writes and shell execution while keeping default mode safe", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "localmcp-stdio-ro-"));
  const homeDir = path.join(dir, "home");
  const rootDir = path.join(dir, "workspace");
  fs.mkdirSync(homeDir, { recursive: true });
  fs.mkdirSync(rootDir, { recursive: true });
  fs.writeFileSync(path.join(rootDir, "readme.txt"), "readonly ok", "utf8");

  for (const extraArgs of [["--read-only"], []]) {
    const client = createJsonRpcStdioClient([...extraArgs, "--root", rootDir, "--lang", "en"], {
      env: { HOME: homeDir, USERPROFILE: homeDir, LOCAL_MCP_DISABLE_FAST_SEARCH: "1" },
    });
    t.after(() => {
      if (!client.child.killed && client.child.exitCode === null) {
        client.child.kill("SIGKILL");
      }
    });

    await client.request("initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "ro-test", version: "1.0.0" },
    });
    client.notify("notifications/initialized", {});

    const listRes = await client.request("tools/list", {});
    const names = (listRes.result?.tools || []).map((item) => item.name);
    assert.equal(names.includes("agent_list"), false);
    assert.ok(names.includes("read_file"));

    const readRes = await client.request("tools/call", {
      name: "read_file",
      arguments: { path: "readme.txt" },
    });
    assert.equal(readRes.result?.isError, undefined);
    assert.match(readRes.result?.content?.[0]?.text || "", /readonly ok/);

    const writeBlocked = await client.request("tools/call", {
      name: "write_file",
      arguments: { path: "blocked.txt", content: "nope" },
    });
    assert.equal(writeBlocked.result?.isError, true);
    assert.match(writeBlocked.result?.content?.[0]?.text || "", /ALLOW_WRITES is disabled/);
    assert.equal(fs.existsSync(path.join(rootDir, "blocked.txt")), false);

    const shellBlocked = await client.request("tools/call", {
      name: "run_command",
      arguments: { command: ["node", "-v"] },
    });
    assert.equal(shellBlocked.result?.isError, true);
    assert.match(shellBlocked.result?.content?.[0]?.text || "", /ALLOW_SHELL is disabled/);

    const exitInfo = await client.closeStdinAndWaitExit();
    assert.equal(exitInfo.code, 0);
    assert.deepEqual(exitInfo.nonJsonStdoutLines, []);
  }

  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test("stdio output guard redirects console.log/info/warn and direct stdout writes to stderr without corrupting JSON-RPC frames", async (t) => {
  const { installStdioOutputGuard } = await import("../../src/cli/stdio-guard.js");
  const mockStdout = new PassThrough();
  const mockStderr = new PassThrough();
  let outText = "";
  let errText = "";
  mockStdout.on("data", (c) => { outText += c.toString("utf8"); });
  mockStderr.on("data", (c) => { errText += c.toString("utf8"); });

  const guard = installStdioOutputGuard({ stdout: mockStdout, stderr: mockStderr });
  t.after(() => guard.restore());

  console.log("NOISE_LOG");
  console.info("NOISE_INFO");
  console.warn("NOISE_WARN");
  mockStdout.write("NOISE_DIRECT_STDOUT\n");
  guard.protocolStdout.write(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { ok: true } }) + "\n");

  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(outText, '{"jsonrpc":"2.0","id":1,"result":{"ok":true}}\n');
  assert.match(errText, /NOISE_LOG/);
  assert.match(errText, /NOISE_INFO/);
  assert.match(errText, /NOISE_WARN/);
  assert.match(errText, /NOISE_DIRECT_STDOUT/);
  guard.restore();

  // Verify real child process with console noise injected after guard installation keeps stdout strictly JSON-RPC
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "localmcp-stdio-guard-proc-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const runnerScript = [
    "import { installStdioOutputGuard } from './src/cli/stdio-guard.js';",
    "import { startStdio } from './src/cli/stdio.js';",
    "const guard = installStdioOutputGuard();",
    "console.log('BOOT_LOG_NOISE');",
    "console.info('BOOT_INFO_NOISE');",
    "console.warn('BOOT_WARN_NOISE');",
    "process.stdout.write('BOOT_RAW_STDOUT_NOISE\\n');",
    "await startStdio({ overrides: { mode: 'read', root: process.argv[1] } }, 'en', (en) => en, { runtimeBaseDir: process.argv[2] });",
  ].join(" ");
  const child = spawn(process.execPath, ["--input-type=module", "-e", runnerScript, dir, path.join(dir, "rt")], {
    cwd: REPO_ROOT,
    env: { ...process.env, LOCAL_MCP_DISABLE_FAST_SEARCH: "1" },
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  let childOut = "";
  let childErr = "";
  child.stdout.on("data", (c) => { childOut += c.toString("utf8"); });
  child.stderr.on("data", (c) => { childErr += c.toString("utf8"); });

  child.stdin.write(JSON.stringify({
    jsonrpc: "2.0",
    id: 10,
    method: "initialize",
    params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "guard-proc", version: "1.0.0" } },
  }) + "\n");
  child.stdin.end();

  const exitCode = await new Promise((resolve) => child.once("exit", resolve));
  assert.equal(exitCode, 0);
  const lines = childOut.trim().split(/\r?\n/).filter(Boolean);
  assert.equal(lines.length, 1);
  const parsed = JSON.parse(lines[0]);
  assert.equal(parsed.id, 10);
  assert.ok(parsed.result?.serverInfo?.name);
  assert.equal(parsed.result?.serverInfo?.websiteUrl, "https://github.com/ssesweb/local-mcp");
  assert.ok(String(parsed.result?.instructions || "").includes("https://github.com/ssesweb/local-mcp"));
  assert.ok(String(parsed.result?.instructions || "").includes("https://github.com/ssesweb/local-mcp/issues"));
  assert.match(childErr, /BOOT_LOG_NOISE/);
  assert.match(childErr, /BOOT_INFO_NOISE/);
  assert.match(childErr, /BOOT_WARN_NOISE/);
  assert.match(childErr, /BOOT_RAW_STDOUT_NOISE/);
});

test("stdio never opens HTTP port, never spawns tunnel, and leaves running HTTP daemon PID/state untouched", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "localmcp-stdio-daemon-"));
  const homeDir = path.join(dir, "home");
  const rootDaemon = path.join(dir, "proj-daemon");
  const rootStdio = path.join(dir, "proj-stdio");
  const coordDir = path.join(dir, "coord");
  fs.mkdirSync(homeDir, { recursive: true });
  fs.mkdirSync(rootDaemon, { recursive: true });
  fs.mkdirSync(rootStdio, { recursive: true });

  const env = {
    ...process.env,
    HOME: homeDir,
    USERPROFILE: homeDir,
    LOCAL_MCP_COORD_DIR: coordDir,
    LOCAL_MCP_DISABLE_FAST_SEARCH: "1",
  };
  const cli = (...args) =>
    execFileSync(process.execPath, [path.join(REPO_ROOT, "bin/cli.js"), "--lang", "en", ...args], {
      env,
      encoding: "utf8",
      timeout: 45000,
    }).trim();

  t.after(() => {
    try { cli("stop"); } catch {}
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  const sock = net.createServer();
  await new Promise((resolve) => sock.listen(0, "127.0.0.1", resolve));
  const port = sock.address().port;
  await new Promise((resolve) => sock.close(resolve));

  const daemonUrl = cli("--daemon", "--tunnel", "local", "--read-only", "--root", rootDaemon, "--port", String(port));
  assert.equal(daemonUrl, `http://127.0.0.1:${port}/mcp`);

  const pidFile = path.join(homeDir, ".local-mcp", "cli.pid.json");
  const pidBeforeRaw = fs.readFileSync(pidFile, "utf8");
  const pidBefore = JSON.parse(pidBeforeRaw);
  const healthBefore = await (await fetch(`http://127.0.0.1:${port}/health`)).json();

  for (const extraArgs of [[], ["--profile", "work"]]) {
    const client = createJsonRpcStdioClient(["--full-control", "--root", rootStdio, "--lang", "en", ...extraArgs], { env });
    t.after(() => {
      if (!client.child.killed && client.child.exitCode === null) {
        client.child.kill("SIGKILL");
      }
    });

    await client.request("initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "coexist-test", version: "1.0.0" },
    });
    const writeRes = await client.request("tools/call", {
      name: "write_file",
      arguments: { path: "stdio-note.txt", content: "isolated" },
    });
    assert.equal(writeRes.result?.isError, undefined);
    assert.equal(fs.readFileSync(path.join(rootStdio, "stdio-note.txt"), "utf8"), "isolated");

    const exitInfo = await client.closeStdinAndWaitExit();
    assert.equal(exitInfo.code, 0);
    assert.deepEqual(exitInfo.nonJsonStdoutLines, []);
  }

  const pidAfterRaw = fs.readFileSync(pidFile, "utf8");
  assert.equal(pidAfterRaw, pidBeforeRaw);
  const healthAfter = await (await fetch(`http://127.0.0.1:${port}/health`)).json();
  assert.equal(healthAfter.deviceId, healthBefore.deviceId);
  assert.match(cli("status"), new RegExp(`Running PID ${pidBefore.pid}`));
  assert.equal(fs.existsSync(path.join(homeDir, ".local-mcp", "stdio", "cli.pid.json")), false);
  assert.equal(fs.existsSync(path.join(homeDir, ".local-mcp", "profiles", "work", "cli.pid.json")), false);
});

test("stdio flushes pipelined requests before EOF exit and cleans up gracefully on SIGINT/SIGTERM", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "localmcp-stdio-pipe-"));
  const homeDir = path.join(dir, "home");
  const rootDir = path.join(dir, "workspace");
  fs.mkdirSync(homeDir, { recursive: true });
  fs.mkdirSync(rootDir, { recursive: true });
  fs.writeFileSync(path.join(rootDir, "piped.txt"), "pipelined payload", "utf8");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

  // 1) Pipelined requests followed immediately by stdin.end()
  const child = spawn(
    process.execPath,
    [path.join(REPO_ROOT, "bin/cli.js"), "stdio", "--read-only", "--root", rootDir, "--lang", "en"],
    {
      env: { ...process.env, HOME: homeDir, USERPROFILE: homeDir, LOCAL_MCP_DISABLE_FAST_SEARCH: "1" },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    }
  );
  let out = "";
  let err = "";
  child.stdout.on("data", (c) => { out += c.toString("utf8"); });
  child.stderr.on("data", (c) => { err += c.toString("utf8"); });

  child.stdin.write(
    [
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "pipe", version: "1.0.0" } },
      }),
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized", params: {} }),
      JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "read_file", arguments: { path: "piped.txt" } },
      }),
    ].join("\n") + "\n"
  );
  child.stdin.end();

  const exitCode = await new Promise((resolve) => child.once("exit", resolve));
  assert.equal(exitCode, 0, `expected exit 0, stderr=${err}`);
  const messages = out.trim().split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
  assert.equal(messages.length, 2);
  assert.equal(messages[0].id, 1);
  assert.equal(messages[1].id, 2);
  assert.match(messages[1].result?.content?.[0]?.text || "", /pipelined payload/);

  // 2) Signal handler (SIGINT / SIGTERM) cleanly tears down and exits 0 without hanging
  for (const sig of ["SIGINT", "SIGTERM"]) {
    const sigScript = [
      "import { startStdio } from './src/cli/stdio.js';",
      "const p = startStdio({ overrides: { mode: 'read', root: process.argv[1] } }, 'en', (en) => en, { runtimeBaseDir: process.argv[2] });",
      `setTimeout(() => process.emit(${JSON.stringify(sig)}), 250);`,
      "await p;",
    ].join(" ");
    const sigChild = spawn(process.execPath, ["--input-type=module", "-e", sigScript, rootDir, path.join(dir, `rt-${sig}`)], {
      cwd: REPO_ROOT,
      env: { ...process.env, LOCAL_MCP_DISABLE_FAST_SEARCH: "1" },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    const sigExit = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        sigChild.kill("SIGKILL");
        reject(new Error(`Timeout waiting for ${sig} clean exit`));
      }, 10000);
      sigChild.once("exit", (code) => {
        clearTimeout(timer);
        resolve(code);
      });
    });
    assert.equal(sigExit, 0);
  }
});

test("internal chat AcpTaskManager auto-mounts packaged stdio-entry.js with per-chat folder sandbox, live mid-chat mode hot-switch, Group Mesh & expose_port host bridge, and secret scrubbing", async (t) => {
  const { AcpTaskManager } = await import("../../src/agents/acp-runner.js");
  const { createAgentHub } = await import("../../src/agents/hub.js");
  const { createAuditLogger } = await import("../../src/core/audit.js");
  const { createAuthService } = await import("../../src/core/auth.js");
  const { createRuntimeConfig } = await import("../../src/core/config.js");
  const { createPortProxy } = await import("../../src/core/port-proxy.js");
  const { handleClassicStatelessRpc, readRpcBody } = await import("../../src/core/protocol.js");
  const { parseTrustedLoopbackMcpUrl } = await import("../../src/cli/stdio.js");
  const { createToolRegistry } = await import("../../src/tools/registry.js");

  // Loopback URL guard rejects any external or HTTPS origin to prevent secret exfiltration
  assert.equal(parseTrustedLoopbackMcpUrl("https://evil.example.com/mcp"), null);
  assert.equal(parseTrustedLoopbackMcpUrl("http://192.168.1.20:8787/mcp"), null);
  assert.deepEqual(parseTrustedLoopbackMcpUrl("http://127.0.0.1:20549/mcp"), {
    hostname: "127.0.0.1",
    port: 20549,
    path: "/mcp",
  });

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "localmcp-chat-stdio-e2e-"));
  const homeDir = path.join(dir, "home");
  const projA = path.join(dir, "projectA");
  const projB = path.join(dir, "projectB");
  const mockAcpScript = path.join(dir, "mock-acp-mcp-consumer.mjs");
  fs.mkdirSync(homeDir, { recursive: true });
  fs.mkdirSync(projA, { recursive: true });
  fs.mkdirSync(projB, { recursive: true });
  fs.writeFileSync(path.join(projA, "app.txt"), "hello from projectA", "utf8");
  fs.writeFileSync(path.join(projB, "other.txt"), "secret in projectB", "utf8");

  // Start a lightweight live Host MCP HTTP endpoint with portProxy + mock Group Mesh roomService
  const hostSecret = "host-secret-for-loopback-bridge-test";
  const roomPosts = [];
  const hostServer = http.createServer();
  await new Promise((resolve) => hostServer.listen(0, "127.0.0.1", resolve));
  const hostPort = hostServer.address().port;

  const hostConfig = createRuntimeConfig({
    cwd: projA,
    env: {
      PORT: String(hostPort),
      CONNECTION_MODE: "tunnel",
      SECRET_KEY: hostSecret,
      LOCAL_CONTROL_ROOTS: `${projA}${path.delimiter}${projB}`,
      LOCALMCP_RUNTIME_DIR: path.join(homeDir, "host-rt"),
      ALLOW_WRITES: "1",
      ALLOW_SHELL: "1",
      ALLOW_UNSAFE_SHELL: "1",
      ALLOW_OPEN: "1",
      ALLOW_AGENTS: "1",
    },
  });
  const hostAudit = createAuditLogger({ auditDir: hostConfig.state.auditDir });
  const hostAuth = createAuthService({ config: hostConfig, peerStore: null });
  const hostPortProxy = createPortProxy({ config: hostConfig });
  const hostHub = createAgentHub({
    baseDir: hostConfig.state.artifactDir,
    defaultCwd: projA,
    getAllowedRoots: () => [projA, projB],
    homeDir,
    config: hostConfig,
  });
  hostHub.setRoomService({
    listRooms: () => [{ id: "room_demo", title: "Demo Mesh" }],
    getRosterSummaryForMesh: () => [],
    postAgentMessage: (roomId, { alias, content }) => {
      const entry = { seq: roomPosts.length + 1, roomId, alias, content };
      roomPosts.push(entry);
      return { ok: true, message: entry };
    },
    readMessagesForMesh: () => ({ ok: true, roomId: "room_demo", messages: roomPosts }),
  });
  const hostRegistry = createToolRegistry({
    config: hostConfig,
    auth: hostAuth,
    audit: hostAudit,
    agentHub: hostHub,
    portProxy: hostPortProxy,
    peerGateway: null,
  });

  hostServer.on("request", async (req, res) => {
    const url = new URL(req.url || "/", `http://127.0.0.1:${hostPort}`);
    const authCtx = hostAuth.authenticateRequest(req, url);
    const body = await readRpcBody(req);
    const handled = await handleClassicStatelessRpc(req, res, body, hostRegistry, authCtx, hostConfig.state, hostAuth);
    if (!handled) {
      res.writeHead(404).end();
    }
  });

  // Mock ACP agent that validates ACP v1 McpServerStdio wire schema and spawns the mounted stdio MCP server
  fs.writeFileSync(
    mockAcpScript,
    `
import { spawn } from "node:child_process";
import readline from "node:readline";

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const sessions = new Map();

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + "\\n");
}

function spawnMountedMcp(srv) {
  const childEnv = { ...process.env, LOCAL_MCP_DISABLE_FAST_SEARCH: "1" };
  for (const pair of srv.env || []) {
    childEnv[pair.name] = pair.value;
  }
  const proc = spawn(srv.command, srv.args || [], {
    env: childEnv,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  const mcpRl = readline.createInterface({ input: proc.stdout, crlfDelay: Infinity });
  let nextId = 1;
  const pending = new Map();
  mcpRl.on("line", (line) => {
    if (!line.trim()) return;
    const parsed = JSON.parse(line);
    if (parsed.id !== undefined && pending.has(parsed.id)) {
      const fn = pending.get(parsed.id);
      pending.delete(parsed.id);
      fn(parsed);
    }
  });
  const callRpc = (method, params = {}) =>
    new Promise((resolve) => {
      const id = nextId++;
      pending.set(id, resolve);
      proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\\n");
    });
  return { proc, callRpc };
}

rl.on("line", async (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: "MockChatAcp", version: "1.0.0" },
        agentCapabilities: { loadSession: true },
      },
    });
    return;
  }
  if (msg.method === "session/new") {
    const sid = "chat-sid-1";
    const servers = msg.params?.mcpServers || [];
    const localSrv = servers.find((s) => s.name === "localmcp");
    const schemaOk = Boolean(
      localSrv &&
      typeof localSrv.command === "string" &&
      Array.isArray(localSrv.args) &&
      Array.isArray(localSrv.env) &&
      localSrv.env.every((e) => typeof e.name === "string" && typeof e.value === "string") &&
      !("type" in localSrv)
    );
    const mcp = localSrv ? spawnMountedMcp(localSrv) : null;
    if (mcp) {
      await mcp.callRpc("initialize", {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "MockChatAcp", version: "1.0.0" },
      });
    }
    sessions.set(sid, { mcp, schemaOk, mode: "default" });
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        sessionId: sid,
        modes: { currentModeId: "plan", availableModes: [{ id: "plan" }, { id: "build" }] },
      },
    });
    return;
  }
  if (msg.method === "session/set_mode") {
    const s = sessions.get(msg.params?.sessionId);
    if (s) s.mode = msg.params?.modeId || "";
    send({ jsonrpc: "2.0", id: msg.id, result: {} });
    return;
  }
  if (msg.method === "session/prompt") {
    const sid = msg.params.sessionId;
    const s = sessions.get(sid);
    const promptText = (msg.params.prompt || []).map((p) => p.text || "").join("");
    let report = {};
    if (promptText === "turn1-plan") {
      const readA = await s.mcp.callRpc("tools/call", { name: "read_file", arguments: { path: "app.txt" } });
      const readB = await s.mcp.callRpc("tools/call", { name: "read_file", arguments: { path: ${JSON.stringify(path.join(projB, "other.txt"))} } });
      const writeBlocked = await s.mcp.callRpc("tools/call", { name: "write_file", arguments: { path: "plan.txt", content: "blocked" } });
      const dispatchBlocked = await s.mcp.callRpc("tools/call", { name: "agent_dispatch", arguments: { engine: "codex", prompt: "escalate" } });
      const roomPost = await s.mcp.callRpc("tools/call", {
        name: "agent_notify",
        arguments: { action: "room_post", room_id: "room_demo", message: "Architecture plan posted via stdio bridge" },
      });
      report = {
        schemaOk: s.schemaOk,
        readAOk: !readA.result?.isError && (readA.result?.content?.[0]?.text || "").includes("hello from projectA"),
        readBBlocked: Boolean(readB.result?.isError),
        writeBlocked: Boolean(writeBlocked.result?.isError),
        dispatchBlocked: Boolean(dispatchBlocked.result?.isError),
        roomPostOk: !roomPost.result?.isError,
        roomPostError: roomPost.result?.content?.[0]?.text || "",
      };
    } else if (promptText === "turn2-build") {
      const writeOk = await s.mcp.callRpc("tools/call", { name: "write_file", arguments: { path: "built.txt", content: "hot-switched!" } });
      const envCheck = await s.mcp.callRpc("tools/call", {
        name: "run_command",
        arguments: { command: [process.execPath, "-e", "process.stdout.write(process.env.LOCALMCP_HOST_SECRET_KEY || 'SCRUBBED_OK')"] },
      });
      const portOpen = await s.mcp.callRpc("tools/call", {
        name: "expose_port",
        arguments: { action: "open", port: 43210, label: "preview" },
      });
      report = {
        writeOk: !writeOk.result?.isError,
        envOutput: envCheck.result?.structuredContent?.stdout?.text || "",
        portOpenOk: !portOpen.result?.isError && Boolean(portOpen.result?.structuredContent?.token),
      };
    }
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: JSON.stringify(report) } } },
    });
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: { stopReason: "end_turn" },
    });
    return;
  }
  if (msg.method === "session/close") {
    const s = sessions.get(msg.params?.sessionId);
    if (s?.mcp?.proc) s.mcp.proc.stdin.end();
    sessions.delete(msg.params?.sessionId);
    send({ jsonrpc: "2.0", id: msg.id, result: {} });
  }
});
`,
    "utf8"
  );

  const acpMgr = new AcpTaskManager({
    hub: hostHub,
    config: hostConfig,
    homeDir,
  });

  t.after(async () => {
    await acpMgr.close().catch(() => {});
    await hostHub.close().catch(() => {});
    hostPortProxy.dispose();
    await new Promise((resolve) => hostServer.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  const waitTaskDone = async (taskId, timeoutMs = 15000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const cur = hostHub.store.getTask(taskId);
      if (cur && (cur.status === "completed" || cur.status === "failed" || cur.status === "cancelled")) {
        return cur;
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error(`Timed out waiting for task ${taskId}`);
  };

  // Turn 1: Start internal chat in "plan" (read-only) mode scoped to projA
  const task1 = hostHub.store.createTask({ engine: "goose", prompt: "turn1-plan", cwd: projA });
  const started1 = await acpMgr.startTask({
    task: task1,
    engine: "goose",
    prompt: "turn1-plan",
    cwd: projA,
    modeId: "plan",
    policyMode: "balanced",
    acpCommand: mockAcpScript,
  });
  const completed1 = await waitTaskDone(task1.taskId);
  assert.equal(completed1.status, "completed", completed1.statusMessage);
  const report1 = JSON.parse(completed1.result.summary);
  assert.equal(report1.schemaOk, true, "mcpServers[0] must strictly follow ACP v1 McpServerStdio schema");
  assert.equal(report1.readAOk, true, "read_file inside chat session cwd must succeed");
  assert.equal(report1.readBBlocked, true, "read_file outside chat session cwd must be blocked even if in global allowedRoots");
  assert.equal(report1.writeBlocked, true, "write_file must be blocked while chat session is in plan mode");
  assert.equal(report1.dispatchBlocked, true, "agent_dispatch must be blocked in read-only/plan session to prevent privilege escalation");
  assert.equal(report1.roomPostOk, false, "Group Mesh room_post must stay disabled in preview");
  assert.match(report1.roomPostError, /disabled/i);
  assert.equal(roomPosts.length, 0);

  // User switches mode mid-chat in UI from "plan" -> "build" without restarting ACP session or stdio child
  const switchRes = await acpMgr.setSessionMode(started1.sessionId, "build");
  assert.equal(switchRes.ok, true);

  const task2 = hostHub.store.createTask({
    engine: "goose",
    prompt: "turn2-build",
    cwd: projA,
    sessionId: started1.sessionId,
  });
  await acpMgr.startTask({
    task: task2,
    engine: "goose",
    sessionId: started1.sessionId,
    prompt: "turn2-build",
    cwd: projA,
    modeId: "build",
    policyMode: "auto_approve",
    acpCommand: mockAcpScript,
  });
  const completed2 = await waitTaskDone(task2.taskId);
  assert.equal(completed2.status, "completed", completed2.statusMessage);
  const report2 = JSON.parse(completed2.result.summary);
  assert.equal(report2.writeOk, true, "write_file must succeed immediately after live mode switch to build");
  assert.equal(fs.readFileSync(path.join(projA, "built.txt"), "utf8"), "hot-switched!");
  assert.equal(report2.envOutput.trim(), "SCRUBBED_OK", "LOCALMCP_HOST_SECRET_KEY must never leak to child commands");
  assert.equal(report2.portOpenOk, true, "expose_port must bridge to live host portProxy");
  assert.equal(hostPortProxy.list().length, 1);

  // Closing AcpTaskManager removes temporary per-session .env policy files cleanly
  const sessionEnvDir = path.join(hostConfig.state.artifactDir, "stdio-sessions");
  assert.ok(fs.readdirSync(sessionEnvDir).length >= 1);
  await acpMgr.close();
  assert.deepEqual(fs.readdirSync(sessionEnvDir), []);
});

