import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { ACP_ERROR_CODES, AcpClientError } from "../../src/agents/acp-client.js";
import { createAgentHub } from "../../src/agents/hub.js";
import { createAntigravityAdapter } from "../../src/agents/providers.js";
import {
  findAntigravityTranscriptLocation,
  resolveAntigravityBrainDir,
  resolveAntigravityCliBrainDir,
} from "../../src/agents/providers/antigravity-transcript.js";
import { createRuntimeConfig } from "../../src/core/config.js";
import { createSessionController } from "../../src/ui/sessions.js";
import {
  loadAntigravitySessionDetail,
  scanAntigravitySessionIds,
  scanAntigravitySessions,
} from "../../src/ui/sessions/antigravity.js";
import { resolveSourceFingerprint } from "../../src/ui/sessions/controller-helpers.js";

const rootDir = fileURLToPath(new URL("../../", import.meta.url));

async function makeTempDir(t, prefix = "local-mcp-ag-acp-") {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(async () => {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  });
  return dir;
}

async function writeTranscript(brainRoot, sessionId, entries, mtimeMs = 0) {
  const logDir = path.join(brainRoot, sessionId, ".system_generated", "logs");
  await mkdir(logDir, { recursive: true });
  const filePath = path.join(logDir, "transcript.jsonl");
  await writeFile(filePath, entries.map((e) => JSON.stringify(e)).join("\n") + "\n", "utf8");
  if (mtimeMs > 0) {
    const { utimes } = await import("node:fs/promises");
    const dt = new Date(mtimeMs);
    await utimes(filePath, dt, dt);
    await utimes(path.join(brainRoot, sessionId), dt, dt);
  }
  return filePath;
}

function createFakeAcpClient({
  startDelayMs = 0,
  knownSessions = new Set(),
  newSessionIds = [],
  onPrompt = null,
} = {}) {
  const emitter = new EventEmitter();
  const calls = [];
  let seq = 0;
  const client = {
    pid: 43210,
    closed: false,
    initialized: false,
    onUpdate: null,
    onPermissionRequest: null,
    once: (...args) => emitter.once(...args),
    on: (...args) => emitter.on(...args),
    getStderrTail: () => "",
    getSessionState: () => ({}),
    async start() {
      calls.push({ op: "start" });
      if (startDelayMs > 0) {
        await new Promise((r) => setTimeout(r, startDelayMs));
      }
    },
    async initialize() {
      calls.push({ op: "initialize" });
      client.initialized = true;
      client.agentCapabilities = { loadSession: true };
      return {
        protocolVersion: 1,
        agentInfo: { name: "mock-agy-acp", version: "1.0.0" },
        agentCapabilities: client.agentCapabilities,
      };
    },
    async loadSession({ sessionId, cwd }) {
      calls.push({ op: "loadSession", sessionId, cwd });
      if (!knownSessions.has(sessionId)) {
        throw new AcpClientError("Session not found", { code: ACP_ERROR_CODES.RESOURCE_NOT_FOUND });
      }
      return { sessionId };
    },
    async newSession({ cwd }) {
      const nextId = newSessionIds.shift() || `11111111-2222-4333-8444-${String(++seq).padStart(12, "0")}`;
      knownSessions.add(nextId);
      calls.push({ op: "newSession", cwd, sessionId: nextId });
      return { sessionId: nextId };
    },
    async prompt({ sessionId, prompt }) {
      calls.push({ op: "prompt", sessionId, prompt });
      if (typeof onPrompt === "function") {
        await onPrompt({ sessionId, prompt, client });
      }
      client.onUpdate?.({
        sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "ACP reply ok" },
        },
      });
      return { stopReason: "end_turn", text: "ACP reply ok" };
    },
    async close() {
      client.closed = true;
      emitter.emit("close", { code: 0, stderr: "" });
    },
  };
  return { client, calls };
}

