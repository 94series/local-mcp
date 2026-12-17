import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { AgentHub } from "../../src/agents/hub.js";
import { buildMeshSkillFiles } from "../../src/core/mesh.js";
import { extractCjkBigrams, extractTurnSearchText, openUiDb } from "../../src/ui/ui-db.js";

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
