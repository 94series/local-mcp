import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import { ISSUE_CODES, evaluateEngineAvailability, inspectMiMoAuth } from "../../src/agents/availability.js";
import { discoverMiMoLocations } from "../../src/agents/embedded-runtimes.js";
import { createAgentHub, normalizeEngineName } from "../../src/agents/hub.js";
import { getEngineModelCatalogSync, resolveEngineDispatchDefaults } from "../../src/agents/model-catalog.js";
import { getEnginePermissionSpec, resolveMiMoPermissionMode } from "../../src/agents/permission-modes.js";
import { resolveCliInvocation } from "../../src/agents/process-utils.js";
import { createDefaultProviders } from "../../src/agents/providers.js";
import { resolveCwdPath } from "../../src/agents/providers/bin-resolve.js";
import { createMiMoAdapter, parseMiMoLine } from "../../src/agents/providers/mimo.js";
import { resolveSessionControlCapabilities } from "../../src/agents/session-control.js";
import { normalizeSessionReadEngine, resolveAndReadSession } from "../../src/agents/session-read.js";
import { createAuditLogger } from "../../src/core/audit.js";
import { createAuthService } from "../../src/core/auth.js";
import { createRuntimeConfig, normalizeWslPathForHost } from "../../src/core/config.js";
import { createToolRegistry } from "../../src/tools/registry.js";
import { UI_LOCALES, getUiCopy } from "../../src/ui/copy.js";
import { collectMiMoQuota } from "../../src/ui/engine-quota.js";
import { hasKnownEngineIcon, renderEngineIconMarkup, resolveEngineIconId } from "../../src/ui/public/engine-icons.js";
import { createSessionController } from "../../src/ui/sessions.js";
import { normalizeSessionLookupId } from "../../src/ui/sessions/controller-helpers.js";
import {
  findMiMoSessionContext,
  loadMiMoSessionDetail,
  scanMiMoSessionIds,
  scanMiMoSessions,
} from "../../src/ui/sessions/mimo.js";
import { scanMiMoUsage } from "../../src/ui/sessions/opencode-usage-db.js";

async function makeTempDir(t) {
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), "lmcp-mimo-test-")));
  t.after(async () => {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  });
  return dir;
}

function createFakeStore() {
  const tasks = new Map();
  const outputs = new Map();
  let seq = 1;
  return {
    createTask(init) {
      const taskId = `tsk_mimo_${seq++}`;
      const task = {
        taskId,
        status: "working",
        createdAt: new Date().toISOString(),
        lastUpdatedAt: new Date().toISOString(),
        ...init,
      };
      tasks.set(taskId, task);
      return task;
    },
    getTask(taskId) {
      return tasks.get(taskId) || null;
    },
    updateTask(taskId, patch) {
      const cur = tasks.get(taskId);
      if (!cur) return null;
      const next = { ...cur, ...patch, lastUpdatedAt: new Date().toISOString() };
      tasks.set(taskId, next);
      return next;
    },
    appendTaskOutput(taskId, text) {
      outputs.set(taskId, `${outputs.get(taskId) || ""}${text}`);
    },
    readTaskOutput(taskId) {
      return { text: outputs.get(taskId) || "" };
    },
  };
}

