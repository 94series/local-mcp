// Inspired by community Go port x500x/local-mcp-go (https://github.com/ssesweb/local-mcp/issues/32)
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { installStdioOutputGuard } from "./stdio-guard.js";
import { buildCliRuntimeEnv, resolveCliHome } from "./runtime.js";

const HOST_BRIDGED_AGENT_TOOLS = new Set([
  "agent_list",
  "agent_project",
  "agent_register",
  "agent_dispatch",
  "agent_result",
  "agent_notify",
]);

const READ_ONLY_SAFE_REMOTE_TOOLS = new Set([
  "computer_status",
  "localmcp_info",
  "code_diagnostics",
  "list_directory",
  "read_file",
  "search_files",
]);

export function parseTrustedLoopbackMcpUrl(rawUrl) {
  const clean = String(rawUrl || "").trim();
  if (!clean) return null;
  try {
    const u = new URL(clean);
    if (u.protocol !== "http:") return null;
    const rawHost = u.hostname.toLowerCase();
    if (rawHost !== "127.0.0.1" && rawHost !== "localhost" && rawHost !== "::1" && rawHost !== "[::1]") {
      return null;
    }
    const port = Number(u.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    const hostname = rawHost === "localhost" ? "127.0.0.1" : u.hostname.replace(/^\[|\]$/g, "");
    return {
      hostname,
      port,
      path: `${u.pathname || "/mcp"}${u.search || ""}`,
    };
  } catch {
    return null;
  }
}

function forwardToolCallToHostLoopback(endpoint, { secretKey = "", callerId = "", toolName, args, timeoutMs = 45000 }) {
  return new Promise((resolve, reject) => {
    const bodyBuf = Buffer.from(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: toolName, arguments: args },
      }),
      "utf8"
    );
    const req = http.request(
      {
        hostname: endpoint.hostname,
        port: endpoint.port,
        path: endpoint.path,
        method: "POST",
        agent: false,
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          "content-length": String(bodyBuf.length),
          ...(secretKey ? { "x-secret-key": secretKey } : {}),
          ...(callerId ? { "x-localmcp-caller": callerId } : {}),
        },
      },
      (res) => {
        const chunks = [];
        let total = 0;
        res.on("data", (chunk) => {
          total += chunk.length;
          if (total <= 8 * 1024 * 1024) chunks.push(chunk);
        });
        res.on("end", () => {
          if (res.statusCode < 200 || res.statusCode >= 300) {
            reject(new Error(`Host MCP bridge returned HTTP ${res.statusCode}`));
            return;
          }
          try {
            const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
            if (parsed?.error) {
              reject(new Error(parsed.error.message || "Host MCP bridge RPC error"));
              return;
            }
            if (!parsed?.result || typeof parsed.result !== "object") {
              reject(new Error("Invalid Host MCP bridge response"));
              return;
            }
            resolve(parsed.result);
          } catch (err) {
            reject(err);
          }
        });
      }
    );
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error("Host MCP bridge request timed out"));
    });
    req.on("error", reject);
    req.end(bodyBuf);
  });
}

/**
 * Run LocalMCP over standard input/output (MCP JSON-RPC 2.0) with zero HTTP port, zero tunnel, and zero daemon state collision.
 * When launched by LocalMCP's internal chat (`LOCALMCP_INTERNAL_CHAT=1`), hot-syncs per-session permissions and bridges
 * stateful room/agent/port-preview calls back to the live host over proxy-free loopback HTTP.
 */
