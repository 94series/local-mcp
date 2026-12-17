import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";

import { AcpTaskManager } from "../../src/agents/acp-runner.js";
import { createAgentHub } from "../../src/agents/hub.js";
import {
  ACP_POLICY_MODE_IDS,
  ACP_POLICY_PERM_OPTIONS,
  ENGINE_PERMISSION_SPECS,
  getEnginePermissionSpec,
  isAcpPolicyMode,
  resolveAcpDispatchModeAndPolicy,
  resolveClaudePermissionMode,
  resolveCodexApprovalPolicy,
  resolveCursorPermissionArgs,
  resolveDshPermissionArgs,
  resolveOpenCodePermissionMode,
  resolvePiPermissionMode,
  resolveWorkBuddyPermissionMode,
  resolveZCodePermissionMode,
} from "../../src/agents/permission-modes.js";
import {
  createClaudeAdapter,
  createCodexAdapter,
  createDesktopIdeAdapter,
  createDshAdapter,
  createOpenCodeAdapter,
  createPiAdapter,
  createWorkBuddyAdapter,
  createZCodeAdapter,
} from "../../src/agents/providers.js";
import { createOpenCodeRpcRuntime } from "../../src/agents/providers/opencode-rpc.js";
import { createRuntimeConfig } from "../../src/core/config.js";
import { createSessionController } from "../../src/ui/sessions.js";

const noCuaClient = {
  findAgentWindows: async () => [],
};

function makeFakeSpawnRecorder() {
  const calls = [];
  const spawnCli = (opts) => {
    calls.push(opts);
    return { pid: 40000 + calls.length };
  };
  return { calls, spawnCli };
}

function makeFakeHome(prefix) {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  return dir;
}

test("permission-modes SSOT resolves native engine args, modes, and universal ACP policy routing", () => {
  assert.deepEqual(resolveDshPermissionArgs(""), []);
  assert.deepEqual(resolveDshPermissionArgs("read-only"), ["--permission-mode", "read-only", "--approval-policy", "ask"]);
  assert.deepEqual(resolveDshPermissionArgs("workspace-write"), ["--permission-mode", "workspace-write", "--approval-policy", "ask"]);
  assert.deepEqual(resolveDshPermissionArgs("workspace-write-auto"), ["--permission-mode", "workspace-write", "--approval-policy", "never"]);
  assert.deepEqual(resolveDshPermissionArgs("danger-full-access"), ["--permission-mode", "danger-full-access", "--approval-policy", "never"]);
  assert.deepEqual(resolveDshPermissionArgs("invalid"), []);

  assert.equal(resolveWorkBuddyPermissionMode("bypassPermissions"), "bypassPermissions");
  assert.equal(resolveWorkBuddyPermissionMode("auto"), "auto");
  assert.equal(resolveWorkBuddyPermissionMode("dontAsk"), "dontAsk");
  assert.equal(resolveWorkBuddyPermissionMode("invalid"), "");

  assert.equal(resolveZCodePermissionMode("guarded"), "guarded");
  assert.equal(resolveZCodePermissionMode("build"), "build");
  assert.equal(resolveZCodePermissionMode("yolo"), "yolo");
  assert.equal(resolveZCodePermissionMode("invalid"), "");

  assert.equal(resolveOpenCodePermissionMode("plan"), "plan");
  assert.equal(resolveOpenCodePermissionMode("auto"), "auto");
  assert.equal(resolveOpenCodePermissionMode("invalid"), "");

  assert.equal(resolvePiPermissionMode("read-only"), "read-only");
  assert.equal(resolvePiPermissionMode("auto"), "auto");
  assert.equal(resolvePiPermissionMode("invalid"), "");

  assert.deepEqual(resolveCursorPermissionArgs("ask"), ["--mode", "ask"]);
  assert.deepEqual(resolveCursorPermissionArgs("plan"), ["--mode", "plan"]);
  assert.deepEqual(resolveCursorPermissionArgs("yolo"), ["--force"]);
  assert.deepEqual(resolveCursorPermissionArgs("default"), []);

  assert.equal(resolveClaudePermissionMode("auto"), "auto");
  assert.equal(resolveClaudePermissionMode("bypassPermissions"), "bypassPermissions");
  assert.equal(resolveCodexApprovalPolicy("never"), "never");

  assert.equal(isAcpPolicyMode("auto_approve"), true);
  assert.equal(isAcpPolicyMode("prompt_all"), true);
  assert.equal(isAcpPolicyMode("plan"), false);

  assert.deepEqual(resolveAcpDispatchModeAndPolicy({ engine: "factory-droid", mode: "auto_approve", profile: "acp" }), {
    modeId: "",
    policyMode: "auto_approve",
  });
  assert.deepEqual(resolveAcpDispatchModeAndPolicy({ engine: "factory-droid", mode: "plan", profile: "acp" }), {
    modeId: "plan",
    policyMode: "balanced",
  });
  assert.deepEqual(resolveAcpDispatchModeAndPolicy({ engine: "cursor", mode: "yolo", profile: "acp" }), {
    modeId: "",
    policyMode: "auto_approve",
  });

  for (const eng of ["antigravity", "claude", "codex", "gemini", "dsh", "workbuddy", "zcode", "opencode", "pi", "cursor"]) {
    const spec = getEnginePermissionSpec(eng);
    assert.ok(spec && spec.options.length >= 3, `Expected native spec for ${eng}`);
    assert.equal(spec.kind, "native");
  }

  const acpSpec = getEnginePermissionSpec("factory-droid", { acpCapable: true });
  assert.equal(acpSpec?.kind, "acp_policy");
  assert.deepEqual(acpSpec?.allowed, ACP_POLICY_MODE_IDS);
  assert.equal(acpSpec?.options.length, ACP_POLICY_PERM_OPTIONS.length);

  assert.equal(getEnginePermissionSpec("windsurf", { acpCapable: false }), null);
  assert.equal(getEnginePermissionSpec("accio", { acpCapable: false }), null);
});