test("mimo binary discovery, aliases, npm shim, and zero-config availability", async (t) => {
  const root = await makeTempDir(t);
  const home = path.join(root, "home");
  const binDir = path.join(home, ".mimocode", "bin");
  await mkdir(binDir, { recursive: true });
  const binName = process.platform === "win32" ? "mimo.exe" : "mimo";
  const exePath = path.join(binDir, binName);
  await writeFile(exePath, "stub", "utf8");

  assert.equal(normalizeEngineName("MIMO"), "mimo");
  assert.equal(normalizeEngineName("mimocode"), "mimo");
  assert.equal(normalizeEngineName("mimo-code"), "mimo");
  assert.equal(normalizeSessionReadEngine("mm"), "mimo");
  assert.equal(normalizeSessionLookupId("mimocode:ses_abc12345"), "mimo:ses_abc12345");

  const adapter = createMiMoAdapter({
    homeDir: home,
    env: { PATH: "" },
  });
  const probe = adapter.probe();
  assert.equal(probe.engine, "mimo");
  assert.equal(probe.installed, true);
  assert.equal(probe.cliInstalled, true);
  assert.equal(probe.cliReady, true);
  assert.equal(probe.available, true);
  assert.equal(probe.desktopInstalled, false);
  assert.equal(probe.desktopRunning, false);
  assert.equal(probe.windowDetected, false);
  assert.equal(probe.transport, "mimo_cli");
  assert.equal(probe.executable, exePath);
  assert.equal(probe.issue, ISSUE_CODES.NOT_ON_PATH);

  // MIMOCODE_BIN_PATH override takes priority
  const customBin = path.join(root, "custom", binName);
  await mkdir(path.dirname(customBin), { recursive: true });
  await writeFile(customBin, "stub", "utf8");
  const envAdapter = createMiMoAdapter({
    homeDir: home,
    env: { PATH: "", MIMOCODE_BIN_PATH: customBin },
  });
  assert.equal(envAdapter.probe().executable, customBin);

  // Missing binary reports not_installed
  const missingAdapter = createMiMoAdapter({
    homeDir: path.join(root, "empty-home"),
    env: { PATH: "" },
  });
  const missingProbe = missingAdapter.probe();
  assert.equal(missingProbe.available, false);
  assert.equal(missingProbe.issue, ISSUE_CODES.NOT_INSTALLED);
  assert.match(missingProbe.nextStep, /@mimo-ai\/cli|mimo\.xiaomi\.com/);

  if (process.platform === "win32") {
    const npmBin = path.join(root, "npm-global");
    const mimoEntry = path.join(npmBin, "node_modules", "@mimo-ai", "cli", "mimo.js");
    await mkdir(path.dirname(mimoEntry), { recursive: true });
    await writeFile(
      path.join(npmBin, "node_modules", "@mimo-ai", "cli", "package.json"),
      JSON.stringify({ name: "@mimo-ai/cli", bin: { mimo: "mimo.js" } }),
      "utf8"
    );
    await writeFile(mimoEntry, "// stub\n", "utf8");
    const cmdPath = path.join(npmBin, "mimo.cmd");
    await writeFile(cmdPath, "@echo off\r\n", "utf8");
    const inv = resolveCliInvocation(cmdPath, ["run", "--format", "json", "hi"]);
    assert.equal(inv.args[0], mimoEntry);
    assert.deepEqual(inv.args.slice(1), ["run", "--format", "json", "hi"]);
  }

  const availOnPath = evaluateEngineAvailability(
    { engine: "mimo", available: true, installed: true, cliInstalled: true, cliReady: true, transport: "mimo_cli" },
    { onPath: true, cliEntry: exePath, home, env: {} }
  );
  assert.equal(availOnPath.issue, null);

  const providers = createDefaultProviders({ homeDir: home, env: {} });
  assert.ok(providers.has("mimo"));
});

test("parseMiMoLine parses OpenCode JSON events and error payloads", () => {
  const state = { sessionId: "", finalMessage: "", abortError: "" };

  parseMiMoLine(JSON.stringify({ type: "step_start", sessionID: "ses_mimo_12345678" }), state);
  assert.equal(state.sessionId, "ses_mimo_12345678");

  parseMiMoLine(JSON.stringify({ type: "text", sessionID: "ses_mimo_12345678", part: { text: "Hello " } }), state);
  parseMiMoLine(JSON.stringify({ type: "text", sessionID: "ses_mimo_12345678", part: { text: "MiMo!" } }), state);
  assert.equal(state.finalMessage, "Hello MiMo!");

  parseMiMoLine(JSON.stringify({ type: "error", error: { message: "Rate limit reached" } }), state);
  assert.equal(state.abortError, "Rate limit reached");
});