test("Antigravity dual-dir scanning discovers desktop and cli brains with isolated storage metadata", async (t) => {
  const home = await makeTempDir(t);
  const desktopSid = "01c10668-bafc-4ff4-80ca-e17d4621ac34";
  const cliSid = "f7244ab2-e4a5-4582-92d9-a3966b390e17";

  const desktopBrain = resolveAntigravityBrainDir(home);
  const cliBrain = resolveAntigravityCliBrainDir(home);

  await writeTranscript(desktopBrain, desktopSid, [
    { step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", status: "DONE", created_at: "2026-12-18T01:00:00Z", content: "<USER_REQUEST>\nDesktop prompt\n</USER_REQUEST>" },
    { step_index: 1, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", created_at: "2026-12-18T01:00:05Z", content: "Desktop answer" },
  ]);
  await writeTranscript(cliBrain, cliSid, [
    { step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", status: "DONE", created_at: "2026-12-18T01:10:00Z", content: "<USER_REQUEST>\nCLI ACP prompt\n</USER_REQUEST>" },
    { step_index: 1, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", created_at: "2026-12-18T01:10:05Z", content: "CLI ACP answer" },
  ]);

  const scanned = scanAntigravitySessions(home, "");
  const desktopSummary = scanned.find((s) => s.sessionId === desktopSid);
  const cliSummary = scanned.find((s) => s.sessionId === cliSid);

  assert.ok(desktopSummary, "desktop session should be discovered");
  assert.ok(cliSummary, "cli session should be discovered");
  assert.equal(desktopSummary.antigravityStorage, "desktop");
  assert.equal(cliSummary.antigravityStorage, "cli");

  const ids = scanAntigravitySessionIds(home, 20);
  assert.ok(ids.some((x) => x.sessionId === desktopSid));
  assert.ok(ids.some((x) => x.sessionId === cliSid));

  const cliDetail = loadAntigravitySessionDetail(home, cliSid);
  assert.ok(cliDetail);
  assert.equal(cliDetail.antigravityStorage, "cli");
  assert.ok(cliDetail.timeline.some((it) => String(it.text || "").includes("CLI ACP answer")));

  const fpCli = resolveSourceFingerprint(home, "antigravity", cliSid, null);
  assert.ok(fpCli.sourcePath.replace(/\\/g, "/").includes("/.gemini/antigravity-cli/brain/"));

  const loc = findAntigravityTranscriptLocation(cliSid, { homeDir: home });
  assert.equal(loc?.storage, "cli");

  const adapter = createAntigravityAdapter({
    homeDir: home,
    env: { ...process.env, LOCALMCP_AGY_OFFICIAL_ACP_ONLY: "1" },
    findAgyCli: () => "/usr/local/bin/agy",
  });
  const providerList = adapter.listSessions({ limit: 10 });
  assert.ok(providerList.some((x) => x.sessionId === cliSid && x.antigravityStorage === "cli" && x.transport === "acp"));
  assert.ok(providerList.some((x) => x.sessionId === desktopSid && x.antigravityStorage === "desktop"));
});

test("ACP dispatch pre-marks transport=acp and startingTaskIds to block 0.6s false-completion inspect race", async (t) => {
  const workDir = await makeTempDir(t, "local-mcp-race-");
  const home = await makeTempDir(t, "local-mcp-race-home-");
  const desktopSid = "01c10668-bafc-4ff4-80ca-e17d4621ac34";

  const cfg = createRuntimeConfig({
    cwd: workDir,
    env: {
      ...process.env,
      LOCALMCP_RUNTIME_DIR: workDir,
      LOCAL_CONTROL_ROOTS: workDir,
      ALLOW_AGENTS: "1",
      LOCALMCP_AGY_OFFICIAL_ACP_ONLY: "1",
    },
  });

  let inspectCalledCount = 0;
  const { client } = createFakeAcpClient({
    startDelayMs: 180,
    knownSessions: new Set([desktopSid]),
  });

  const hub = createAgentHub({
    baseDir: cfg.state.artifactDir,
    defaultCwd: workDir,
    config: cfg,
    homeDir: home,
    acpClientFactory: () => client,
  });
  t.after(async () => {
    await hub.close();
  });

  hub.providers.set("antigravity", {
    name: "antigravity",
    supportsPush: true,
    probe: () => ({
      engine: "antigravity",
      available: true,
      installed: true,
      running: true,
      cliInstalled: true,
      cliReady: true,
      acpSupported: true,
      transport: "acp",
      executable: "agy",
    }),
    inspect: async () => {
      inspectCalledCount += 1;
      return {
        status: "completed",
        result: { summary: "WRONG OLD DESKTOP SUMMARY", sessionId: desktopSid },
      };
    },
  });

  const dispatchPromise = hub.dispatchTask({
    target: `antigravity:${desktopSid}`,
    engine: "antigravity",
    prompt: "Continue carefully",
    cwd: workDir,
    from_agent: "web-ui",
  });

  // Immediately inspect while acpClient.start() is still pending (180ms window)
  await new Promise((r) => setTimeout(r, 30));
  const pendingTasks = hub.store.listTasks({ limit: 5 });
  assert.equal(pendingTasks.length, 1);
  const activeTask = pendingTasks[0];
  assert.equal(activeTask.transport, "acp");
  assert.equal(hub.acpManager.hasTask(activeTask.taskId), true);

  const refreshed = await hub._refreshTask(activeTask.taskId);
  assert.equal(refreshed.status, "working");
  assert.equal(inspectCalledCount, 0);

  const dispatched = await dispatchPromise;
  assert.equal(dispatched.transport, "acp");
  assert.equal(inspectCalledCount, 0);
});

test("AcpTaskManager marks sessionRebound when loadSession returns RESOURCE_NOT_FOUND and falls back to newSession", async (t) => {
  const workDir = await makeTempDir(t, "local-mcp-rebind-");
  const home = await makeTempDir(t, "local-mcp-rebind-home-");
  const oldSid = "01c10668-bafc-4ff4-80ca-e17d4621ac34";
  const newSid = "f7244ab2-e4a5-4582-92d9-a3966b390e17";

  const cfg = createRuntimeConfig({
    cwd: workDir,
    env: {
      ...process.env,
      LOCALMCP_RUNTIME_DIR: workDir,
      LOCAL_CONTROL_ROOTS: workDir,
      ALLOW_AGENTS: "1",
      LOCALMCP_AGY_OFFICIAL_ACP_ONLY: "1",
    },
  });

  const { client, calls } = createFakeAcpClient({
    knownSessions: new Set(),
    newSessionIds: [newSid],
  });

  const hub = createAgentHub({
    baseDir: cfg.state.artifactDir,
    defaultCwd: workDir,
    config: cfg,
    homeDir: home,
    acpClientFactory: () => client,
  });
  t.after(async () => {
    await hub.close();
  });

  hub.providers.set("antigravity", {
    name: "antigravity",
    supportsPush: true,
    probe: () => ({
      engine: "antigravity",
      available: true,
      installed: true,
      running: true,
      cliInstalled: true,
      cliReady: true,
      acpSupported: true,
      transport: "acp",
      executable: "agy",
    }),
  });

  const res = await hub.dispatchTask({
    target: `antigravity:${oldSid}`,
    engine: "antigravity",
    prompt: "Follow-up",
    cwd: workDir,
    from_agent: "web-ui",
  });

  assert.equal(res.sessionRebound, true);
  assert.equal(res.previousSessionId, oldSid);
  assert.equal(res.task.sessionId, newSid);
  assert.equal(res.task.sessionRebound, true);
  assert.equal(res.task.requestedSessionId, oldSid);
  assert.ok(calls.some((c) => c.op === "loadSession" && c.sessionId === oldSid));
  assert.ok(calls.some((c) => c.op === "newSession" && c.sessionId === newSid));
});

test("Official ACP Only sendToSession on desktop Antigravity session auto-handoffs with contextBlocks and follows chain on next turn", async (t) => {
  const workDir = await makeTempDir(t, "local-mcp-ctl-");
  const home = await makeTempDir(t, "local-mcp-ctl-home-");
  const desktopSid = "01c10668-bafc-4ff4-80ca-e17d4621ac34";
  const acpSid = "f7244ab2-e4a5-4582-92d9-a3966b390e17";

  const desktopBrain = resolveAntigravityBrainDir(home);
  // Desktop transcript ends mid-work (simulating desktop session actively running at the same time)
  await writeTranscript(desktopBrain, desktopSid, [
    {
      step_index: 0,
      source: "USER_EXPLICIT",
      type: "USER_INPUT",
      status: "DONE",
      created_at: "2026-12-18T01:00:00Z",
      content: "<USER_REQUEST>\n帮我修复 DSH 插件目录\n</USER_REQUEST>",
    },
    {
      step_index: 1,
      source: "MODEL",
      type: "PLANNER_RESPONSE",
      status: "DONE",
      created_at: "2026-12-18T01:00:05Z",
      content: "银月已查明原因是 desktop 目录被清空，可以一键恢复。",
    },
    {
      step_index: 2,
      source: "MODEL",
      type: "GENERIC",
      status: "RUNNING",
      created_at: new Date().toISOString(),
      content: "Checking...",
    },
  ]);

  const cfg = createRuntimeConfig({
    cwd: workDir,
    env: {
      ...process.env,
      LOCALMCP_RUNTIME_DIR: workDir,
      LOCAL_CONTROL_ROOTS: `${workDir}${path.delimiter}${home}`,
      ALLOW_AGENTS: "1",
      LOCALMCP_AGY_OFFICIAL_ACP_ONLY: "1",
    },
  });

  const { client, calls } = createFakeAcpClient({
    knownSessions: new Set(),
    newSessionIds: [acpSid],
  });

  const hub = createAgentHub({
    baseDir: cfg.state.artifactDir,
    defaultCwd: workDir,
    config: cfg,
    homeDir: home,
    acpClientFactory: () => client,
  });
  t.after(async () => {
    await hub.close();
  });

  hub.providers.set("antigravity", {
    name: "antigravity",
    supportsPush: true,
    probe: () => ({
      engine: "antigravity",
      available: true,
      installed: true,
      running: true,
      cliInstalled: true,
      cliReady: true,
      foregroundPush: false,
      queueSupported: false,
      steerSupported: false,
      interruptSupported: true,
      acpSupported: true,
      transport: "acp",
      executable: "agy",
    }),
  });

  let sourceRunning = true;
  hub.providers.get("antigravity").getAllLiveStatuses = async () => ({ bySessionId: new Map([[desktopSid, { idle: !sourceRunning, running: sourceRunning }]]) });
  hub.providers.get("antigravity").getLiveInteraction = async () => ({ sessionId: desktopSid, runStatus: sourceRunning ? "RUNNING" : "IDLE", idle: !sourceRunning, running: sourceRunning, activeBackgroundTasks: [], pendingSubagentIds: [] });
  const ctl = createSessionController({
    config: cfg,
    agentHub: hub,
    homeDir: home,
    dbPath: path.join(workDir, "ui.sqlite"),
  });
  t.after(() => ctl.close());

  // A running desktop source must not be handed off to ACP.
  await assert.rejects(ctl.sendToSession({ id: `antigravity:${desktopSid}`, prompt: "你先帮我恢复吧" }), /仍在执行/);
  assert.equal(calls.filter((c) => c.op === "prompt").length, 0);
  sourceRunning = false;

  // After the desktop source becomes idle, hand off to official ACP with contextBlocks.
  const firstRes = await ctl.sendToSession({
    id: `antigravity:${desktopSid}`,
    prompt: "你先帮我恢复吧",
  });

  assert.equal(firstRes.ok, true);
  assert.equal(firstRes.handedOff, true);
  assert.equal(firstRes.autoAcpHandoff, true);
  assert.equal(firstRes.nextSessionKey, `antigravity:${acpSid}`);
  assert.equal(firstRes.sessionKey, `antigravity:${acpSid}`);
  assert.equal(firstRes.transport, "acp");

  // Verify ACP prompt received prior desktop conversation contextBlocks
  const firstPromptCall = calls.find((c) => c.op === "prompt" && c.sessionId === acpSid);
  assert.ok(firstPromptCall);
  const combinedPromptText = firstPromptCall.prompt.map((b) => b.text || b.resource?.text || "").join("\n");
  assert.match(combinedPromptText, /帮我修复 DSH 插件目录/);
  assert.match(combinedPromptText, /desktop 目录被清空/);
  assert.match(combinedPromptText, /你先帮我恢复吧/);

  // Wait for mock ACP turn to settle
  await new Promise((r) => setTimeout(r, 80));

  // Merged detail when querying either desktopKey or acpKey shows divider + uses tail ACP state (not desktop running)
  const merged = ctl.getSessionDetail(`antigravity:${desktopSid}`, { limit: 50 });
  assert.equal(merged.session.id, `antigravity:${acpSid}`);
  assert.notEqual(merged.session.status, "running");
  assert.ok(merged.session.timeline.some((it) => it.kind === "handoff_divider"));

  // 2nd reply (even if sent to old desktop key or new acp key) routes along chain directly to acpSid without duplicate handoff
  const secondRes = await ctl.sendToSession({
    id: `antigravity:${desktopSid}`,
    prompt: "第二轮继续追问",
  });

  assert.equal(secondRes.ok, true);
  assert.ok(!secondRes.handedOff, "should NOT trigger duplicate handoff on subsequent turn");
  assert.equal(secondRes.sessionKey, `antigravity:${acpSid}`);
  assert.equal(calls.filter((c) => c.op === "newSession").length, 1);
  const secondPromptCall = calls.filter((c) => c.op === "prompt" && c.sessionId === acpSid)[1];
  assert.ok(secondPromptCall);
  assert.match(secondPromptCall.prompt.map((b) => b.text || "").join("\n"), /第二轮继续追问/);
});

test("Web UI app.js and built public-dist handle nextSessionKey switching on /api/ui/sessions/send", async () => {
  const srcApp = await readFile(path.join(rootDir, "src", "ui", "public", "app.js"), "utf8");
  assert.match(srcApp, /ack\.nextSessionKey/);
  assert.match(srcApp, /if \(nextSid && nextSid !== sid\)/);
  assert.match(srcApp, /ack\.handedOff/);

  const distAppPath = path.join(rootDir, "src", "ui", "public-dist", "app.js");
  assert.equal(existsSync(distAppPath), true, "src/ui/public-dist/app.js must be rebuilt after app.js changes");
  const distApp = await readFile(distAppPath, "utf8");
  assert.match(distApp, /nextSessionKey/);
});