test("DSH, WorkBuddy, ZCode, OpenCode, Cursor, Claude, and Codex CLI adapters forward permission modes cleanly", async (t) => {
  const dir = makeFakeHome("localmcp-perm-cli-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const projDir = path.join(dir, "proj");
  mkdirSync(projDir, { recursive: true });

  // DSH auth seed
  const dshHome = path.join(dir, ".dsh");
  mkdirSync(dshHome, { recursive: true });
  writeFileSync(path.join(dshHome, ".credentials.yaml"), "token: test-token\n", "utf8");

  const dshRec = makeFakeSpawnRecorder();
  const dsh = createDshAdapter({
    findBin: () => "/usr/bin/dsh",
    spawnCli: dshRec.spawnCli,
    probeServer: async () => null,
    cuaClient: noCuaClient,
    homeDir: dir,
    dshHome,
  });
  await dsh.dispatch({ prompt: "hello dsh", cwd: projDir, mode: "danger-full-access" });
  assert.ok(dshRec.calls[0].args.includes("--permission-mode"));
  assert.equal(dshRec.calls[0].args[dshRec.calls[0].args.indexOf("--permission-mode") + 1], "danger-full-access");
  assert.equal(dshRec.calls[0].args[dshRec.calls[0].args.indexOf("--approval-policy") + 1], "never");

  await dsh.pushMessage({ targetId: "dsh-sess-1", message: "edit file", cwd: projDir, mode: "workspace-write-auto" });
  assert.equal(dshRec.calls[1].args[dshRec.calls[1].args.indexOf("--permission-mode") + 1], "workspace-write");
  assert.equal(dshRec.calls[1].args[dshRec.calls[1].args.indexOf("--approval-policy") + 1], "never");

  await dsh.dispatch({ prompt: "no mode", cwd: projDir });
  assert.ok(!dshRec.calls[2].args.includes("--permission-mode"));

  // WorkBuddy auth seed
  const wbDir = path.join(dir, ".codebuddy");
  mkdirSync(wbDir, { recursive: true });
  writeFileSync(path.join(wbDir, "auth.json"), JSON.stringify({ token: "wb-tok" }), "utf8");

  const wbRec = makeFakeSpawnRecorder();
  const wb = createWorkBuddyAdapter({
    findBin: () => "/usr/bin/codebuddy",
    spawnCli: wbRec.spawnCli,
    cuaClient: noCuaClient,
    homeDir: dir,
  });
  await wb.dispatch({ prompt: "hello wb", cwd: projDir, mode: "bypassPermissions" });
  assert.equal(wbRec.calls[0].args[wbRec.calls[0].args.indexOf("--permission-mode") + 1], "bypassPermissions");
  await wb.pushMessage({ targetId: "wb-1", message: "plan it", cwd: projDir, mode: "plan" });
  assert.equal(wbRec.calls[1].args[wbRec.calls[1].args.indexOf("--permission-mode") + 1], "plan");
  await wb.dispatch({ prompt: "default omit", cwd: projDir });
  assert.ok(!wbRec.calls[2].args.includes("--permission-mode"));

  // ZCode auth seed
  const zcDir = path.join(dir, ".zcode", "cli");
  mkdirSync(zcDir, { recursive: true });
  writeFileSync(path.join(zcDir, "auth.json"), JSON.stringify({ apiKey: "zc-key" }), "utf8");
  writeFileSync(path.join(zcDir, "settings.json"), JSON.stringify({ model: "GLM-5.3" }), "utf8");

  const zcRec = makeFakeSpawnRecorder();
  const zc = createZCodeAdapter({
    findBin: () => "/usr/bin/zcode",
    spawnCli: zcRec.spawnCli,
    cuaClient: noCuaClient,
    homeDir: dir,
    env: { ...process.env, ZCODE_API_KEY: "zc-key" },
  });
  await zc.dispatch({ prompt: "hello zc", cwd: projDir, mode: "guarded" });
  assert.equal(zcRec.calls[0].args[zcRec.calls[0].args.indexOf("--mode") + 1], "guarded");
  await zc.pushMessage({ targetId: "sess_z1", message: "resume", cwd: projDir, mode: "plan" });
  assert.equal(zcRec.calls[1].args[zcRec.calls[1].args.indexOf("--mode") + 1], "plan");

  // OpenCode CLI fallback
  const ocRec = makeFakeSpawnRecorder();
  const oc = createOpenCodeAdapter({
    findBin: () => "/usr/bin/opencode",
    spawnCli: ocRec.spawnCli,
    probeServer: async () => "",
    manageServer: false,
    sse: false,
    cuaClient: noCuaClient,
    homeDir: dir,
  });
  await oc.dispatch({ prompt: "plan oc", cwd: projDir, mode: "plan" });
  assert.equal(ocRec.calls[0].args[ocRec.calls[0].args.indexOf("--agent") + 1], "plan");
  assert.ok(!ocRec.calls[0].args.includes("--auto"));
  await oc.pushMessage({ targetId: "ses_oc1", message: "auto oc", cwd: projDir, mode: "auto" });
  assert.ok(ocRec.calls[1].args.includes("--auto"));
  assert.ok(!ocRec.calls[1].args.includes("--agent"));

  // Cursor desktop-ide CLI
  const curRec = makeFakeSpawnRecorder();
  const cursor = createDesktopIdeAdapter({
    engine: "cursor",
    label: "Cursor",
    dataDir: path.join(dir, ".cursor"),
    cliNames: ["cursor-agent"],
    findCli: () => "/usr/bin/cursor-agent",
    findBundled: () => "",
    spawnCli: curRec.spawnCli,
    cuaClient: noCuaClient,
    homeDir: dir,
  });
  const noopStore = { updateTask: () => ({}), getTask: () => null };
  await cursor.dispatch({ prompt: "go yolo", cwd: projDir, mode: "yolo", taskId: "t-cur-1", store: noopStore });
  assert.ok(curRec.calls[0].args.includes("--force"));
  await cursor.pushMessage({ targetId: "cur-1", message: "plan only", cwd: projDir, mode: "plan", taskId: "t-cur-2", store: noopStore });
  assert.equal(curRec.calls[1].args[curRec.calls[1].args.indexOf("--mode") + 1], "plan");

  // Claude CLI accepts "auto"
  const claudeRec = makeFakeSpawnRecorder();
  const claude = createClaudeAdapter({
    findBin: () => "/usr/bin/claude",
    spawnCli: claudeRec.spawnCli,
    streamJson: false,
    cuaClient: noCuaClient,
    homeDir: dir,
  });
  await claude.dispatch({ prompt: "hello claude", cwd: projDir, mode: "auto" });
  assert.equal(claudeRec.calls[0].args[claudeRec.calls[0].args.indexOf("--permission-mode") + 1], "auto");

  // Codex pushMessage CLI fallback forwards approval_policy
  const codexRec = makeFakeSpawnRecorder();
  const codex = createCodexAdapter({
    findBin: () => "/usr/bin/codex",
    spawnCli: codexRec.spawnCli,
    appServer: false,
    queueSupported: false,
    cuaClient: noCuaClient,
    homeDir: dir,
  });
  await codex.pushMessage({ targetId: "thr-1", message: "run full auto", cwd: projDir, mode: "never" });
  assert.ok(codexRec.calls[0].args.includes('approval_policy="never"'));
});

test("OpenCode HTTP RPC runtime forwards agent=plan and auto-approves permission.asked in auto mode", async () => {
  const requests = [];
  let sseController = null;
  const mockFetch = async (url, init = {}) => {
    const u = String(url);
    requests.push({ url: u, method: init.method || "GET", body: init.body ? JSON.parse(init.body) : null });
    if (u.includes("/event")) {
      const stream = new ReadableStream({
        start(controller) {
          sseController = controller;
          init.signal?.addEventListener("abort", () => {
            try { controller.close(); } catch {}
          });
        },
      });
      return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
    }
    if (u.endsWith("/session") || u.includes("/session?")) {
      return new Response(JSON.stringify({ id: "oc_sess_perm_1" }), { status: 200 });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };

  let approvalPrompted = false;
  const runtime = createOpenCodeRpcRuntime({
    fetchImpl: mockFetch,
    onApprovalRequired: () => {
      approvalPrompted = true;
    },
  });

  // 1) plan mode sends agent: "plan"
  await runtime.dispatchPrompt({
    baseUrl: "http://127.0.0.1:4096",
    prompt: "make a plan",
    mode: "plan",
    taskId: "t-oc-plan",
  });
  const planPost = requests.find((r) => r.url.includes("/session/oc_sess_perm_1/"));
  assert.equal(planPost?.body?.agent, "plan");

  // Emit idle so run finishes cleanly
  sseController.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ type: "session.idle", properties: { sessionID: "oc_sess_perm_1" } })}\n\n`));
  await new Promise((r) => setTimeout(r, 30));

  // 2) auto mode auto-replies to permission.asked without surfacing manual approval
  await runtime.dispatchPrompt({
    baseUrl: "http://127.0.0.1:4096",
    sessionId: "oc_sess_perm_1",
    prompt: "apply changes",
    mode: "auto",
    taskId: "t-oc-auto",
  });
  sseController.enqueue(
    new TextEncoder().encode(
      `data: ${JSON.stringify({
        type: "permission.asked",
        properties: { id: "perm_99", sessionID: "oc_sess_perm_1", title: "Run bash" },
      })}\n\n`
    )
  );
  await new Promise((r) => setTimeout(r, 40));

  assert.equal(approvalPrompted, false, "auto mode must not block on manual approval");
  const autoReply = requests.find((r) => r.url.includes("/permission/perm_99/reply"));
  assert.ok(autoReply, "Expected automatic POST to /permission/perm_99/reply");
  assert.equal(autoReply.body?.reply, "once");

  await runtime.close();
});

test("Pi RPC provider enforces read-only --tools and auto-confirms extension_ui_request in auto mode", async () => {
  const spawnCalls = [];
  const sentPayloads = [];
  let activeStdout = null;

  const mockSpawn = ({ bin, args }) => {
    spawnCalls.push({ bin, args: [...args] });
    const child = new EventEmitter();
    child.pid = 51000 + spawnCalls.length;
    child.exitCode = null;
    child.killed = false;
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    activeStdout = stdout;
    child.stdin = stdin;
    child.stdout = stdout;
    child.stderr = stderr;
    child.kill = () => {
      child.killed = true;
      child.exitCode = 0;
      child.emit("close", 0, null);
    };
    stdin.on("data", (chunk) => {
      for (const line of chunk.toString("utf8").split(/\r?\n/).filter(Boolean)) {
        const msg = JSON.parse(line);
        sentPayloads.push(msg);
        if (msg.type === "get_state") {
          stdout.write(`${JSON.stringify({ type: "response", id: msg.id, success: true, data: { sessionId: "pi-sess-1" } })}\n`);
        } else if (msg.type === "prompt") {
          stdout.write(`${JSON.stringify({ type: "response", id: msg.id, success: true, data: {} })}\n`);
        }
      }
    });
    return child;
  };

  let approvalCount = 0;
  const pi = createPiAdapter({
    findBin: () => "/usr/bin/pi",
    spawnRpc: mockSpawn,
    onApprovalRequired: () => {
      approvalCount += 1;
    },
  });

  await pi.dispatch({ prompt: "inspect only", cwd: process.cwd(), mode: "read-only" });
  assert.equal(spawnCalls.length, 1);
  assert.ok(spawnCalls[0].args.includes("--tools"));
  assert.equal(spawnCalls[0].args[spawnCalls[0].args.indexOf("--tools") + 1], "read,grep,find,ls");

  // Finish first turn
  activeStdout.write(`${JSON.stringify({ type: "agent_end" })}\n`);
  await new Promise((r) => setTimeout(r, 20));

  // Switch to auto mode -> respawns without --tools and auto-confirms confirm extension UI request
  await pi.pushMessage({ targetId: "pi-sess-1", message: "do it", cwd: process.cwd(), mode: "auto" });
  assert.equal(spawnCalls.length, 2, "Switching between read-only and auto must respawn Pi RPC with updated tools");
  assert.ok(!spawnCalls[1].args.includes("--tools"));

  activeStdout.write(`${JSON.stringify({ type: "extension_ui_request", id: "ui_req_7", method: "confirm", title: "Allow tool?" })}\n`);
  await new Promise((r) => setTimeout(r, 30));

  assert.equal(approvalCount, 0, "auto mode must auto-confirm Pi confirm extension requests");
  const uiReply = sentPayloads.find((m) => m.type === "extension_ui_response" && m.id === "ui_req_7");
  assert.ok(uiReply && uiReply.confirmed === true);

  await pi.close();
});

test("AgentHub forwards mode on follow-up pushTask and AcpTaskManager live-updates policyMode", async (t) => {
  const dir = makeFakeHome("localmcp-perm-hub-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  let pushedArgs = null;
  const fakeProvider = {
    name: "dsh",
    supportsPush: true,
    probe: () => ({
      engine: "dsh",
      installed: true,
      available: true,
      running: false,
      cliInstalled: true,
      cliReady: true,
      supportsPush: true,
      transport: "dsh_cli",
      detail: "Fake DSH",
    }),
    dispatch: async () => ({ sessionId: "dsh-s1", status: "completed", transport: "dsh_cli" }),
    pushMessage: async (opts) => {
      pushedArgs = opts;
      return { delivered: true, transport: "dsh_cli", sessionId: opts.targetId };
    },
    inspect: async () => null,
    cancel: async () => ({ cancelled: true }),
  };

  const hub = createAgentHub({
    baseDir: path.join(dir, ".local-mcp"),
    providers: new Map([["dsh", fakeProvider]]),
    defaultCwd: dir,
    homeDir: dir,
  });
  t.after(() => hub.close());

  await hub.dispatchTask({
    target: "dsh:dsh-s1",
    prompt: "continue with permission mode",
    cwd: dir,
    mode: "danger-full-access",
    from_agent: "web-ui",
  });
  assert.equal(pushedArgs?.mode, "danger-full-access", "hub.dispatchTask follow-up must forward mode into provider.pushMessage");

  // AcpTaskManager live policyMode switch + startTask routing
  const createdClients = [];
  const fakeClientFactory = (opts) => {
    const client = new EventEmitter();
    client.policyMode = opts.policyMode;
    client.closed = false;
    client.initialized = false;
    client.setModeCalls = [];
    client.start = async () => {};
    client.initialize = async () => {
      client.initialized = true;
      return { protocolVersion: 1, agentInfo: { name: "fake-acp" }, agentCapabilities: {} };
    };
    client.newSession = async () => ({ sessionId: "acp_live_1" });
    client.setMode = async (sid, mid) => {
      client.setModeCalls.push({ sid, mid });
    };
    client.prompt = async () => ({ stopReason: "end_turn" });
    client.getSessionState = () => ({ modes: null, configOptions: [] });
    client.close = async () => {
      client.closed = true;
    };
    createdClients.push(client);
    return client;
  };

  const acpMgr = new AcpTaskManager({
    hub,
    clientFactory: fakeClientFactory,
    homeDir: dir,
  });
  const task = hub.store.createTask({ engine: "factory-droid", prompt: "hi", cwd: dir });
  await acpMgr.startTask({
    task,
    engine: "factory-droid",
    prompt: "hi",
    cwd: dir,
    acpCommand: "/usr/bin/droid",
    acpArgs: ["exec", "--output-format", "acp-daemon"],
    policyMode: "auto_approve",
    modeId: "",
  });

  assert.equal(createdClients[0].policyMode, "auto_approve");
  assert.equal(createdClients[0].setModeCalls.length, 0);
  assert.equal(acpMgr.getSessionPolicyMode("acp_live_1"), "auto_approve");

  const switched = acpMgr.setSessionPolicyMode("acp_live_1", "prompt_all");
  assert.equal(switched.ok, true);
  assert.equal(switched.updated, true);
  assert.equal(createdClients[0].policyMode, "prompt_all");
  assert.equal(acpMgr.getSessionPolicyMode("acp_live_1"), "prompt_all");

  await acpMgr.close();
});

test("createSessionController getPermissionMode & setPermissionMode cover all native engines, draft sessions, and all ACP engines", async (t) => {
  const dir = makeFakeHome("localmcp-perm-ctl-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const cfg = createRuntimeConfig({
    cwd: dir,
    allowedRoots: [dir],
    allowAgents: true,
    allowWrites: true,
    allowShell: true,
  });

  const makeProbeProvider = (engine, probeObj) => ({
    name: engine,
    supportsPush: true,
    probe: () => ({ engine, installed: true, available: true, supportsPush: true, ...probeObj }),
    dispatch: async () => ({ status: "completed" }),
    pushMessage: async () => ({ delivered: true }),
    inspect: async () => null,
    cancel: async () => ({ cancelled: true }),
  });

  const providers = new Map([
    ["dsh", makeProbeProvider("dsh", { transport: "dsh_cli", cliInstalled: true })],
    ["workbuddy", makeProbeProvider("workbuddy", { transport: "codebuddy_cli", cliInstalled: true })],
    ["zcode", makeProbeProvider("zcode", { transport: "zcode_cli", cliInstalled: true })],
    ["opencode", makeProbeProvider("opencode", { transport: "opencode_cli", cliInstalled: true })],
    ["pi", makeProbeProvider("pi", { transport: "pi_rpc", cliInstalled: true })],
    ["cursor", makeProbeProvider("cursor", { transport: "cursor_cli", cliInstalled: true })],
    ["factory-droid", makeProbeProvider("factory-droid", { transport: "acp", acpSupported: true })],
    ["kimi", makeProbeProvider("kimi", { transport: "acp", acpSupported: true })],
    ["windsurf", makeProbeProvider("windsurf", { transport: "cua_ui", cliInstalled: false, acpSupported: false })],
    ["accio", makeProbeProvider("accio", { transport: "cua_ui", cliInstalled: false, acpSupported: false })],
  ]);

  const hub = createAgentHub({ baseDir: path.join(dir, ".local-mcp"), providers, defaultCwd: dir, homeDir: dir });
  t.after(() => hub.close());

  const ctl = createSessionController({ config: cfg, agentHub: hub, homeDir: dir, dbPath: null });
  t.after(() => ctl.close?.());

  // 1) Native newly supported engines + draft __draft_new__
  for (const [eng, expectedDefault, nextMode] of [
    ["dsh", "workspace-write", "danger-full-access"],
    ["workbuddy", "default", "bypassPermissions"],
    ["zcode", "build", "plan"],
    ["opencode", "default", "auto"],
    ["pi", "default", "read-only"],
    ["cursor", "default", "yolo"],
    ["claude", "default", "auto"],
    ["codex", "on-request", "never"],
    ["gemini", "default", "yolo"],
  ]) {
    const initial = await ctl.getPermissionMode({ id: "__draft_new__", engine: eng });
    assert.equal(initial.available, true, `${eng} should expose permission modes`);
    assert.equal(initial.mode, expectedDefault, `${eng} default mode mismatch`);
    assert.ok(initial.options.length >= 3, `${eng} should have options`);

    const setRes = await ctl.setPermissionMode({ id: "__draft_new__", engine: eng, mode: nextMode });
    assert.equal(setRes.ok, true);
    assert.equal(setRes.mode, nextMode);

    const after = await ctl.getPermissionMode({ id: "__draft_new__", engine: eng });
    assert.equal(after.mode, nextMode);
  }

  // 2) Universal ACP engines (both installed and catalog-known ACP engines)
  for (const acpEng of ["factory-droid", "kimi", "qwen-code", "goose", "hermes", "openclaw"]) {
    const initial = await ctl.getPermissionMode({ id: "__draft_new__", engine: acpEng });
    assert.equal(initial.available, true, `ACP engine ${acpEng} should expose universal policy modes on draft`);
    assert.equal(initial.mode, "balanced");
    assert.deepEqual(
      initial.options.map((o) => o.id),
      ACP_POLICY_MODE_IDS
    );

    const setRes = await ctl.setPermissionMode({ id: "__draft_new__", engine: acpEng, mode: "auto_approve" });
    assert.equal(setRes.ok, true);
    assert.equal(setRes.mode, "auto_approve");

    const after = await ctl.getPermissionMode({ id: "__draft_new__", engine: acpEng });
    assert.equal(after.mode, "auto_approve");
  }

  // 3) Unsupported mode rejects cleanly
  await assert.rejects(
    () => ctl.setPermissionMode({ engine: "dsh", mode: "not-a-real-mode" }),
    /Unsupported permission mode/
  );

  // 4) Pure CUA-only desktop apps honestly report unavailable
  const wsMode = await ctl.getPermissionMode({ engine: "windsurf" });
  assert.equal(wsMode.available, false);
  const accioMode = await ctl.getPermissionMode({ engine: "accio" });
  assert.equal(accioMode.available, false);

  // 5) Cursor without CLI or ACP (CUA-only) honestly reports unavailable
  providers.set("cursor", makeProbeProvider("cursor", { transport: "cua_ui", cliInstalled: false, acpSupported: false }));
  const cursorCua = await ctl.getPermissionMode({ engine: "cursor" });
  assert.equal(cursorCua.available, false);

  // Sanity check exported specs match
  assert.ok(Object.keys(ENGINE_PERMISSION_SPECS).length >= 10);
});