test("mimo dispatch uses mimo run CLI (never desktop CUA), supports --session resume, and optional serve SSE", async (t) => {
  const root = await makeTempDir(t);
  const home = path.join(root, "home");
  const projDir = path.join(root, "proj");
  await mkdir(projDir, { recursive: true });

  const spawned = [];
  const adapter = createMiMoAdapter({
    homeDir: home,
    env: { MIMO_DEFAULT_MODEL: "xiaomimimo/mimo-v2.6-pro" },
    findBin: () => "/usr/local/bin/mimo",
    checkQuarantine: async () => ({ quarantined: false }),
    spawnCli(opts) {
      spawned.push(opts);
      const st = { sessionId: "", finalMessage: "", abortError: "" };
      opts.parseLine?.(JSON.stringify({ type: "text", sessionID: "ses_mimo_run001", part: { text: "CLI done" } }), st);
      opts.store?.updateTask?.(opts.taskId, {
        status: "completed",
        sessionId: st.sessionId,
        result: { summary: st.finalMessage, sessionId: st.sessionId },
      });
      return { pid: 43210 };
    },
  });

  const store = createFakeStore();
  const task1 = store.createTask({ engine: "mimo", prompt: "Inspect repo", cwd: projDir });
  // Even with foreground: true, MiMo must use CLI injection, never desktop CUA.
  const dis = await adapter.dispatch({
    prompt: "Inspect repo",
    cwd: projDir,
    title: "MiMo Task",
    mode: "auto",
    foreground: true,
    taskId: task1.taskId,
    store,
  });
  assert.equal(dis.transport, "mimo_cli");
  assert.equal(dis.foregroundVisible, false);
  assert.equal(dis.pid, 43210);
  assert.equal(spawned[0].bin, "/usr/local/bin/mimo");
  assert.deepEqual(spawned[0].args, [
    "run",
    "--format",
    "json",
    "--title",
    "MiMo Task",
    "-m",
    "xiaomimimo/mimo-v2.6-pro",
    "--dangerously-skip-permissions",
    "Inspect repo",
  ]);
  assert.equal(store.getTask(task1.taskId).sessionId, "ses_mimo_run001");

  // Resume session via pushMessage -> mimo run --session <id> --format json
  const task2 = store.createTask({ engine: "mimo", sessionId: "ses_mimo_run001", prompt: "Follow up", cwd: projDir });
  const push = await adapter.pushMessage({
    targetId: "ses_mimo_run001",
    message: "Follow up",
    cwd: projDir,
    mode: "plan",
    taskId: task2.taskId,
    store,
  });
  assert.equal(push.delivered, true);
  assert.equal(push.transport, "mimo_cli");
  assert.deepEqual(spawned[1].args, [
    "run",
    "--session",
    "ses_mimo_run001",
    "--format",
    "json",
    "--agent",
    "plan",
    "Follow up",
  ]);

  // Serve + SSE RPC path via mimo serve --port 0
  let serverChild = null;
  const fetchCalls = [];
  const rpcAdapter = createMiMoAdapter({
    homeDir: home,
    findBin: () => "/usr/local/bin/mimo",
    manageServer: true,
    spawnServer({ args }) {
      assert.deepEqual(args, ["serve", "--port", "0"]);
      const child = new EventEmitter();
      child.pid = 54321;
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.kill = () => {};
      serverChild = child;
      setImmediate(() => {
        child.stdout.emit("data", Buffer.from("mimocode server listening on http://127.0.0.1:4199\n"));
      });
      return child;
    },
    async fetchImpl(url, init = {}) {
      fetchCalls.push({ url, method: init.method || "GET", body: init.body || "" });
      if (url.endsWith("/event")) {
        return {
          ok: true,
          status: 200,
          body: (async function* () {
            yield Buffer.from(
              'data: {"type":"message.part.delta","properties":{"sessionID":"ses_rpc_001","field":"text","delta":"RPC OK"}}\n\n'
            );
            yield Buffer.from('data: {"type":"session.idle","properties":{"sessionID":"ses_rpc_001"}}\n\n');
          })(),
        };
      }
      if (url.includes("/session") && init.method === "POST" && !url.includes("/prompt_async")) {
        return { ok: true, status: 200, json: async () => ({ id: "ses_rpc_001" }) };
      }
      if (url.includes("/prompt_async")) {
        return { ok: true, status: 202, text: async () => "" };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    },
  });
  t.after(async () => {
    await rpcAdapter.close();
  });

  const task3 = store.createTask({ engine: "mimo", prompt: "Serve check", cwd: projDir });
  const rpcRes = await rpcAdapter.dispatch({ prompt: "Serve check", cwd: projDir, taskId: task3.taskId, store });
  assert.equal(rpcRes.transport, "mimo_http");
  assert.equal(rpcRes.sessionId, "ses_rpc_001");
  assert.ok(serverChild);
  assert.ok(fetchCalls.some((c) => c.url.includes("/prompt_async")));
  assert.deepEqual(resolveSessionControlCapabilities({ engine: "mimo", transport: "mimo_http", probe: { sseSupported: true } }), {
    steerSupported: true,
    steerStrategy: "mimo_prompt_async",
    interruptSupported: true,
    interruptStrategy: "mimo_abort",
    nativeQueueSupported: true,
  });
});

test("mimo sessions, local SQLite usage, auth/quota (marked unverified), and UI integration", async (t) => {
  const root = await makeTempDir(t);
  const home = path.join(root, "home");
  const dataDir = path.join(home, ".local", "share", "mimocode");
  const cfgDir = path.join(home, ".config", "mimocode");
  const projDir = path.join(root, "sample-project");
  await mkdir(dataDir, { recursive: true });
  await mkdir(cfgDir, { recursive: true });
  await mkdir(projDir, { recursive: true });

  await writeFile(
    path.join(cfgDir, "mimocode.json"),
    JSON.stringify({
      model: "xiaomimimo/mimo-v2.6-pro",
      provider: {
        xiaomimimo: {
          name: "Xiaomi MiMo",
          models: { "mimo-v2.6-pro": { name: "MiMo V2.6 Pro" } },
        },
      },
    }),
    "utf8"
  );
  await writeFile(
    path.join(dataDir, "auth.json"),
    JSON.stringify({ xiaomimimo: { apiKey: "mimo-test-key" } }),
    "utf8"
  );

  const dbPath = path.join(dataDir, "mimocode.db");
  const db = new DatabaseSync(dbPath);
  t.after(() => {
    try { db.close(); } catch {}
  });
  db.exec(`
    CREATE TABLE project (id TEXT PRIMARY KEY, worktree TEXT);
    CREATE TABLE session (
      id TEXT PRIMARY KEY, project_id TEXT, parent_id TEXT, directory TEXT, path TEXT,
      title TEXT, model TEXT, time_created INTEGER, time_updated INTEGER, time_archived INTEGER,
      tokens_input INTEGER, tokens_cache_read INTEGER
    );
    CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
    CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
    INSERT INTO project VALUES ('p1', '${projDir.replaceAll("'", "''")}');
    INSERT INTO session VALUES ('ses_mimo_db_1', 'p1', NULL, '${projDir.replaceAll("'", "''")}', '', 'MiMo Demo Session', 'xiaomimimo/mimo-v2.6-pro', 1000, 2000, NULL, 120, 30);
  `);
  db.prepare("INSERT INTO message VALUES (?, ?, ?, ?, ?)").run(
    "msg_u1",
    "ses_mimo_db_1",
    1100,
    1100,
    JSON.stringify({ role: "user", time: { created: 1100 } })
  );
  db.prepare("INSERT INTO message VALUES (?, ?, ?, ?, ?)").run(
    "msg_a1",
    "ses_mimo_db_1",
    1200,
    1500,
    JSON.stringify({
      role: "assistant",
      providerID: "xiaomimimo",
      modelID: "mimo-v2.6-pro",
      time: { created: 1200, completed: 1500 },
      tokens: { input: 100, output: 50, reasoning: 10, cache: { read: 20, write: 0 } },
    })
  );
  db.prepare("INSERT INTO part VALUES (?, ?, ?, ?, ?, ?)").run(
    "prt_u1",
    "msg_u1",
    "ses_mimo_db_1",
    1100,
    1100,
    JSON.stringify({ type: "text", text: "Explain MiMo Code" })
  );
  db.prepare("INSERT INTO part VALUES (?, ?, ?, ?, ?, ?)").run(
    "prt_a1",
    "msg_a1",
    "ses_mimo_db_1",
    1200,
    1500,
    JSON.stringify({ type: "text", text: "MiMo Code is Xiaomi's terminal coding agent." })
  );

  const locs = discoverMiMoLocations({ home, env: {} });
  assert.ok(locs.some((l) => l.dbPath === dbPath && l.hasDb));
  assert.equal(inspectMiMoAuth({ home, env: {} }).loggedIn, true);

  const scanned = scanMiMoSessions(home, "", { env: {} });
  assert.equal(scanned.length, 1);
  assert.equal(scanned[0].id, "mimo:ses_mimo_db_1");
  assert.equal(scanned[0].engine, "mimo");
  assert.equal(scanned[0].cwd, projDir);

  const detail = loadMiMoSessionDetail(home, "ses_mimo_db_1", scanned[0], { env: {} });
  assert.ok(detail.timeline.some((it) => it.kind === "assistant" && /terminal coding agent/.test(it.text)));

  const ids = scanMiMoSessionIds(home, 10, { env: {} });
  assert.equal(ids[0].sessionId, "ses_mimo_db_1");

  const ctx = findMiMoSessionContext(home, "ses_mimo_db_1", { env: {} });
  assert.equal(ctx?.cwd, projDir);

  const usage = scanMiMoUsage(home, {});
  assert.equal(usage.complete, true);
  assert.equal(usage.totalTokens, 180);

  const quota = await collectMiMoQuota({ homeDir: home, env: {} });
  assert.equal(quota.quotaSupported, false);
  assert.equal(quota.quotaUnverified, true);
  assert.equal(quota.localUsage.totalTokensObserved, 180);

  const catalog = getEngineModelCatalogSync({ homeDir: home, env: {} });
  assert.equal(catalog.mimo.defaultModel, "xiaomimimo/mimo-v2.6-pro");
  assert.ok(catalog.mimo.models.some((m) => m.id === "xiaomimimo/mimo-v2.6-pro"));
  assert.equal(
    resolveEngineDispatchDefaults("mimo", { homeDir: home, env: { MIMO_DEFAULT_MODEL: "xiaomi/mimo-v2.5-pro" } }).model,
    "xiaomi/mimo-v2.5-pro"
  );

  // Permission spec & UI integration checks
  assert.equal(resolveMiMoPermissionMode("auto"), "auto");
  assert.equal(getEnginePermissionSpec("mimo")?.defaultMode, "default");
  assert.equal(hasKnownEngineIcon("mimo"), true);
  assert.equal(hasKnownEngineIcon("mimocode"), true);
  assert.equal(resolveEngineIconId("mimo-code"), "mimo");
  assert.match(renderEngineIconMarkup("mimo"), /data-engine-icon="mimo"/);
  for (const loc of Object.keys(UI_LOCALES)) {
    const copy = getUiCopy(loc);
    assert.equal(copy.engines.mimo, "MiMo");
    assert.ok(copy.agentHints.installByEngine.mimo);
    assert.ok(copy.agentHints.loginByEngine.mimo);
  }
});

test("WSL Gemini -> LocalMCP MIMO dispatch (mont scenario reproduction & result readback)", async (t) => {
  const root = await makeTempDir(t);
  const home = path.join(root, "home");
  const winProjDir = path.join(root, "wsl-mont-proj");
  await mkdir(winProjDir, { recursive: true });

  // Pure WSL DrvFs normalization check on win32
  assert.equal(
    normalizeWslPathForHost("/mnt/c/Users/mont/workspace", { platform: "win32", existsSyncFn: () => false }),
    "C:\\Users\\mont\\workspace"
  );
  assert.equal(
    normalizeWslPathForHost("/mnt/d", { platform: "win32", existsSyncFn: () => false }),
    "D:\\"
  );
  assert.equal(
    normalizeWslPathForHost("/home/mont/repo", {
      platform: "win32",
      existsSyncFn: () => false,
      allowedRoots: ["\\\\wsl.localhost\\Ubuntu\\home\\mont"],
    }),
    "\\\\wsl.localhost\\Ubuntu\\home\\mont\\repo"
  );

  // Derive real WSL /mnt/<drive>/... path when running on Windows so config.resolveAllowedPath exercises real translation.
  let wslPassedCwd = winProjDir;
  if (process.platform === "win32") {
    const m = winProjDir.match(/^([A-Za-z]):\\(.*)$/);
    if (m) {
      wslPassedCwd = `/mnt/${m[1].toLowerCase()}/${m[2].replace(/\\/g, "/")}`;
      assert.equal(resolveCwdPath(wslPassedCwd), winProjDir);
    }
  }

  const cliCalls = [];
  const dataDir = path.join(home, ".local", "share", "mimocode");
  await mkdir(dataDir, { recursive: true });
  const dbPath = path.join(dataDir, "mimocode.db");
  const db = new DatabaseSync(dbPath);
  t.after(() => {
    try { db.close(); } catch {}
  });
  db.exec(`
    CREATE TABLE project (id TEXT PRIMARY KEY, worktree TEXT);
    CREATE TABLE session (
      id TEXT PRIMARY KEY, project_id TEXT, parent_id TEXT, directory TEXT, path TEXT,
      title TEXT, model TEXT, time_created INTEGER, time_updated INTEGER, time_archived INTEGER,
      tokens_input INTEGER, tokens_cache_read INTEGER
    );
    CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
    CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
    INSERT INTO project VALUES ('p_wsl', '${winProjDir.replaceAll("'", "''")}');
  `);

  const mimoProvider = createMiMoAdapter({
    homeDir: home,
    env: {},
    findBin: () => path.join(home, ".mimocode", "bin", process.platform === "win32" ? "mimo.exe" : "mimo"),
    checkQuarantine: async () => ({ quarantined: false }),
    spawnCli(opts) {
      cliCalls.push(opts);
      const sid = "ses_wsl_mont_0001";
      const st = { sessionId: "", finalMessage: "", abortError: "" };
      const replyText = "Windows MiMo executed WSL task cleanly.";
      opts.parseLine?.(JSON.stringify({ type: "step_start", sessionID: sid }), st);
      opts.parseLine?.(JSON.stringify({ type: "text", sessionID: sid, part: { text: replyText } }), st);

      // Persist session into mimocode.db as MiMo CLI does, so session_read can read it back.
      db.prepare(
        "INSERT OR REPLACE INTO session VALUES (?, 'p_wsl', NULL, ?, '', 'WSL MIMO Task', 'xiaomimimo/mimo-v2.6-pro', 1000, 2000, NULL, 50, 0)"
      ).run(sid, opts.cwd || winProjDir);
      db.prepare("INSERT OR REPLACE INTO message VALUES ('m_u', ?, 1000, 1000, ?)").run(
        sid,
        JSON.stringify({ role: "user", time: { created: 1000 } })
      );
      db.prepare("INSERT OR REPLACE INTO message VALUES ('m_a', ?, 1200, 1500, ?)").run(
        sid,
        JSON.stringify({ role: "assistant", time: { created: 1200, completed: 1500 } })
      );
      db.prepare("INSERT OR REPLACE INTO part VALUES ('p_u', 'm_u', ?, 1000, 1000, ?)").run(
        sid,
        JSON.stringify({ type: "text", text: opts.args[opts.args.length - 1] })
      );
      db.prepare("INSERT OR REPLACE INTO part VALUES ('p_a', 'm_a', ?, 1200, 1500, ?)").run(
        sid,
        JSON.stringify({ type: "text", text: replyText })
      );

      opts.store?.appendTaskOutput?.(opts.taskId, st.finalMessage);
      opts.store?.updateTask?.(opts.taskId, {
        status: "completed",
        sessionId: sid,
        result: { summary: replyText, sessionId: sid },
      });
      return { pid: 67890 };
    },
  });

  const config = createRuntimeConfig({
    cwd: winProjDir,
    env: {
      LOCAL_CONTROL_ROOTS: winProjDir,
      ALLOW_AGENTS: "1",
      ALLOW_WRITES: "1",
      ALLOW_SHELL: "1",
      SECRET_KEY: "test-secret",
    },
  });
  const hub = createAgentHub({
    baseDir: path.join(root, "artifacts"),
    defaultCwd: winProjDir,
    homeDir: home,
    getAllowedRoots: () => config.state.allowedRoots,
    resolveAllowedCwd: async (candidate, opts = {}) =>
      config.resolveAllowedPath(candidate || winProjDir, { mustExist: opts.mustExist !== false }),
    providers: new Map([["mimo", mimoProvider]]),
    config,
  });
  t.after(async () => {
    await hub.close();
  });

  const sessionController = createSessionController({ config, homeDir: home, agentHub: hub, enableTurnIndexer: false, enableBackgroundSync: false });
  t.after(() => {
    sessionController.close?.();
  });

  const registry = createToolRegistry({
    config,
    auth: createAuthService({ config, peerStore: null }),
    audit: createAuditLogger({ auditDir: path.join(root, "audit") }),
    agentHub: hub,
    getSessionController: () => sessionController,
  });
  const authCtx = { kind: "secret-key", caller: { id: "gemini-wsl" } };

  // Reproduce mont's exact call: Gemini in WSL invokes agent_dispatch with target: "MIMO" and WSL cwd!
  const dispatchResp = await registry.callTool(
    {
      params: {
        name: "agent_dispatch",
        arguments: {
          target: "MIMO",
          prompt: "Run check on Windows via MiMo",
          cwd: wslPassedCwd,
          from_agent: "gemini-wsl",
          wait_seconds: 1,
        },
      },
    },
    authCtx
  );
  assert.ok(!dispatchResp.isError, dispatchResp.content?.[0]?.text || "dispatch should succeed");
  const dispatched = dispatchResp.structuredContent;

  // Must NOT land in custom/inbox dead-end; must execute via Windows mimo_cli with translated Windows cwd.
  assert.equal(dispatched.ok, true);
  assert.equal(dispatched.delivery, "direct");
  assert.equal(dispatched.transport, "mimo_cli");
  assert.equal(dispatched.cwd, winProjDir);
  assert.equal(dispatched.task?.engine, "mimo");
  assert.equal(dispatched.task?.status, "completed");
  assert.equal(dispatched.task?.sessionId, "ses_wsl_mont_0001");
  assert.equal(cliCalls.length, 1);
  assert.equal(cliCalls[0].cwd, winProjDir);

  // Read back via agent_result
  const resResp = await registry.callTool(
    {
      params: {
        name: "agent_result",
        arguments: { task_id: dispatched.task.taskId, action: "get" },
      },
    },
    authCtx
  );
  assert.ok(!resResp.isError, resResp.content?.[0]?.text || "agent_result should succeed");
  assert.equal(resResp.structuredContent.task?.status, "completed");
  const resultText =
    resResp.structuredContent.output?.text ||
    (typeof resResp.structuredContent.output === "string" ? resResp.structuredContent.output : "") ||
    resResp.structuredContent.task?.result?.summary ||
    "";
  assert.match(resultText, /Windows MiMo executed WSL task cleanly/);

  // Read back via agent_notify(action="session_read")
  const readResp = await registry.callTool(
    {
      params: {
        name: "agent_notify",
        arguments: { action: "session_read", to_agent: "mimo:ses_wsl_mont_0001" },
      },
    },
    authCtx
  );
  assert.ok(!readResp.isError, readResp.content?.[0]?.text || "session_read should succeed");
  assert.equal(readResp.structuredContent.ok, true);
  assert.equal(readResp.structuredContent.session.engine, "mimo");
  assert.equal(readResp.structuredContent.session.cwd, winProjDir);
  assert.ok(
    readResp.structuredContent.messages.some(
      (m) => m.role === "assistant" && /Windows MiMo executed WSL task cleanly/.test(m.text)
    )
  );

  // Also verify direct resolveAndReadSession helper works
  const directRead = await resolveAndReadSession({
    target: "ses_wsl_mont_0001",
    engine: "mimo",
    agentHub: hub,
    getSessionController: () => sessionController,
  });
  assert.equal(directRead.ok, true);
  assert.equal(directRead.session.id, "mimo:ses_wsl_mont_0001");
});
