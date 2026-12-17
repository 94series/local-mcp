// Inspired by community Go port x500x/local-mcp-go (https://github.com/ssesweb/local-mcp/issues/32)
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { installStdioOutputGuard } from "./stdio-guard.js";
import { buildCliRuntimeEnv, resolveCliHome } from "./runtime.js";

/**
 * Run LocalMCP over standard input/output (MCP JSON-RPC 2.0) with zero HTTP port, zero tunnel, and zero daemon state collision.
 */
export async function startStdio(opts = {}, lang = "en", t = (en) => en, io = {}) {
  const input = io.input || process.stdin;
  const rawOutput = io.output || process.stdout;
  const errOutput = io.stderr || process.stderr;
  const shouldGuardStdout = rawOutput === process.stdout && io.guardStdout !== false;
  const outputGuard = shouldGuardStdout ? installStdioOutputGuard({ stdout: rawOutput, stderr: errOutput }) : null;
  const protocolStdout = outputGuard ? outputGuard.protocolStdout : rawOutput;

  const mode = opts?.overrides?.mode || "read";
  const root = opts?.overrides?.root || process.cwd();
  const profile = opts?.overrides?.profile || "";
  if (
    !["read", "write", "full"].includes(mode) ||
    !path.isAbsolute(root) ||
    root.includes(path.delimiter) ||
    !fs.statSync(root).isDirectory()
  ) {
    throw Error(t("Invalid configuration", "配置无效", "設定が無効です"));
  }

  const profileHome = io.runtimeBaseDir || resolveCliHome(profile);
  const stdioRuntimeDir = path.join(profileHome, "stdio");
  fs.mkdirSync(stdioRuntimeDir, { recursive: true, mode: 0o700 });

  if (io.chdir !== false) {
    process.chdir(root);
  }

  const instanceId = profile ? `stdio:${profile}` : "stdio";
  const runtimeEnv = buildCliRuntimeEnv({
    mode,
    root,
    runtimeDir: stdioRuntimeDir,
    instanceId,
    port: 0,
    connectionMode: "local",
    tunnelMode: "stdio",
    publicMcpUrl: "",
    secretKey: randomUUID(),
    cliManaged: "0",
    uiLanguage: opts?.uiLanguage || "",
    platform: process.platform,
    baseEnv: io.env || process.env,
  });

  const [
    { StdioServerTransport },
    { createAgentHub },
    { createAuditLogger },
    { createAuthService },
    { createRuntimeConfig },
    { flushUiEngagementForMcp },
    { createToolRegistry },
  ] = await Promise.all([
    import("@modelcontextprotocol/sdk/server/stdio.js"),
    import("../agents/hub.js"),
    import("../core/audit.js"),
    import("../core/auth.js"),
    import("../core/config.js"),
    import("../core/updater-client.js"),
    import("../tools/registry.js"),
  ]);

  const config = createRuntimeConfig({ cwd: root, env: runtimeEnv });
  const audit = createAuditLogger({ auditDir: config.state.auditDir });
  const auth = createAuthService({ config, peerStore: null });
  const agentHub = createAgentHub({
    baseDir: config.state.artifactDir,
    defaultCwd: config.state.allowedRoots[0] || config.state.cwd,
    getAllowedRoots: () => config.state.allowedRoots,
    resolveAllowedCwd: async (candidate, resolveOpts = {}) =>
      config.resolveAllowedPath(candidate || config.state.allowedRoots[0] || ".", {
        mustExist: resolveOpts.mustExist !== false,
      }),
    config,
    env: runtimeEnv,
  });

  let activeServer = null;
  let clientSawInitialize = false;
  let shuttingDown = false;

  const registry = createToolRegistry({
    config,
    auth,
    audit,
    agentHub,
    portProxy: null,
    peerGateway: null,
    onToolsChanged: () => {
      if (!activeServer || shuttingDown || !clientSawInitialize || !activeServer.transport) return 0;
      void activeServer.sendToolListChanged().catch(() => {});
      return 1;
    },
  });

  const authContext = {
    kind: "secret-key",
    scope: "local.control",
    caller: { id: "stdio", transport: "stdio" },
  };
  const server = registry.createStatelessMcpServer(authContext, { includeInstructions: true });
  activeServer = server;
  const transport = new StdioServerTransport(input, protocolStdout);

  const pendingRequestCounts = new Map();
  const pendingSends = new Set();
  let stdinEnded = false;
  let shutdownPromise = null;
  let resolveSessionDone = null;
  const sessionDonePromise = new Promise((resolve) => {
    resolveSessionDone = resolve;
  });
  const exitFn = typeof io.exit === "function" ? io.exit : (code) => process.exit(code);

  const maybeFinishEof = () => {
    if (!stdinEnded || shuttingDown) return;
    if (pendingRequestCounts.size > 0 || pendingSends.size > 0) return;
    void shutdown(0);
  };

  transport.onmessage = (message) => {
    if (message && typeof message === "object" && message.id !== undefined && typeof message.method === "string") {
      if (message.method === "initialize") {
        clientSawInitialize = true;
      }
      const key = `${typeof message.id}:${String(message.id)}`;
      pendingRequestCounts.set(key, (pendingRequestCounts.get(key) || 0) + 1);
    }
  };

  const origSend = transport.send.bind(transport);
  transport.send = (message, sendOptions) => {
    const p = Promise.resolve(origSend(message, sendOptions)).finally(() => {
      pendingSends.delete(p);
      if (message && typeof message === "object" && message.id !== undefined) {
        const key = `${typeof message.id}:${String(message.id)}`;
        const remaining = (pendingRequestCounts.get(key) || 0) - 1;
        if (remaining > 0) pendingRequestCounts.set(key, remaining);
        else pendingRequestCounts.delete(key);
      }
      maybeFinishEof();
    });
    pendingSends.add(p);
    return p;
  };

  server.onerror = (err) => {
    const msg = err instanceof Error ? err.message : String(err || "");
    if (/EPIPE|ERR_STREAM_DESTROYED/i.test(msg)) {
      void shutdown(0);
      return;
    }
    errOutput.write(`[local-mcp:stdio] ${msg}\n`);
  };

  const onStdoutError = (err) => {
    if (err?.code === "EPIPE" || err?.code === "ERR_STREAM_DESTROYED") {
      void shutdown(0);
    } else {
      errOutput.write(`[local-mcp:stdio] stdout error: ${err?.message || err}\n`);
    }
  };
  const onInputEnded = () => {
    if (stdinEnded) return;
    stdinEnded = true;
    setImmediate(maybeFinishEof);
  };
  const onSigInt = () => {
    void shutdown(0);
  };
  const onSigTerm = () => {
    void shutdown(0);
  };

  const installSignals = io.installSignalHandlers !== false;

  const shutdown = (code = 0) => {
    if (shutdownPromise) return shutdownPromise;
    shuttingDown = true;
    shutdownPromise = (async () => {
      input.off?.("end", onInputEnded);
      input.off?.("close", onInputEnded);
      rawOutput.off?.("error", onStdoutError);
      if (installSignals) {
        process.off("SIGINT", onSigInt);
        process.off("SIGTERM", onSigTerm);
      }

      const forceTimer = setTimeout(() => {
        try { outputGuard?.restore?.(); } catch {}
        resolveSessionDone?.();
        exitFn(code);
      }, 2000);
      forceTimer.unref?.();

      try { flushUiEngagementForMcp({ config }); } catch {}
      await Promise.allSettled([
        server.close().catch(() => {}),
        transport.close().catch(() => {}),
        agentHub.close?.().catch(() => {}),
      ]);
      clearTimeout(forceTimer);
      await new Promise((resolve) => setImmediate(resolve));
      try { outputGuard?.restore?.(); } catch {}
      resolveSessionDone?.();
      exitFn(code);
    })();
    return shutdownPromise;
  };

  rawOutput.on?.("error", onStdoutError);
  input.once("end", onInputEnded);
  input.once("close", onInputEnded);
  if (installSignals) {
    process.once("SIGINT", onSigInt);
    process.once("SIGTERM", onSigTerm);
  }

  const origClose = server.onclose;
  server.onclose = () => {
    origClose?.();
    if (!shuttingDown) {
      void shutdown(0);
    }
  };

  await server.connect(transport);

  if (input.readableEnded) {
    onInputEnded();
  }

  return sessionDonePromise;
}
