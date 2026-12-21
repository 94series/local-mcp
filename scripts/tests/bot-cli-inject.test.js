import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  PI_BOT_TOOLS_ENV,
  STDIO_MCP_ENTRY_PATH,
  antigravityTakesSystemPrompt,
  buildAcpLaunchServers,
  buildAcpSessionMeta,
  buildBotPreamble,
  buildClaudeLaunchInjection,
  buildCodexLaunchInjection,
  buildOpenCodeLaunchInjection,
  buildPiLaunchInjection,
  cmdShimArgument,
  cmdShimmedCommand,
  mergeOpenCodeConfigContent,
  prepareFolderContextForEngine,
  readCodexStdioServerNames,
  removeFolderContextFile,
  scopeAntigravityAcpMcpServerName,
  writeFolderContextFile,
} from "../../src/bots/cli-inject.js";
import { createBotStore } from "../../src/bots/store.js";
import { createBotsHttpHandler } from "../../src/bots/router.js";
import { createClaudeAdapter } from "../../src/agents/providers/claude.js";
import { createCodexAdapter } from "../../src/agents/providers/codex.js";
import { createPiAdapter } from "../../src/agents/providers/pi.js";
import { AcpTaskManager } from "../../src/agents/acp-runner.js";
import { resolveAcpDispatchModeAndPolicy } from "../../src/agents/permission-modes.js";

function makeMockRpcChild() {
  const proc = new EventEmitter();
  proc.pid = 42424;
  proc.killed = false;
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  proc.written = [];
  const stdin = new EventEmitter();
  stdin.writable = true;
  stdin.write = (chunk) => {
    proc.written.push(String(chunk));
    proc.emit("stdin_chunk", String(chunk));
    return true;
  };
  stdin.end = () => {
    stdin.writable = false;
  };
  proc.stdin = stdin;
  proc.kill = () => {
    if (!proc.killed) {
      proc.killed = true;
      proc.emit("exit", 0, null);
    }
    return true;
  };
  return proc;
}

test("buildBotPreamble always emits [Bot CONTEXT] even with blank SOUL/MEMORY and preserves markers", () => {
  const blank = buildBotPreamble({
    bot: { botId: "bot-init", name: "InitBot", defaultEngine: "antigravity" },
    botHome: "/bots/bot-init",
    soul: "",
    memory: "",
    agents: "",
    engine: "antigravity",
    mcpMounted: false,
    localMcpUrl: "http://127.0.0.1:20549/mcp",
  });
  assert.ok(blank.includes("[Bot CONTEXT]"));
  assert.ok(blank.includes("InitBot"));
  assert.ok(blank.includes("bot-init"));
  assert.ok(blank.includes("http://127.0.0.1:20549/mcp"));
  assert.ok(blank.includes("LocalMCP Bot Automations"));
  assert.ok(blank.includes("<cli_overrides>"));
  assert.equal(blank.includes("[Bot SOUL]"), false);

  const rich = buildBotPreamble({
    bot: { botId: "bot-pr", name: "PR Reviewer", purpose: "Review PRs", defaultEngine: "claude" },
    botHome: "/bots/bot-pr",
    soul: "Always check tests first.",
    memory: "- 2026-12-21 prefers concise notes",
    agents: "Keep output short.",
    memoryTopics: ["repos.md"],
    automations: [{ id: "a1", enabled: false }],
    connectors: [{ kind: "github", enabled: true }],
    engine: "claude",
    mcpMounted: true,
    scopedMcpName: "localmcp",
  });
  assert.ok(rich.includes('LocalMCP MCP server "localmcp" is natively mounted'));
  assert.ok(rich.includes("[Bot SOUL]\nAlways check tests first."));
  assert.ok(rich.includes("[Bot MEMORY]"));
  assert.ok(rich.includes("prefers concise notes"));
  assert.ok(rich.includes("[Bot AGENTS]\nKeep output short."));
  assert.ok(rich.includes("[Bot Memory Topics]\n- memory/repos.md"));
});

