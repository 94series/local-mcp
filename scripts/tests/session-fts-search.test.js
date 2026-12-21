import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { AgentHub } from "../../src/agents/hub.js";
import { buildMeshSkillFiles } from "../../src/core/mesh.js";
import { extractCjkBigrams, extractTurnSearchText, openUiDb } from "../../src/ui/ui-db.js";
import { sqliteSafeWrites } from "../../src/ui/sqlite-safe-writes.js";

test("SQLite writes tolerate a connection-level rowid above the safe integer range", () => {
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
  const raw = new DatabaseSync(":memory:");
  try {
    raw.exec("CREATE TABLE items (id INTEGER PRIMARY KEY); INSERT INTO items VALUES (9008573644275712)");
    if (Number(process.versions.node.split(".")[0]) === 26) {
      assert.throws(() => raw.prepare("DELETE FROM items WHERE id = 9008573644275712").run(), { code: "ERR_OUT_OF_RANGE" });
      assert.equal(raw.prepare("SELECT COUNT(*) AS count FROM items").get().count, 0, "the delete already ran before run() threw");
      raw.exec("INSERT INTO items VALUES (9008573644275712)");
    }

    const db = sqliteSafeWrites(raw);
    const result = db.prepare("DELETE FROM items WHERE id = 1").run();
    assert.equal(result.changes, 0);
    assert.equal(result.lastInsertRowid, 9008573644275712n);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM items").get().count, 1);

    const insert = db.prepare("INSERT INTO items VALUES (?)");
    const inserted = insert.run(13);
    assert.equal(inserted.changes, 1);
    assert.equal(inserted.lastInsertRowid, 13);
    insert.setReadBigInts(true);
    assert.equal(insert.run(14).lastInsertRowid, 14n);
  } finally {
    raw.close();
  }
});

