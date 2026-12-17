import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { writeBootSnapshotSync, readBootSnapshotSync, clearBootSnapshot } from "../../src/ui/public/boot-snapshot.js";
import { createStepDetailStore } from "../../src/ui/step-details.js";
import { openUiDb } from "../../src/ui/ui-db.js";
import { createSessionController } from "../../src/ui/sessions/controller.js";
import { TURNS_PARSER_VERSION } from "../../src/ui/sessions/io-cache.js";

function createCountingStorage() {
  const map = new Map();
  let setCount = 0;
  return {
    get setCount() {
      return setCount;
    },
    resetCount() {
      setCount = 0;
    },
    get length() {
      return map.size;
    },
    key(i) {
      return Array.from(map.keys())[i] ?? null;
    },
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      setCount += 1;
      map.set(String(k), String(v));
    },
    removeItem(k) {
      map.delete(String(k));
    },
  };
}

function createMinimalHubAndConfig(rootDir) {
  return {
    config: {
      state: {
        allowedRoots: [rootDir],
        cwd: rootDir,
        allowAgents: false,
        disabledSessionEngines: [],
      },
      resolveAllowedPath: async (p) => p,
    },
    agentHub: {
      env: {},
      events: { on() {}, off() {} },
      probeEngines: () => [
        { engine: "antigravity", installed: true, available: true, supportsPush: true, transport: "acp", acpSupported: true },
      ],
      store: {
        baseDir: "",
        listRegistered: () => [],
        listTasks: () => [],
        getTask: () => null,
      },
      acpManager: {
        listKnownSessions: () => [],
        hasSession: () => false,
        hasTask: () => false,
      },
      providers: new Map(),
    },
  };
}