test("Orca-derived adapters: Claude cmd shim, Codex TOML conflicts, Antigravity scoping, folder context fence, OpenCode merge, Pi env scrub", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "lmcp-cli-inject-unit-"));
  try {
    // 1. Claude Windows .cmd shim escaping
    assert.equal(cmdShimArgument("foo&bar^baz"), "foo^^^&bar^^^^baz");
    assert.deepEqual(
      cmdShimmedCommand({ command: "npx", args: ["-y", "pkg&1", "has space"] }, "win32"),
      { command: "cmd", args: ["/c", "npx", "-y", "pkg^^^&1", "has space"] }
    );
    assert.deepEqual(
      cmdShimmedCommand({ command: "node", args: ["server.js"] }, "win32"),
      { command: "node", args: ["server.js"] }
    );

    const claudeInj = buildClaudeLaunchInjection({
      servers: [{ name: "localmcp", command: "node", args: ["stdio.js"], env: { LOCALMCP_BOT_ID: "b1" } }],
      instructionsText: "[Bot CONTEXT]\nHello Claude",
      tempDir: dir,
      platform: "win32",
    });
    assert.ok(claudeInj.args.includes("--mcp-config"));
    assert.ok(claudeInj.args.includes("--append-system-prompt-file"));
    assert.equal(claudeInj.args.includes("--strict-mcp-config"), false);
    const mcpCfg = JSON.parse(readFileSync(claudeInj.mcpConfigPath, "utf8"));
    assert.equal(mcpCfg.mcpServers.localmcp.type, "stdio");
    assert.equal(mcpCfg.mcpServers.localmcp.env.LOCALMCP_BOT_ID, "b1");
    assert.ok(readFileSync(claudeInj.promptFilePath, "utf8").includes("Hello Claude"));
    claudeInj.cleanup();
    assert.equal(existsSync(claudeInj.mcpConfigPath), false);
    assert.equal(existsSync(claudeInj.promptFilePath), false);

    // 2. Codex config.toml stdio collision protection & dotted keys
    const codexHome = path.join(dir, "codex-home");
    mkdirSync(codexHome, { recursive: true });
    writeFileSync(
      path.join(codexHome, "config.toml"),
      '[mcp_servers.notion]\ncommand = "npx"\nargs = ["-y", "notion"]\n',
      "utf8"
    );
    const stdioNames = readCodexStdioServerNames(codexHome);
    assert.equal(stdioNames.has("notion"), true);
    const codexInj = buildCodexLaunchInjection({
      servers: [
        { name: "localmcp", command: "node", args: ["stdio.js"], env: { LOCALMCP_BOT_ID: "b1" } },
        { name: "notion", url: "https://mcp.notion.so/mcp" }, // collides with owner stdio -> omitted
        { name: "linear", url: "https://mcp.linear.app/mcp", headers: { Authorization: "Bearer x" } },
      ],
      instructionsText: "[Bot CONTEXT]\nHello Codex",
      codexHome,
    });
    assert.equal(codexInj.threadConfig["mcp_servers.localmcp.command"], "node");
    assert.deepEqual(codexInj.threadConfig["mcp_servers.localmcp.args"], ["stdio.js"]);
    assert.equal("mcp_servers.notion.url" in codexInj.threadConfig, false);
    assert.equal(codexInj.threadConfig["mcp_servers.linear.url"], "https://mcp.linear.app/mcp");
    assert.ok(codexInj.cliConfigArgs.some((a) => a.startsWith("mcp_servers.localmcp.command=")));
    assert.equal(codexInj.developerInstructions, "[Bot CONTEXT]\nHello Codex");

    // 2b. codex exec CLI args MUST NEVER leak sensitive env secrets or HTTP headers onto OS argv
    const secretCodexInj = buildCodexLaunchInjection({
      servers: [
        {
          name: "localmcp",
          command: "node",
          args: ["stdio.js"],
          env: { LOCALMCP_BOT_ID: "b1", LOCALMCP_HOST_SECRET_KEY: "super-secret-master-key" },
        },
        {
          name: "privhttp",
          url: "https://priv.example/mcp",
          headers: { Authorization: "Bearer secret-http-tok" },
        },
      ],
      instructionsText: "Secret check",
      codexHome,
    });
    const joinedArgv = secretCodexInj.cliConfigArgs.join(" ");
    assert.equal(joinedArgv.includes("super-secret-master-key"), false, "host secret key must never appear in codex exec argv");
    assert.equal(joinedArgv.includes("secret-http-tok"), false, "remote MCP auth header must never appear in codex exec argv");
    assert.ok(joinedArgv.includes('mcp_servers.localmcp.env_vars=["LOCALMCP_HOST_SECRET_KEY"]'));
    assert.ok(joinedArgv.includes('mcp_servers.privhttp.env_http_headers={ "Authorization" = "LOCALMCP_CODEX_MCP_HDR_1" }'));
    assert.equal(secretCodexInj.cliEnv.LOCALMCP_HOST_SECRET_KEY, "super-secret-master-key");
    assert.equal(secretCodexInj.cliEnv.LOCALMCP_CODEX_MCP_HDR_1, "Bearer secret-http-tok");

    // 3. Antigravity ACP per-bot scoping & _meta.antigravity.systemPrompt.append
    const srvA = buildAcpLaunchServers({
      engine: "antigravity",
      botId: "bot-a",
      servers: [{ name: "localmcp", command: "node", args: ["stdio.js"], env: { LOCALMCP_SESSION_ENV_FILE: "/tmp/1.env" } }],
    });
    const srvA2 = buildAcpLaunchServers({
      engine: "antigravity",
      botId: "bot-a",
      servers: [{ name: "localmcp", command: "node", args: ["stdio.js"], env: { LOCALMCP_SESSION_ENV_FILE: "/tmp/2.env" } }],
    });
    const srvB = buildAcpLaunchServers({
      engine: "antigravity",
      botId: "bot-b",
      servers: [{ name: "localmcp", command: "node", args: ["stdio.js"], env: { LOCALMCP_SESSION_ENV_FILE: "/tmp/1.env" } }],
    });
    assert.match(srvA[0].name, /^localmcp_[a-f0-9]{8}$/);
    assert.equal(srvA[0].name, srvA2[0].name, "volatile env file path must not change scope hash");
    assert.notEqual(srvA[0].name, srvB[0].name, "different bots must get isolated Antigravity MCP server names");
    assert.equal(scopeAntigravityAcpMcpServerName({ name: "a".repeat(80), command: "node", args: [], env: [] }, { botId: "b" }).length <= 64, true);

    assert.equal(antigravityTakesSystemPrompt({ agentCapabilities: { _meta: { antigravity: { systemPrompt: { append: true } } } } }), true);
    assert.equal(antigravityTakesSystemPrompt({ agentCapabilities: {} }), false);
    assert.deepEqual(
      buildAcpSessionMeta({
        engine: "antigravity",
        instructionsText: "Bot rules",
        initResult: { agentCapabilities: { _meta: { antigravity: { systemPrompt: { append: true } } } } },
      }),
      { antigravity: { systemPrompt: { append: "Bot rules" } } }
    );
    assert.deepEqual(resolveAcpDispatchModeAndPolicy({ engine: "antigravity", mode: "turbo" }), {
      modeId: "default",
      policyMode: "auto_approve",
    });

    // 4. Safe fenced folder context file (preserves user text & removes cleanly)
    const wsDir = path.join(dir, "workspace");
    mkdirSync(wsDir, { recursive: true });
    const geminiMd = path.join(wsDir, "GEMINI.md");
    writeFileSync(geminiMd, "# User Rules\nKeep my text.\n", "utf8");
    const prepGem = prepareFolderContextForEngine({ engine: "gemini", cwd: wsDir, instructionsText: "[Bot CONTEXT]\nBot note" });
    assert.equal(prepGem.applied, true);
    assert.equal(prepGem.env.GEMINI_CLI_TRUST_WORKSPACE, "true");
    const writtenGem = readFileSync(geminiMd, "utf8");
    assert.ok(writtenGem.includes("# User Rules\nKeep my text."));
    assert.ok(writtenGem.includes("<!-- localmcp:begin -->"));
    assert.ok(writtenGem.includes("[Bot CONTEXT]\nBot note"));
    // Switching to Antigravity removes LocalMCP's fenced block while keeping user's own text
    prepareFolderContextForEngine({ engine: "antigravity", cwd: wsDir, instructionsText: "irrelevant" });
    assert.equal(readFileSync(geminiMd, "utf8"), "# User Rules\nKeep my text.\n");
    // Standalone file created by LocalMCP is deleted whole on remove
    assert.equal(writeFolderContextFile(wsDir, "QWEN.md", "Qwen Code", "Qwen rules"), true);
    assert.equal(existsSync(path.join(wsDir, "QWEN.md")), true);
    assert.equal(removeFolderContextFile(wsDir, "QWEN.md", "Qwen Code"), true);
    assert.equal(existsSync(path.join(wsDir, "QWEN.md")), false);

    // 5. OpenCode inline config merge preserves existing user config
    const mergedOc = JSON.parse(
      mergeOpenCodeConfigContent(JSON.stringify({ model: "anthropic/claude", instructions: ["existing.md"], mcp: { userSrv: { type: "local", command: ["foo"] } } }), {
        instructionsFile: "/tmp/bot.md",
        servers: [{ name: "localmcp", command: "node", args: ["stdio.js"], env: { LOCALMCP_BOT_ID: "b1" } }],
      })
    );
    assert.equal(mergedOc.model, "anthropic/claude");
    assert.deepEqual(mergedOc.instructions, ["existing.md", "/tmp/bot.md"]);
    assert.ok(mergedOc.mcp.userSrv);
    assert.deepEqual(mergedOc.mcp.localmcp.command, ["node", "stdio.js"]);
    assert.equal(mergedOc.mcp.localmcp.environment.LOCALMCP_BOT_ID, "b1");
    const ocInj = buildOpenCodeLaunchInjection({
      servers: [{ name: "localmcp", command: "node", args: ["stdio.js"] }],
      instructionsText: "OC bot",
      tempDir: dir,
    });
    assert.ok(ocInj.env.OPENCODE_CONFIG_CONTENT.includes("localmcp"));
    ocInj.cleanup();

    // 6. Pi extension registers servers and scrubs env var immediately
    const piInj = buildPiLaunchInjection({
      servers: [{ name: "localmcp", command: "node", args: ["stdio.js"], env: { LOCALMCP_BOT_ID: "b-pi" } }],
      instructionsText: "Pi bot rules",
      tempDir: dir,
    });
    assert.ok(piInj.args.includes("--extension"));
    assert.ok(piInj.args.includes("--append-system-prompt"));
    process.env[PI_BOT_TOOLS_ENV] = piInj.env[PI_BOT_TOOLS_ENV];
    const extMod = await import(`file://${piInj.extensionPath.replace(/\\/g, "/")}`);
    const registered = {};
    extMod.default({ registerMcpServer: (name, cfg) => { registered[name] = cfg; } });
    assert.equal(process.env[PI_BOT_TOOLS_ENV], undefined, "Pi extension must delete env var after read");
    assert.equal(registered.localmcp.command, "node");
    assert.equal(registered.localmcp.env.LOCALMCP_BOT_ID, "b-pi");
    piInj.cleanup();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Providers wire Bot MCP + standing instructions: Claude stream-json, Codex app-server, Pi RPC, and Antigravity ACP", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "lmcp-cli-inject-providers-"));
  const cwd = path.join(dir, "proj");
  mkdirSync(cwd, { recursive: true });
  const fakeConfig = {
    state: {
      port: 20549,
      mcpPath: "/mcp",
      secretKey: "test-secret",
      allowWrites: true,
      allowShell: true,
      allowAgents: true,
      artifactDir: path.join(dir, "artifacts"),
      allowedRoots: [cwd],
    },
  };
  const botContext = {
    botId: "bot-wire-1",
    botName: "WireBot",
    botHome: path.join(dir, "bots", "bot-wire-1"),
    preamble: "[Bot CONTEXT]\nYou are WireBot.\n\n[Bot SOUL]\nShip clean fixes.",
    mcpServers: [{ name: "docs", url: "https://docs.example/mcp" }],
  };

  try {
    // A. Claude stream-json receives --mcp-config + --append-system-prompt-file + LOCALMCP_BOT_ID
    let claudeSpawn = null;
    const claude = createClaudeAdapter({
      config: fakeConfig,
      findBin: () => "/fake/claude",
      streamRpc: true,
      authStatusFn: () => ({ loggedIn: true }),
      homeDir: dir,
      spawnStreamRpc: (opts) => {
        claudeSpawn = opts;
        const proc = makeMockRpcChild();
        proc.on("stdin_chunk", () => {
          setImmediate(() => {
            proc.stdout.emit("data", `${JSON.stringify({ type: "system", subtype: "init", session_id: "cl-sess-1" })}\n`);
            proc.stdout.emit("data", `${JSON.stringify({ type: "result", subtype: "success", session_id: "cl-sess-1", result: "ok" })}\n`);
          });
        });
        return proc;
      },
    });
    const claudeRes = await claude.dispatch({ prompt: "hello", cwd, mode: "default", botContext, config: fakeConfig });
    assert.equal(claudeRes.transport, "claude_stream_json");
    assert.ok(claudeSpawn);
    const mcpIdx = claudeSpawn.args.indexOf("--mcp-config");
    const spIdx = claudeSpawn.args.indexOf("--append-system-prompt-file");
    assert.ok(mcpIdx >= 0, "Claude stream-json must receive --mcp-config");
    assert.ok(spIdx >= 0, "Claude stream-json must receive --append-system-prompt-file");
    const claudeMcpPath = claudeSpawn.args[mcpIdx + 1];
    const claudePromptPath = claudeSpawn.args[spIdx + 1];
    const claudeMcpJson = JSON.parse(readFileSync(claudeMcpPath, "utf8"));
    assert.ok(claudeMcpJson.mcpServers.localmcp, "localmcp server must be mounted in Claude --mcp-config");
    assert.equal(claudeMcpJson.mcpServers.localmcp.env.LOCALMCP_BOT_ID, "bot-wire-1");
    assert.equal(claudeMcpJson.mcpServers.localmcp.env.LOCALMCP_HOST_MCP_URL, "http://127.0.0.1:20549/mcp");
    assert.equal(claudeMcpJson.mcpServers.docs.url, "https://docs.example/mcp");
    assert.ok(readFileSync(claudePromptPath, "utf8").includes("You are WireBot."));
    assert.equal(claudeSpawn.env.LOCALMCP_BOT_ID, "bot-wire-1");
    await claude.close();
    assert.equal(existsSync(claudeMcpPath), false, "Claude --mcp-config temp file must be cleaned on exit");
    assert.equal(existsSync(claudePromptPath), false, "Claude --append-system-prompt-file must be cleaned on exit");

    // B. Codex app-server receives dotted mcp_servers.* config + developerInstructions on thread/start
    let codexThreadStartParams = null;
    const codexHome = path.join(dir, ".codex");
    mkdirSync(codexHome, { recursive: true });
    writeFileSync(path.join(codexHome, "auth.json"), JSON.stringify({ OPENAI_API_KEY: "sk-test" }), "utf8");
    const codex = createCodexAdapter({
      config: fakeConfig,
      findBin: () => "/fake/codex",
      appServer: true,
      homeDir: dir,
      env: { ...process.env, CODEX_HOME: codexHome, OPENAI_API_KEY: "sk-test" },
      spawnAppServer: () => {
        const proc = makeMockRpcChild();
        proc.on("stdin_chunk", (chunk) => {
          for (const line of chunk.split(/\r?\n/)) {
            if (!line.trim()) continue;
            const msg = JSON.parse(line);
            if (msg.method === "initialize") {
              proc.stdout.emit("data", `${JSON.stringify({ id: msg.id, result: { codexHome } })}\n`);
            } else if (msg.method === "thread/start") {
              codexThreadStartParams = msg.params;
              proc.stdout.emit("data", `${JSON.stringify({ id: msg.id, result: { thread: { id: "thr-1" } } })}\n`);
            } else if (msg.method === "turn/start") {
              proc.stdout.emit("data", `${JSON.stringify({ id: msg.id, result: { turn: { id: "turn-1" } } })}\n`);
              setImmediate(() => {
                proc.stdout.emit("data", `${JSON.stringify({ method: "turn/completed", params: { threadId: "thr-1", turn: { id: "turn-1", status: "completed" } } })}\n`);
              });
            }
          }
        });
        return proc;
      },
    });
    const codexRes = await codex.dispatch({ prompt: "hello", cwd, mode: "on-request", botContext, config: fakeConfig });
    assert.equal(codexRes.sessionId, "thr-1");
    assert.ok(codexThreadStartParams?.config);
    assert.equal(codexThreadStartParams.config["mcp_servers.localmcp.env"].LOCALMCP_BOT_ID, "bot-wire-1");
    assert.equal(codexThreadStartParams.config["mcp_servers.docs.url"], "https://docs.example/mcp");
    assert.ok(codexThreadStartParams.developerInstructions.includes("You are WireBot."));
    await codex.close();

    // C. Pi RPC receives --extension + --append-system-prompt + LOCALMCP_PI_BOT_TOOLS
    let piSpawn = null;
    const pi = createPiAdapter({
      config: fakeConfig,
      findBin: () => "/fake/pi",
      homeDir: dir,
      spawnRpc: (opts) => {
        piSpawn = opts;
        const proc = makeMockRpcChild();
        proc.on("stdin_chunk", (chunk) => {
          for (const line of chunk.split(/\r?\n/)) {
            if (!line.trim()) continue;
            const msg = JSON.parse(line);
            if (msg.type === "get_state") {
              proc.stdout.emit("data", `${JSON.stringify({ type: "response", id: msg.id, success: true, data: { sessionId: "pi-1" } })}\n`);
            } else if (msg.type === "prompt") {
              proc.stdout.emit("data", `${JSON.stringify({ type: "response", id: msg.id, success: true, data: {} })}\n`);
              setImmediate(() => {
                proc.stdout.emit("data", `${JSON.stringify({ type: "agent_end", messages: [{ role: "assistant", content: "hi" }] })}\n`);
              });
            }
          }
        });
        return proc;
      },
    });
    const piRes = await pi.dispatch({ prompt: "hello", cwd, botContext, config: fakeConfig });
    assert.equal(piRes.sessionId, "pi-1");
    assert.ok(piSpawn.args.includes("--extension"));
    assert.ok(piSpawn.args.includes("--append-system-prompt"));
    const piTools = JSON.parse(piSpawn.env[PI_BOT_TOOLS_ENV]);
    assert.ok(piTools.localmcp);
    assert.equal(piTools.localmcp.env.LOCALMCP_BOT_ID, "bot-wire-1");
    assert.equal(piTools.docs.url, "https://docs.example/mcp");
    await pi.close();

    // D. Antigravity ACP receives per-bot scoped localmcp_<hash8> AND _meta.antigravity.systemPrompt.append
    let acpNewSessionParams = null;
    const fakeStore = {
      baseDir: path.join(dir, "hub-store"),
      getTask: () => null,
      updateTask: (_id, patch) => ({ taskId: "t-acp-1", ...patch }),
      appendTaskOutput: () => {},
    };
    const acpManager = new AcpTaskManager({
      hub: { store: fakeStore, defaultCwd: cwd, emitChange: () => {} },
      config: fakeConfig,
      homeDir: dir,
      clientFactory: () => {
        const c = new EventEmitter();
        c.closed = false;
        c.initialized = true;
        c.start = async () => {};
        c.initialize = async () => ({
          protocolVersion: 1,
          agentInfo: { name: "Antigravity ACP Server", version: "1.6.1" },
          agentCapabilities: {
            loadSession: true,
            _meta: { antigravity: { systemPrompt: { append: true } } },
          },
        });
        c.newSession = async (params) => {
          acpNewSessionParams = params;
          return { sessionId: "agy-acp-sess-1" };
        };
        c.prompt = async () => ({ stopReason: "end_turn", text: "done" });
        c.close = async () => { c.closed = true; };
        return c;
      },
    });
    await acpManager.startTask({
      task: { taskId: "t-acp-1", engine: "antigravity", cwd },
      engine: "antigravity",
      prompt: "hello",
      cwd,
      botContext,
    });
    assert.ok(acpNewSessionParams);
    assert.match(acpNewSessionParams.mcpServers[0].name, /^localmcp_[a-f0-9]{8}$/);
    assert.ok(
      acpNewSessionParams.mcpServers[0].env.some((e) => e.name === "LOCALMCP_BOT_ID" && e.value === "bot-wire-1"),
      "Antigravity ACP localmcp server must carry LOCALMCP_BOT_ID"
    );
    assert.ok(
      acpNewSessionParams._meta?.antigravity?.systemPrompt?.append?.includes("You are WireBot."),
      "Antigravity ACP session/new must carry _meta.antigravity.systemPrompt.append"
    );
    await acpManager.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Bot router emits [Bot CONTEXT] + botContext even when SOUL.md and MEMORY.md are empty (c288db8a regression)", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "lmcp-bot-empty-soul-"));
  const store = createBotStore({ dataDir: dir, deviceId: "win-test" });
  const createdSessions = [];
  const handler = createBotsHttpHandler({
    getStore: () => store,
    getOwnerId: () => "owner-1",
    config: { state: { port: 20549, mcpPath: "/mcp", antigravityOfficialAcpOnly: false } },
    sessionCtl: {
      getPermissionMode: async () => ({ available: true, live: true, mode: "turbo", options: [{ id: "turbo" }] }),
      createNewSession: async (args) => {
        createdSessions.push(args);
        return { ok: true, task: { taskId: "t1", engine: args.engine, sessionId: "ag-1", status: "completed" } };
      },
    },
    getTask: () => ({ taskId: "t1", engine: "antigravity", sessionId: "ag-1", status: "completed" }),
    readJsonBody: async (req) => req.body,
    sendJson: (res, status, payload) => { res.status = status; res.payload = payload; },
  });
  try {
    store.create({
      botId: "init-empty",
      name: "Init",
      defaultEngine: "antigravity",
      permissions: { engineModes: { antigravity: "turbo" } },
    });
    const res = {};
    await handler(
      { method: "POST", body: { content: "hello", deliveryId: "d-empty-1" } },
      res,
      new URL("http://127.0.0.1/api/ui/bots/init-empty/session"),
      { isOwner: true }
    );
    assert.equal(res.status, 200);
    assert.equal(createdSessions.length, 1);
    assert.ok(createdSessions[0].prompt.includes("[Bot CONTEXT]"), "empty SOUL/MEMORY bot must still inject [Bot CONTEXT]");
    assert.ok(createdSessions[0].prompt.includes("LocalMCP Bot Automations"));
    assert.equal(createdSessions[0].botContext.botId, "init-empty");
    assert.equal(createdSessions[0].botContext.botName, "Init");
    assert.ok(createdSessions[0].botContext.botHome.endsWith("init-empty"));
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Live stdio-entry.js exposes Bot runtime identity in MCP initialize instructions and lists LocalMCP tools", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "lmcp-stdio-bot-live-"));
  const proj = path.join(dir, "proj");
  mkdirSync(proj, { recursive: true });
  const child = spawn(process.execPath, [STDIO_MCP_ENTRY_PATH, "--read-only", "--root", proj], {
    cwd: proj,
    stdio: ["pipe", "pipe", "pipe"],
    env: {
      ...process.env,
      HOME: dir,
      USERPROFILE: dir,
      LOCALMCP_INTERNAL_CHAT: "1",
      LOCALMCP_BOT_ID: "bot-live-1",
      LOCALMCP_BOT_NAME: "Scout",
      LOCALMCP_BOT_HOME: path.join(dir, "bots", "bot-live-1"),
      LOCALMCP_CALLER_ID: "bot:bot-live-1",
      LOCALMCP_HOST_SECRET_KEY: "should-be-scrubbed",
    },
  });

  const rpcResponses = new Map();
  let buf = "";
  child.stdout.on("data", (chunk) => {
    buf += chunk.toString("utf8");
    const lines = buf.split(/\r?\n/);
    buf = lines.pop() || "";
    for (const line of lines) {
      if (!line.trim().startsWith("{")) continue;
      try {
        const msg = JSON.parse(line);
        if (msg.id !== undefined) rpcResponses.set(msg.id, msg);
      } catch {}
    }
  });

  const waitResp = (id, timeoutMs = 10_000) =>
    new Promise((resolve, reject) => {
      const start = Date.now();
      const timer = setInterval(() => {
        if (rpcResponses.has(id)) {
          clearInterval(timer);
          resolve(rpcResponses.get(id));
        } else if (Date.now() - start > timeoutMs) {
          clearInterval(timer);
          reject(new Error(`Timed out waiting for stdio RPC id=${id}`));
        }
      }, 25);
    });

  try {
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "test", version: "1.0.0" } } })}\n`);
    const init = await waitResp(1);
    assert.ok(init.result?.instructions?.includes('[LocalMCP Bot Runtime] Connected as LocalMCP Bot "Scout" (botId: bot-live-1)'));
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized", params: {} })}\n`);
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} })}\n`);
    const listed = await waitResp(2);
    const toolNames = (listed.result?.tools || []).map((t) => t.name);
    assert.ok(toolNames.includes("computer_status"));
    assert.ok(toolNames.includes("read_file"));
  } finally {
    child.kill();
    await new Promise((r) => child.once("exit", r));
    rmSync(dir, { recursive: true, force: true });
  }
});