test("Hermes detail HTTP response survives a 64-bit SQLite write result", async () => {
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
  const { createAgentHub } = await import("../../src/agents/hub.js");
  const { createAuditLogger } = await import("../../src/core/audit.js");
  const { createAuthService } = await import("../../src/core/auth.js");
  const { createRuntimeConfig } = await import("../../src/core/config.js");
  const { createUiRouter } = await import("../../src/ui/api.js");
  const home = mkdtempSync(path.join(os.tmpdir(), "localmcp-issue94-"));
  const hermesDir = path.join(home, ".hermes");
  mkdirSync(hermesDir, { recursive: true });
  const state = new DatabaseSync(path.join(hermesDir, "state.db"));
  state.exec(`
    CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT, source TEXT, model TEXT, cwd TEXT, started_at REAL, ended_at REAL, input_tokens INTEGER, output_tokens INTEGER);
    CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, timestamp REAL);
    INSERT INTO sessions VALUES ('issue94', '搜索排查', 'acp', 'test', '', 1700000200, 1700000205, 0, 0);
    INSERT INTO messages VALUES (1, 'issue94', 'user', '会话详情需要正常显示', 1700000201);
  `);
  state.close();

  const originalPrepare = DatabaseSync.prototype.prepare;
  let inject = false;
  let injections = 0;
  DatabaseSync.prototype.prepare = function (sql) {
    const stmt = originalPrepare.call(this, sql);
    if (sql !== "DELETE FROM session_turns WHERE session_id = ?") return stmt;
    const connection = this;
    return new Proxy(stmt, {
      get(target, key) {
        if (key === "run") return (...args) => {
          if (inject) {
            connection.exec("CREATE TEMP TABLE IF NOT EXISTS issue94_injection (id INTEGER PRIMARY KEY); INSERT OR REPLACE INTO issue94_injection VALUES (9008573644275712)");
            injections += 1;
          }
          return target.run(...args);
        };
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  };
  let router;
  let hub;
  let server;
  try {
    const config = createRuntimeConfig({ cwd: home, env: { SECRET_KEY: "test-secret", CONNECTION_MODE: "local", LOCAL_CONTROL_ROOTS: home, ALLOW_AGENTS: "1" } });
    const auth = createAuthService({ config });
    const audit = createAuditLogger({ auditDir: config.state.auditDir });
    hub = createAgentHub({ baseDir: config.state.artifactDir, homeDir: home, defaultCwd: home, getAllowedRoots: () => config.state.allowedRoots, resolveAllowedCwd: async (cwd) => cwd || home, audit: async () => {}, providers: new Map() });
    router = createUiRouter({ config, auth, audit, agentHub: hub, homeDir: home, dbPath: path.join(home, "ui-cache.sqlite") });
    server = http.createServer((req, res) => {
      void router.handle(req, res, new URL(req.url || "/", "http://127.0.0.1")).catch(() => {
        if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Internal server error" }));
      });
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    inject = true;
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/ui/sessions?detail=hermes%3Aissue94`);
    const data = await response.json();
    assert.equal(response.status, 200);
    assert.ok(injections > 0, "the request must exercise the poisoned cache write");
    assert.ok(data.session.timeline.some((turn) => String(turn.text).includes("会话详情需要正常显示")));
    const hits = router.sessionCtl.uiDb.querySessions([], { q: "详情", view: "recent", limit: 10 });
    assert.ok(hits.sessions.some((session) => session.id === "hermes:issue94"));
  } finally {
    DatabaseSync.prototype.prepare = originalPrepare;
    router?.close();
    await hub?.close();
    if (server?.listening) {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    }
    rmSync(home, { recursive: true, force: true });
  }
});

test("FTS5 rowids above 2^53 preserve exact mappings through backfill updates deletes and cleanup", () => {
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
  const home = mkdtempSync(path.join(os.tmpdir(), "localmcp-fts64-"));
  const file = path.join(home, "ui-cache.sqlite");
  const now = Date.now();
  const session = (id, title) => ({ id, sessionId: id.split(":")[1], engine: "hermes", title, preview: "", cwd: home, status: "ready", mtimeMs: now, updatedAt: new Date(now).toISOString() });
  const search = (db, q) => {
    const result = db.querySessions([], { q, view: "recent" });
    assert.equal(result.usedFts, true, `query ${q} must use FTS`);
    return result.sessions.some((item) => item.id === "hermes:target");
  };
  let ui = openUiDb(file);
  assert.ok(ui?.cjk2Enabled, "the CJK FTS5 path must be active");
  try {
    ui.upsertSessions([session("hermes:target", "旧文标题"), session("hermes:guard", "保留标题")]);
    ui.saveSessionTurns("hermes:target", { turns: [{ kind: "user", text: "旧词记录" }], sourceMtimeMs: now, sourceSize: 1, parserVer: 1 });
    ui.saveSessionTurns("hermes:guard", { turns: [{ kind: "user", text: "保留记录" }], sourceMtimeMs: now, sourceSize: 1, parserVer: 1 });
    ui.close();
    ui = null;

    let raw = sqliteSafeWrites(new DatabaseSync(file));
    try {
      raw.exec(`
        INSERT INTO sessions_cjk2_fts(sessions_cjk2_fts) VALUES('delete-all');
        INSERT INTO session_turns_cjk2_fts(session_turns_cjk2_fts) VALUES('delete-all');
        DELETE FROM sessions_fts;
        DELETE FROM session_turns_fts;
        DELETE FROM sessions_fts_map;
        DELETE FROM session_turns_fts_map;
        DELETE FROM ui_meta WHERE key = 'cjk2_fts_ver';
      `);
      const sess = raw.prepare("INSERT INTO sessions_fts(rowid,id,title,preview,cwd,project_name,worktree_name,engine) VALUES (?,?,?,?,?,?,?,?)");
      const turns = raw.prepare("INSERT INTO session_turns_fts(rowid,session_id,seq,role,body) VALUES (?,?,?,?,?)");
      const sessMap = raw.prepare("INSERT INTO sessions_fts_map(id,fts_rowid) VALUES (?,?)");
      const turnMap = raw.prepare("INSERT INTO session_turns_fts_map(session_id,seq,fts_rowid) VALUES (?,?,?)");
      for (const [id, sessionRowid, turnRowid, title, body] of [
        ["hermes:target", 9007199254740993n, 9007199254740995n, "旧文标题", "旧词记录"],
        ["hermes:guard", 9007199254741999n, 9007199254742999n, "保留标题", "保留记录"],
      ]) {
        assert.equal(sess.run(sessionRowid, id, title, "", home, "", "", "hermes").lastInsertRowid, sessionRowid);
        assert.equal(turns.run(turnRowid, id, 1, "user", body).lastInsertRowid, turnRowid);
        sessMap.run(id, sessionRowid);
        turnMap.run(id, 1, turnRowid);
      }
    } finally {
      raw.close();
    }

    ui = openUiDb(file);
    assert.equal(ui.cjk2Enabled, true);
    assert.equal(search(ui, "旧文"), true);
    assert.equal(search(ui, "旧词"), true);
    ui.upsertSessions([session("hermes:target", "新文标题")]);
    ui.saveSessionTurns("hermes:target", { turns: [{ kind: "user", text: "新词记录" }], sourceMtimeMs: now + 1000, sourceSize: 2, parserVer: 1 });
    assert.equal(search(ui, "新文"), true);
    assert.equal(search(ui, "新词"), true);
    assert.equal(search(ui, "旧词"), false);
    ui.close();
    ui = null;

    raw = sqliteSafeWrites(new DatabaseSync(file));
    try {
      const sessionIds = raw.prepare("SELECT CAST(m.fts_rowid AS TEXT) AS mapped, CAST(f.rowid AS TEXT) AS actual FROM sessions_fts_map m JOIN sessions_fts f ON f.rowid = m.fts_rowid WHERE m.id = ?").get("hermes:target");
      const turnIds = raw.prepare("SELECT CAST(m.fts_rowid AS TEXT) AS mapped, CAST(f.rowid AS TEXT) AS actual FROM session_turns_fts_map m JOIN session_turns_fts f ON f.rowid = m.fts_rowid WHERE m.session_id = ?").get("hermes:target");
      assert.ok(sessionIds && turnIds, "mapping must join the exact FTS rowid");
      assert.equal(sessionIds.mapped, sessionIds.actual);
      assert.equal(turnIds.mapped, turnIds.actual);
      assert.ok(BigInt(sessionIds.mapped) > BigInt(Number.MAX_SAFE_INTEGER));
      assert.ok(BigInt(turnIds.mapped) > BigInt(Number.MAX_SAFE_INTEGER));
      assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM sessions_cjk2_fts WHERE rowid = 9007199254740993").get().n, 0);
      assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM session_turns_cjk2_fts WHERE rowid = 9007199254740995").get().n, 0);

      const s = raw.prepare("INSERT INTO sessions_fts(rowid,id,title,preview,cwd,project_name,worktree_name,engine) VALUES (?,?,?,?,?,?,?,?)");
      const t = raw.prepare("INSERT INTO session_turns_fts(rowid,session_id,seq,role,body) VALUES (?,?,?,?,?)");
      const sc = raw.prepare("INSERT INTO sessions_cjk2_fts(rowid,cjk2) VALUES (?,?)");
      const tc = raw.prepare("INSERT INTO session_turns_cjk2_fts(rowid,cjk2) VALUES (?,?)");
      for (const [id, rowid] of [["hermes:orphan", 9007199254751001n], ["hermes:guard", 9007199254751003n]]) {
        s.run(rowid, id, "清理标题", "", home, "", "", "hermes");
        t.run(rowid, id, 1, "user", "清理内容");
        sc.run(rowid, extractCjkBigrams("清理标题"));
        tc.run(rowid, extractCjkBigrams("清理内容"));
      }
    } finally {
      raw.close();
    }

    ui = openUiDb(file);
    const pruned = ui.pruneCache({ compact: false });
    assert.ok(pruned.prunedOrphans >= 4, "orphan and duplicate FTS rows must be pruned");
    assert.equal(search(ui, "新词"), true);
    ui.deleteSessions(["hermes:target"]);
    assert.equal(search(ui, "新词"), false);
    ui.close();
    ui = null;
    raw = sqliteSafeWrites(new DatabaseSync(file));
    try {
      for (const table of ["sessions_cjk2_fts", "session_turns_cjk2_fts"]) {
        const count = raw.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE rowid IN (9007199254751001,9007199254751003)`).get();
        assert.equal(count.n, 0, `${table} must not retain high-rowid orphan or duplicate records`);
      }
      raw.prepare("DELETE FROM sessions_fts_map WHERE id = ?").run("hermes:guard");
      raw.prepare("DELETE FROM session_turns_fts_map WHERE session_id = ?").run("hermes:guard");
    } finally {
      raw.close();
    }
    ui = openUiDb(file);
    ui.deleteSessions(["hermes:guard"]);
    ui.close();
    ui = null;
    raw = sqliteSafeWrites(new DatabaseSync(file));
    try {
      assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM sessions_cjk2_fts WHERE rowid = 9007199254741999").get().n, 0);
      assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM session_turns_cjk2_fts WHERE rowid = 9007199254742999").get().n, 0);
    } finally {
      raw.close();
    }
  } finally {
    ui?.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test("extractTurnSearchText strips base64 blobs and skips tool-only turns", () => {
  assert.equal(extractTurnSearchText({ kind: "tool", text: "raw tool stdout" }), "");
  const bigBlob = "A".repeat(120);
  const cleaned = extractTurnSearchText({
    kind: "assistant",
    text: `VOC 差评分析结果如下：data:image/png;base64,${bigBlob} 重点关注包装破损。`,
  });
  assert.ok(cleaned.includes("VOC 差评分析结果如下"));
  assert.ok(cleaned.includes("重点关注包装破损"));
  assert.ok(!cleaned.includes(bigBlob));
});

test("ui-db indexes session turns for full-text search (3+ char trigram and 2-char CJK)", () => {
  const db = openUiDb(":memory:");
  assert.ok(db, "node:sqlite should be available");
  try {
    const now = Date.now();
    db.upsertSessions([
      {
        id: "antigravity:conv-voc-1",
        sessionId: "conv-voc-1",
        engine: "antigravity",
        title: "电商数据分析讨论",
        preview: "好的，已保存最终报告",
        cwd: "C:/work/ecom",
        projectKey: "c:/work/ecom",
        projectPath: "C:/work/ecom",
        projectName: "ecom",
        status: "ready",
        mtimeMs: now,
        updatedAt: new Date(now).toISOString(),
        sourcePath: "C:/tmp/conv-voc-1.jsonl",
        sourceMtimeMs: now,
        sourceSize: 1024,
      },
      {
        id: "codex:conv-other-2",
        sessionId: "conv-other-2",
        engine: "codex",
        title: "Docker 部署排查",
        preview: "nginx 重启完成",
        cwd: "C:/work/infra",
        projectKey: "c:/work/infra",
        projectPath: "C:/work/infra",
        projectName: "infra",
        status: "ready",
        mtimeMs: now - 1000,
        updatedAt: new Date(now - 1000).toISOString(),
        sourcePath: "C:/tmp/conv-other-2.jsonl",
        sourceMtimeMs: now - 1000,
        sourceSize: 512,
      },
    ]);

    assert.equal(db.getUnindexedSessions({ limit: 10, parserVer: 1 }).length, 2);

    db.saveSessionTurns("antigravity:conv-voc-1", {
      turns: [
        { kind: "user", text: "帮我汇总一下上个月亚马逊店铺的 VOC 客户之声和核心差评原因" },
        { kind: "tool", text: "SELECT * FROM reviews_secret_tool_only" },
        { kind: "assistant", text: "已完成 Amazon SP-API 评价聚类，主要差评集中在物流时效和说明书缺失。" },
      ],
      sourceMtimeMs: now,
      sourceSize: 1024,
      parserVer: 1,
    });

    const stats = db.getTurnIndexStats();
    assert.equal(stats.totalSessions, 2);
    assert.equal(stats.indexedSessions, 1);
    assert.equal(stats.totalIndexedTurns, 2);

    // 3+ char keyword only inside middle turn (not in title/preview)
    const vocRes = db.querySessions([], { q: "VOC", view: "recent", limit: 20 });
    assert.equal(vocRes.sessions.length, 1);
    assert.equal(vocRes.sessions[0].id, "antigravity:conv-voc-1");
    assert.equal(vocRes.sessions[0].matchSource, "content");
    assert.equal(vocRes.sessions[0].matchSeq, 1);
    assert.ok(vocRes.sessions[0].matchSnippet.includes("VOC"));

    // 2-char CJK keyword only inside body now uses contentless CJK2 FTS5 inverted index
    const cjkRes = db.querySessions([], { q: "差评", view: "recent", limit: 20 });
    assert.equal(cjkRes.usedFts, true);
    assert.equal(cjkRes.sessions.length, 1);
    assert.equal(cjkRes.sessions[0].id, "antigravity:conv-voc-1");
    assert.equal(cjkRes.sessions[0].matchCount, 2);
    assert.ok(cjkRes.sessions[0].matchSnippet.includes("差评"));

    // Mixed 3+ char ASCII + 2-char CJK query intersects trigram and cjk2 FTS5 indexes
    const mixedRes = db.querySessions([], { q: "VOC 差评", view: "recent", limit: 20 });
    assert.equal(mixedRes.usedFts, true);
    assert.equal(mixedRes.sessions.length, 1);
    assert.equal(mixedRes.sessions[0].id, "antigravity:conv-voc-1");

    // Multi 2-char CJK tokens intersect inside cjk2 FTS5
    const multiCjkRes = db.querySessions([], { q: "差评 物流", view: "recent", limit: 20 });
    assert.equal(multiCjkRes.usedFts, true);
    assert.equal(multiCjkRes.sessions.length, 1);
    assert.equal(multiCjkRes.sessions[0].id, "antigravity:conv-voc-1");

    // 2-char CJK in session title also hits sessions_cjk2_fts
    const titleCjkRes = db.querySessions([], { q: "部署", view: "recent", limit: 20 });
    assert.equal(titleCjkRes.usedFts, true);
    assert.equal(titleCjkRes.sessions.length, 1);
    assert.equal(titleCjkRes.sessions[0].id, "codex:conv-other-2");

    // Tool-only turn text is NOT indexed
    const toolRes = db.querySessions([], { q: "reviews_secret_tool_only", view: "recent", limit: 20 });
    assert.equal(toolRes.sessions.length, 0);

    // Deleting session cleans up both session_turns_fts and session_turns_cjk2_fts
    db.deleteSessions(["antigravity:conv-voc-1"]);
    const afterDel = db.querySessions([], { q: "VOC", view: "recent", limit: 20 });
    assert.equal(afterDel.sessions.length, 0);
    const afterDelCjk2 = db.querySessions([], { q: "差评", view: "recent", limit: 20 });
    assert.equal(afterDelCjk2.sessions.length, 0);
    assert.equal(db.getTurnIndexStats().totalIndexedTurns, 0);
  } finally {
    db.close();
  }
});

test("extractCjkBigrams deduplicates bigrams and skips pure ASCII text", () => {
  assert.equal(extractCjkBigrams("pure english 12345"), "");
  assert.equal(extractCjkBigrams("单"), "");
  const bg = extractCjkBigrams("差评分析与差评排查");
  assert.deepEqual(bg.split(" "), ["差评", "评分", "分析", "析与", "与差", "评排", "排查"]);
});

test("querySessions ranks title > metadata > multi-turn content > single-turn content when searching", () => {
  const db = openUiDb(":memory:");
  assert.ok(db && db.cjk2Enabled, "cjk2 FTS5 index should be enabled");
  try {
    const now = Date.now();
    const makeSession = (id, title, preview, ageMs) => ({
      id,
      sessionId: id.split(":")[1],
      engine: "codex",
      title,
      preview,
      cwd: "C:/work/app",
      projectKey: "c:/work/app",
      projectPath: "C:/work/app",
      projectName: "app",
      status: "ready",
      mtimeMs: now - ageMs,
      updatedAt: new Date(now - ageMs).toISOString(),
      sourcePath: `C:/tmp/${id.replace(":", "-")}.jsonl`,
      sourceMtimeMs: now - ageMs,
      sourceSize: 512,
    });

    db.upsertSessions([
      // Oldest, but exact phrase in title -> Tier 0
      makeSession("codex:s-title-exact", "隧道 排查专项", "已恢复", 40_000),
      // Newer, all tokens in title (non-contiguous) -> Tier 1
      makeSession("codex:s-title-split", "隧道连接自动排查记录", "完成", 30_000),
      // Metadata preview match -> Tier 2
      makeSession("codex:s-meta", "日常巡检", "完成隧道重启", 20_000),
      // Body-only multi-turn match (2 turns) -> Tier 3
      makeSession("codex:s-body-multi", "网络优化讨论", "已收敛", 10_000),
      // Newest, only 1 casual mention in body -> Tier 4
      makeSession("codex:s-body-single", "UI 按钮边距调整", "已对齐", 1_000),
    ]);

    db.saveSessionTurns("codex:s-body-multi", {
      turns: [
        { kind: "user", text: "隧道握手超时怎么定位" },
        { kind: "assistant", text: "建议先查隧道保活与重连日志" },
      ],
      sourceMtimeMs: now - 10_000,
      sourceSize: 512,
      parserVer: 1,
    });
    db.saveSessionTurns("codex:s-body-single", {
      turns: [
        { kind: "user", text: "改完按钮顺便看一眼隧道状态" },
      ],
      sourceMtimeMs: now - 1_000,
      sourceSize: 512,
      parserVer: 1,
    });

    const res = db.querySessions([], { q: "隧道", view: "recent", limit: 20 });
    assert.equal(res.usedFts, true);
    assert.deepEqual(
      res.sessions.map((s) => s.id),
      [
        "codex:s-title-split",
        "codex:s-title-exact",
        "codex:s-meta",
        "codex:s-body-multi",
        "codex:s-body-single",
      ]
    );

    // Multi-token query: Tier 0 exact phrase ("隧道 排查") beats newer Tier 1 split tokens
    const multiTokRes = db.querySessions([], { q: "隧道 排查", view: "recent", limit: 20 });
    assert.equal(multiTokRes.usedFts, true);
    assert.deepEqual(
      multiTokRes.sessions.map((s) => s.id),
      ["codex:s-title-exact", "codex:s-title-split"]
    );
  } finally {
    db.close();
  }
});

test("legacy ui-db without cjk2_fts_ver automatically backfills cjk2 index on reopen and cleans orphans on pruneCache", () => {
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "localmcp-cjk2-mig-"));
  const dbPath = path.join(tmpDir, "ui.sqlite");
  try {
    const db1 = openUiDb(dbPath);
    const now = Date.now();
    db1.upsertSessions([
      {
        id: "codex:legacy-1",
        sessionId: "legacy-1",
        engine: "codex",
        title: "历史权限复盘",
        preview: "ok",
        cwd: tmpDir,
        projectKey: tmpDir.toLowerCase(),
        projectPath: tmpDir,
        projectName: "legacy",
        status: "ready",
        mtimeMs: now,
        updatedAt: new Date(now).toISOString(),
        sourcePath: path.join(tmpDir, "legacy-1.jsonl"),
        sourceMtimeMs: now,
        sourceSize: 256,
      },
    ]);
    db1.saveSessionTurns("codex:legacy-1", {
      turns: [{ kind: "user", text: "这里讨论了灰度打包策略" }],
      sourceMtimeMs: now,
      sourceSize: 256,
      parserVer: 1,
    });
    db1.close();

    // Simulate pre-cjk2 legacy DB state: wipe cjk2 tables and remove cjk2_fts_ver marker
    const raw = new DatabaseSync(dbPath);
    raw.exec("INSERT INTO sessions_cjk2_fts(sessions_cjk2_fts) VALUES('delete-all');");
    raw.exec("INSERT INTO session_turns_cjk2_fts(session_turns_cjk2_fts) VALUES('delete-all');");
    raw.exec("DELETE FROM ui_meta WHERE key = 'cjk2_fts_ver';");
    raw.close();

    // Reopening via openUiDb must auto-backfill both cjk2 tables
    const db2 = openUiDb(dbPath);
    try {
      const titleHit = db2.querySessions([], { q: "权限", view: "recent", limit: 10 });
      assert.equal(titleHit.usedFts, true);
      assert.equal(titleHit.sessions.length, 1);
      const bodyHit = db2.querySessions([], { q: "打包", view: "recent", limit: 10 });
      assert.equal(bodyHit.usedFts, true);
      assert.equal(bodyHit.sessions.length, 1);
      assert.equal(bodyHit.sessions[0].matchSource, "content");

      const pruneRes = db2.pruneCache({ compact: true, forceVacuum: true });
      assert.equal(pruneRes.ftsOptimized, true);
    } finally {
      db2.close();
    }
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("AgentHub.listAgents delegates query to attached sessionSearcher and returns searchMeta", async () => {
  const baseDir = mkdtempSync(path.join(os.tmpdir(), "localmcp-fts-hub-"));
  const hub = new AgentHub({
    baseDir,
    providers: new Map(),
    defaultCwd: process.cwd(),
  });
  try {
    let receivedArgs = null;
    hub.setSessionSearcher((opts) => {
      receivedArgs = opts;
      return {
        sessions: [
          {
            id: "antigravity:c5dfa565-2242-458a-94d3-66466edbb06c",
            sessionId: "c5dfa565-2242-458a-94d3-66466edbb06c",
            engine: "antigravity",
            title: "VOC 历史调研",
            preview: "已汇总 VOC 结论",
            status: "ready",
            updatedAt: new Date().toISOString(),
            matchSnippet: "…汇总上个月 VOC 差评聚类结果…",
            matchSeq: 4,
            matchCount: 3,
            matchSource: "content",
          },
        ],
        totalMatching: 1,
        usedFts: true,
        indexStats: { totalSessions: 25, indexedSessions: 25, totalIndexedTurns: 420 },
      };
    });

    const res = await hub.listAgents({ query: "VOC", engine: "antigravity", limit: 10 });
    assert.equal(res.ok, true);
    assert.deepEqual(receivedArgs, { q: "VOC", engine: "antigravity", project: "", limit: 10 });
    assert.equal(res.discoveredSessions.length, 1);
    assert.equal(res.discoveredSessions[0].matchSnippet, "…汇总上个月 VOC 差评聚类结果…");
    assert.equal(res.discoveredSessions[0].matchSeq, 4);
    assert.equal(res.discoveredSessions[0].matchSource, "content");
    assert.equal(res.searchMeta.query, "VOC");
    assert.equal(res.searchMeta.usedFts, true);
    assert.equal(res.searchMeta.indexedSessions, 25);
  } finally {
    await hub.close?.().catch(() => {});
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test("localmcp-mesh skill docs and mesh.mjs expose session history search", () => {
  const zh = buildMeshSkillFiles("zh");
  const en = buildMeshSkillFiles("en");
  assert.ok(zh["SKILL.md"].includes("全文搜历史会话"));
  assert.ok(zh["SKILL.md"].includes('search "<关键词>"'));
  assert.ok(en["SKILL.md"].includes("search files or session history"));
  assert.ok(en["SKILL.md"].includes('search "<keyword>"'));
  assert.ok(zh["mesh.mjs"].includes('case "search":'));
  assert.ok(zh["mesh.mjs"].includes("flags.query || flags.q"));
});