test("50 consecutive unchanged polls and lazy-scan upserts trigger 0 SQLite write transactions and 0 WAL growth", () => {
  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "lmcp-disk-guard-db-"));
  const dbPath = path.join(tmpRoot, "ui-cache.sqlite");
  const walPath = `${dbPath}-wal`;
  const db = openUiDb(dbPath);
  assert.ok(db, "node:sqlite should be available");

  try {
    const now = Date.now() - 3600_000;
    const initialSessions = [
      {
        id: "antigravity:conv-1",
        sessionId: "conv-1",
        engine: "antigravity",
        title: "真实用户问题标题：排查高频磁盘写入",
        preview: "这是一段完整的助手回复预览文本",
        cwd: tmpRoot,
        projectKey: tmpRoot.toLowerCase(),
        projectPath: tmpRoot,
        projectName: "proj",
        status: "ready",
        mtimeMs: now,
        updatedAt: new Date(now).toISOString(),
        sourcePath: path.join(tmpRoot, "conv-1.jsonl"),
        sourceMtimeMs: now,
        sourceSize: 644139,
        isSubagent: true,
      },
      {
        id: "dsh:session-abc12345-0000-0000-0000-000000000001",
        sessionId: "session-abc12345-0000-0000-0000-000000000001",
        engine: "dsh",
        title: "DSH 真实标题：订单利润测算",
        preview: "命令执行成功：净利润符合预期",
        cwd: tmpRoot,
        projectKey: tmpRoot.toLowerCase(),
        projectPath: tmpRoot,
        projectName: "proj",
        status: "ready",
        mtimeMs: now - 5000,
        updatedAt: new Date(now - 5000).toISOString(),
        sourcePath: path.join(tmpRoot, "session.v4.jsonl.zstd"),
        sourceMtimeMs: now - 5000,
        sourceSize: 4096,
      },
    ];

    const initialWritten = db.upsertSessions(initialSessions, { pruneIds: false });
    assert.equal(initialWritten, 2);

    db.saveSessionTurns("antigravity:conv-1", {
      turns: [
        { kind: "user", text: "排查高频写入" },
        { kind: "assistant", text: "已定位到重复 UPSERT" },
      ],
      sourceMtimeMs: now,
      sourceSize: 644139,
      parserVer: TURNS_PARSER_VERSION,
    });

    db.checkpoint({ mode: "TRUNCATE", onlyIfDirty: false });
    const baseStats = db.getWriteStats();
    const baseWalSize = existsSync(walPath) ? statSync(walPath).size : 0;

    // Simulate 49 consecutive lazy-scan polls where idx >= 48 / unhydrated scanners emit fallback titles, empty previews, sourceSize=0, and missing isSubagent
    for (let i = 0; i < 49; i += 1) {
      const lazyBatch = [
        {
          id: "antigravity:conv-1",
          sessionId: "conv-1",
          engine: "antigravity",
          title: "proj · conv-1",
          preview: "",
          cwd: tmpRoot,
          projectKey: tmpRoot.toLowerCase(),
          projectPath: tmpRoot,
          projectName: "proj",
          status: "ready",
          mtimeMs: now,
          updatedAt: new Date(now).toISOString(),
          sourcePath: path.join(tmpRoot, "conv-1.jsonl"),
          sourceMtimeMs: now,
          sourceSize: 644139,
          isSubagent: false,
        },
        {
          id: "dsh:session-abc12345-0000-0000-0000-000000000001",
          sessionId: "session-abc12345-0000-0000-0000-000000000001",
          engine: "dsh",
          title: "DSH abc12345",
          preview: "",
          cwd: "",
          projectKey: "",
          projectPath: "",
          projectName: "",
          status: "ready",
          mtimeMs: now - 5000,
          updatedAt: new Date(now - 5000).toISOString(),
          sourcePath: path.join(tmpRoot, "session.v4.jsonl.zstd"),
          sourceMtimeMs: now - 5000,
          sourceSize: 4096,
        },
      ];
      const wroteRows = db.upsertSessions(lazyBatch, { pruneIds: false });
      assert.equal(wroteRows, 0, `Poll #${i + 2} must skip redundant upsert`);

      const wroteTurns = db.saveSessionTurns("antigravity:conv-1", {
        turns: [
          { kind: "user", text: "排查高频写入" },
          { kind: "assistant", text: "已定位到重复 UPSERT" },
        ],
        sourceMtimeMs: now,
        sourceSize: 644139,
        parserVer: TURNS_PARSER_VERSION,
      });
      assert.equal(wroteTurns, false, `Poll #${i + 2} must skip redundant saveSessionTurns`);
    }

    const afterStats = db.getWriteStats();
    const afterWalSize = existsSync(walPath) ? statSync(walPath).size : 0;
    assert.equal(afterStats.totalWriteTransactions, baseStats.totalWriteTransactions, "0 new SQLite write transactions expected");
    assert.equal(afterWalSize, baseWalSize, "WAL size must remain unchanged across 49 idle polls");

    // Verify rich titles, previews, and isSubagent were preserved (not clobbered by fallback scan)
    const savedAg = db.getSession("antigravity:conv-1");
    assert.equal(savedAg.title, "真实用户问题标题：排查高频磁盘写入");
    assert.equal(savedAg.preview, "这是一段完整的助手回复预览文本");
    assert.equal(savedAg.isSubagent, true);

    const savedDsh = db.getSession("dsh:session-abc12345-0000-0000-0000-000000000001");
    assert.equal(savedDsh.title, "DSH 真实标题：订单利润测算");
    assert.equal(savedDsh.preview, "命令执行成功：净利润符合预期");
    assert.equal(savedDsh.cwd, tmpRoot);
  } finally {
    db.close();
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("50 consecutive listSessions polls on controller with real JSONL files produce 0 SQLite writes after initial index", () => {
  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "lmcp-disk-guard-ctl-"));
  const homeDir = path.join(tmpRoot, "home");
  const sid = "11112222-3333-4444-8555-666677778888";
  const logDir = path.join(homeDir, ".gemini", "antigravity", "brain", sid, ".system_generated", "logs");
  mkdirSync(logDir, { recursive: true });
  const logFile = path.join(logDir, "transcript.jsonl");
  const oldTs = new Date(Date.now() - 3600_000).toISOString();
  writeFileSync(
    logFile,
    [
      JSON.stringify({ source: "USER", type: "USER_INPUT", content: "测试磁盘写盘次数", timestamp: oldTs }),
      JSON.stringify({ source: "MODEL", type: "PLANNER_RESPONSE", content: "已完成分析", status: "DONE", timestamp: oldTs }),
    ].join("\n") + "\n",
    "utf8"
  );

  const dbPath = path.join(tmpRoot, "ui-cache.sqlite");
  const walPath = `${dbPath}-wal`;
  const { config, agentHub } = createMinimalHubAndConfig(tmpRoot);
  const ctl = createSessionController({
    config,
    agentHub,
    homeDir,
    dbPath,
    enableTurnIndexer: false,
  });

  try {
    // 1st force scan creates DB row
    const first = ctl.listSessions({ force: true });
    assert.equal(first.sessions.length, 1);
    ctl.uiDb.checkpoint({ mode: "TRUNCATE", onlyIfDirty: false });
    const baseTx = ctl.uiDb.getWriteStats().totalWriteTransactions;
    const baseWal = existsSync(walPath) ? statSync(walPath).size : 0;

    // 49 forced polls with zero file changes
    for (let i = 0; i < 49; i += 1) {
      const res = ctl.listSessions({ force: true });
      assert.equal(res.sessions.length, 1);
    }

    assert.equal(ctl.uiDb.getWriteStats().totalWriteTransactions, baseTx);
    assert.equal(existsSync(walPath) ? statSync(walPath).size : 0, baseWal);
  } finally {
    ctl.close();
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("stepDetailStore skips redundant writes across 50 unchanged saves even if version string changes", () => {
  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "lmcp-disk-guard-steps-"));
  const dbPath = path.join(tmpRoot, "ui-cache.sqlite");
  const walPath = `${dbPath}-wal`;
  const store = createStepDetailStore({ dbPath });

  try {
    const details = new Map([
      ["step-1", { stepId: "step-1", stepKind: "tool", name: "read_file", outputPreview: "ok" }],
    ]);
    store.saveSessionSteps("antigravity:s1", "v1", details);
    const walAfterFirst = existsSync(walPath) ? statSync(walPath).size : 0;
    const mtimeAfterFirst = statSync(dbPath).mtimeMs;

    for (let i = 2; i <= 50; i += 1) {
      store.saveSessionSteps("antigravity:s1", `v${i}`, new Map([
        ["step-1", { stepId: "step-1", stepKind: "tool", name: "read_file", outputPreview: "ok" }],
      ]));
    }

    assert.equal(existsSync(walPath) ? statSync(walPath).size : 0, walAfterFirst);
    assert.equal(statSync(dbPath).mtimeMs, mtimeAfterFirst);
  } finally {
    store.close();
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("writeBootSnapshotSync skips localStorage.setItem across 49 consecutive identical snapshots", () => {
  const storage = createCountingStorage();
  const hints = { activeDeviceId: "dev-host", hostDeviceId: "dev-host", origin: "http://127.0.0.1:8080" };
  const makePayload = () => ({
    hostDeviceId: "dev-host",
    activeDeviceId: "dev-host",
    serverName: "Workstation",
    sessions: [{ id: "codex:s-1", engine: "codex", title: "Session 1", preview: "hello", status: "ready", updatedAt: 1700000000000 }],
    rooms: [{ id: "room-1", title: "Dev Room" }],
    detailEntries: [
      [
        "codex:s-1",
        {
          session: {
            id: "codex:s-1",
            version: "v1",
            timeline: [{ seq: 1, kind: "assistant", text: "done" }],
          },
        },
      ],
    ],
  });

  // 1st write persists to storage
  assert.equal(writeBootSnapshotSync(storage, hints, makePayload()), true);
  assert.ok(storage.setCount > 0);
  storage.resetCount();

  // Next 49 identical calls must trigger 0 localStorage.setItem writes
  for (let i = 0; i < 49; i += 1) {
    assert.equal(writeBootSnapshotSync(storage, hints, makePayload()), true);
  }
  assert.equal(storage.setCount, 0, "Expected 0 localStorage.setItem calls for unchanged snapshots");
  assert.ok(readBootSnapshotSync(storage, hints));

  // Mutated snapshot triggers write again
  const changed = makePayload();
  changed.sessions[0].preview = "updated preview";
  assert.equal(writeBootSnapshotSync(storage, hints, changed), true);
  assert.ok(storage.setCount > 0);

  clearBootSnapshot(storage, hints);
});

test("SQLite-backed session indexing aligns source_mtime_ms and does not loop in getUnindexedSessions", () => {
  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "lmcp-disk-guard-sqlite-idx-"));
  const homeDir = path.join(tmpRoot, "home");
  const zcodeDbDir = path.join(homeDir, ".zcode", "cli", "db");
  mkdirSync(zcodeDbDir, { recursive: true });
  const zcodeDbPath = path.join(zcodeDbDir, "db.sqlite");
  // Touch a dummy sqlite file with a newer mtime than the session timestamp
  writeFileSync(zcodeDbPath, "sqlite-placeholder", "utf8");

  const dbPath = path.join(tmpRoot, "ui-cache.sqlite");
  const { config, agentHub } = createMinimalHubAndConfig(tmpRoot);
  const ctl = createSessionController({
    config,
    agentHub,
    homeDir,
    dbPath,
    enableTurnIndexer: false,
  });

  try {
    const sessionMtime = Date.now() - 86_400_000;
    ctl.uiDb.upsertSessions([
      {
        id: "zcode:sess-1",
        sessionId: "sess-1",
        engine: "zcode",
        title: "ZCode 会话",
        preview: "完成",
        cwd: tmpRoot,
        status: "ready",
        mtimeMs: sessionMtime,
        sourcePath: zcodeDbPath,
        sourceMtimeMs: sessionMtime,
        sourceSize: 0,
      },
    ]);

    assert.equal(ctl.uiDb.getUnindexedSessions({ limit: 10, parserVer: TURNS_PARSER_VERSION }).length, 1);
    ctl.turnIndexer.indexOneSession(ctl.uiDb.getSession("zcode:sess-1"));
    assert.equal(
      ctl.uiDb.getUnindexedSessions({ limit: 10, parserVer: TURNS_PARSER_VERSION }).length,
      0,
      "SQLite-backed session must remain indexed without infinite re-index loop"
    );
  } finally {
    ctl.close();
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("AgentStore isolates temp-dir task logs, prunes expired/orphan task logs, and uiDb.pruneCache compacts FTS & free pages", async () => {
  const { existsSync, statSync } = await import("node:fs");
  const { AgentStore } = await import("../../src/agents/store.js");
  const { pruneStaleEverythingIpcHelpers } = await import("../../src/core/everything-ipc.js");
  const { openUiDb } = await import("../../src/ui/ui-db.js");

  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "lmcp-storage-hygiene-"));
  try {
    // 1. AgentStore with temp baseDir and no homeDir isolates taskLogsDir inside baseDir (never polluting real ~/.local-mcp)
    const tempHubBase = path.join(tmpRoot, "temp-hub");
    const store = new AgentStore(tempHubBase);
    assert.equal(store.taskLogsDir, path.join(tempHubBase, "logs", "tasks"));

    const task = store.createTask({
      engine: "codex",
      prompt: "cleanup test",
      status: "completed",
      ttlMs: 60_000,
    });
    const taskLog = store.resolveTaskLogPath(task.taskId);
    mkdirSync(path.dirname(taskLog), { recursive: true });
    writeFileSync(taskLog, "task output\n", "utf8");
    const orphanLog = path.join(store.taskLogsDir, "tsk_0000000000000001.log");
    writeFileSync(orphanLog, "orphan output\n", "utf8");

    // Advance clock past 24h TTL to prune both expired terminal task log and orphan log
    const futureNow = Date.now() + 25 * 60 * 60 * 1000;
    const realNow = Date.now;
    Date.now = () => futureNow;
    try {
      store.pruneExpiredTasks();
    } finally {
      Date.now = realNow;
    }
    assert.equal(existsSync(taskLog), false, "expired terminal task log must be deleted");
    assert.equal(existsSync(orphanLog), false, "expired orphan task log must be deleted");

    // 2. pruneStaleEverythingIpcHelpers removes older hashes while keeping active hash
    const evDir = path.join(tmpRoot, "everything");
    mkdirSync(evDir, { recursive: true });
    writeFileSync(path.join(evDir, "everything-ipc-oldhash111.exe"), "old");
    writeFileSync(path.join(evDir, "everything-ipc-oldhash111.cs"), "old");
    writeFileSync(path.join(evDir, "everything-ipc-active999.exe"), "cur");
    writeFileSync(path.join(evDir, "everything-ipc-active999.cs"), "cur");
    const removedHelpers = pruneStaleEverythingIpcHelpers(evDir, "active999");
    assert.equal(removedHelpers.length, 2);
    assert.equal(existsSync(path.join(evDir, "everything-ipc-active999.exe")), true);
    assert.equal(existsSync(path.join(evDir, "everything-ipc-oldhash111.exe")), false);

    // 3. uiDb sets incremental auto_vacuum on new DBs and shrinks disk size after deleting large rows
    const dbFile = path.join(tmpRoot, "compact.sqlite");
    const db = openUiDb(dbFile);
    try {
      const bigChunk = "A".repeat(4000);
      const sessions = [];
      for (let i = 1; i <= 40; i += 1) {
        sessions.push({
          id: `codex:s-${i}`,
          sessionId: `s-${i}`,
          engine: "codex",
          title: `Session ${i} ${bigChunk.slice(0, 120)}`,
          preview: "preview",
          cwd: tmpRoot,
          mtimeMs: Date.now(),
        });
      }
      db.upsertSessions(sessions);
      for (let i = 1; i <= 40; i += 1) {
        db.saveSessionTurns(`codex:s-${i}`, {
          turns: Array.from({ length: 12 }, (_, k) => ({
            role: k % 2 === 0 ? "user" : "assistant",
            text: `${bigChunk}-${i}-${k}`,
          })),
          sourceMtimeMs: Date.now(),
          sourceSize: 1024,
          parserVer: 1,
        });
      }
      db.checkpoint({ mode: "TRUNCATE", onlyIfDirty: false });
      const sizePeak = statSync(dbFile).size;
      assert.ok(sizePeak > 500_000, `expected populated db > 500KB, got ${sizePeak}`);

      db.deleteSessions(sessions.slice(2).map((s) => s.id));
      const pruneRes = db.pruneCache({ forceVacuum: true });
      db.checkpoint({ mode: "TRUNCATE", onlyIfDirty: false });
      const sizeAfter = statSync(dbFile).size;
      assert.equal(pruneRes.vacuumed, true);
      assert.ok(sizeAfter < sizePeak * 0.6, `expected compacted db < 60% of peak (${sizeAfter} vs ${sizePeak})`);
    } finally {
      db.close();
    }
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});