export async function startStdio(opts = {}, lang = "en", t = (en) => en, io = {}) {
  const input = io.input || process.stdin;
  const rawOutput = io.output || process.stdout;
  const errOutput = io.stderr || process.stderr;
  const shouldGuardStdout = rawOutput === process.stdout && io.guardStdout !== false;
  const outputGuard = shouldGuardStdout ? installStdioOutputGuard({ stdout: rawOutput, stderr: errOutput }) : null;
  const protocolStdout = outputGuard ? outputGuard.protocolStdout : rawOutput;

  const sourceEnv = io.env || process.env;
  const isInternalChat = String(sourceEnv.LOCALMCP_INTERNAL_CHAT || "").trim() === "1";
  const rawSessionEnvFile = isInternalChat ? String(sourceEnv.LOCALMCP_SESSION_ENV_FILE || "").trim() : "";
  const sessionEnvFile = rawSessionEnvFile ? path.resolve(rawSessionEnvFile) : "";
  const hostEndpoint = parseTrustedLoopbackMcpUrl(sourceEnv.LOCALMCP_HOST_MCP_URL);
  const hostSecretKey = hostEndpoint ? String(sourceEnv.LOCALMCP_HOST_SECRET_KEY || "").trim() : "";
  const botId = String(sourceEnv.LOCALMCP_BOT_ID || "").trim().slice(0, 100);
  const botName = String(sourceEnv.LOCALMCP_BOT_NAME || "").trim().slice(0, 160);
  const botHome = String(sourceEnv.LOCALMCP_BOT_HOME || "").trim().slice(0, 1024);
  const callerId = String(sourceEnv.LOCALMCP_CALLER_ID || (botId ? `bot:${botId}` : "stdio")).trim().slice(0, 160) || "stdio";

  // Scrub internal bridge secrets from live process.env so user shell tools never inherit them.
  if (sourceEnv === process.env) {
    delete process.env.LOCALMCP_HOST_SECRET_KEY;
    delete process.env.LOCALMCP_SESSION_ENV_FILE;
  }

  const sanitizedBaseEnv = { ...sourceEnv };
  delete sanitizedBaseEnv.LOCALMCP_HOST_SECRET_KEY;
  delete sanitizedBaseEnv.LOCALMCP_SESSION_ENV_FILE;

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
    baseEnv: sanitizedBaseEnv,
  });
  if (sessionEnvFile) {
    runtimeEnv.DOTENV_CONFIG_PATH = sessionEnvFile;
  }

  const [
    { StdioServerTransport },
    { CallToolRequestSchema, ListToolsRequestSchema },
    { createAgentHub },
    { createAuditLogger },
    { createAuthService },
    { createRuntimeConfig },
    { errorResult },
    { flushUiEngagementForMcp },
    { createToolRegistry },
  ] = await Promise.all([
    import("@modelcontextprotocol/sdk/server/stdio.js"),
    import("@modelcontextprotocol/sdk/types.js"),
    import("../agents/hub.js"),
    import("../core/audit.js"),
    import("../core/auth.js"),
    import("../core/config.js"),
    import("../core/protocol.js"),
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
  let lastAllowAgents = Boolean(config.state.allowAgents);

  const emitToolsListChanged = () => {
    if (!activeServer || shuttingDown || !clientSawInitialize || !activeServer.transport) return 0;
    void activeServer.sendToolListChanged().catch(() => {});
    return 1;
  };

  const syncLiveSessionPolicy = () => {
    if (!sessionEnvFile) return;
    config.reload({ force: true });
    const nextAllowAgents = Boolean(config.state.allowAgents);
    if (nextAllowAgents !== lastAllowAgents) {
      lastAllowAgents = nextAllowAgents;
      emitToolsListChanged();
    }
  };

  const registry = createToolRegistry({
    config,
    auth,
    audit,
    agentHub,
    portProxy: null,
    peerGateway: null,
    onToolsChanged: emitToolsListChanged,
  });

  const authContext = {
    kind: "secret-key",
    scope: "local.control",
    caller: { id: callerId, transport: "stdio" },
  };
  const botRuntimeInstructions = botId
    ? [
        `[LocalMCP Bot Runtime] Connected as LocalMCP Bot "${botName || botId}" (botId: ${botId}).`,
        ...(botHome ? [`Bot home folder: ${botHome}`] : []),
        "LocalMCP MCP tools are natively loaded in this session. Manage recurring schedules and event rules via LocalMCP Bot Automations.",
      ].join("\n")
    : "";
  const server = await registry.createStatelessMcpServer(authContext, {
    includeInstructions: true,
    extraInstructions: botRuntimeInstructions,
  });
  activeServer = server;

  if (sessionEnvFile || hostEndpoint) {
    server.setRequestHandler(ListToolsRequestSchema, async () => {
      syncLiveSessionPolicy();
      return { tools: registry.descriptorsFor(authContext) };
    });

    server.setRequestHandler(CallToolRequestSchema, async (request) => {
      syncLiveSessionPolicy();
      const toolName = String(request.params?.name || "");
      const args =
        request.params?.arguments && typeof request.params.arguments === "object"
          ? request.params.arguments
          : {};

      if (hostEndpoint) {
        const hasRemoteDevice = typeof args.device === "string" && args.device.trim().length > 0;
        const shouldBridge =
          toolName === "expose_port" || HOST_BRIDGED_AGENT_TOOLS.has(toolName) || hasRemoteDevice;

        if (shouldBridge) {
          if (toolName === "expose_port") {
            const action = String(args.action || "open").trim().toLowerCase();
            if (action !== "list" && !config.state.allowOpen) {
              return errorResult(new Error("ALLOW_OPEN is disabled in LocalMCP settings."));
            }
          } else if (HOST_BRIDGED_AGENT_TOOLS.has(toolName)) {
            if (!config.state.allowAgents) {
              return errorResult(new Error("ALLOW_AGENTS is disabled in LocalMCP settings."));
            }
            if (!config.state.allowWrites) {
              const projAction = String(args.action || "list").trim().toLowerCase();
              if (
                toolName === "agent_dispatch" ||
                (toolName === "agent_project" && (projAction === "create" || projAction === "register"))
              ) {
                return errorResult(
                  new Error("ALLOW_WRITES is disabled in this read-only chat session.")
                );
              }
            }
          } else if (hasRemoteDevice && !config.state.allowWrites && !READ_ONLY_SAFE_REMOTE_TOOLS.has(toolName)) {
            return errorResult(new Error("ALLOW_WRITES is disabled in this read-only chat session."));
          }

          try {
            return await forwardToolCallToHostLoopback(hostEndpoint, {
              secretKey: hostSecretKey,
              callerId,
              toolName,
              args,
            });
          } catch (bridgeErr) {
            if (!/ECONNREFUSED|ECONNRESET|socket hang up|timed out/i.test(String(bridgeErr?.message || bridgeErr))) {
              return errorResult(bridgeErr);
            }
          }
        }
      }

      return registry.callTool(request, authContext);
    });
  }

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
