import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { scanZCodeSessions, loadZCodeSessionDetail } from "../../src/ui/sessions/zcode.js";
import { openUiDb } from "../../src/ui/ui-db.js";

test("ZCode session usage sums completed requests and refreshes without session timestamp changes", (t) => {
  const home = mkdtempSync(path.join(os.tmpdir(), "zcode-usage-"));
  const dir = path.join(home, ".zcode", "cli", "db");
  mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(path.join(dir, "db.sqlite"));
  t.after(() => {
    db.close();
    const root = realpathSync(os.tmpdir());
    const target = realpathSync(home);
    if (path.dirname(target) !== root || !path.basename(target).startsWith("zcode-usage-")) {
      throw new Error("Refusing to remove a path outside the test fixture root");
    }
    rmSync(target, { recursive: true, force: true });
  });
  db.exec(`
    CREATE TABLE session (id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT, title TEXT, time_created INTEGER, time_updated INTEGER, time_deleted INTEGER, time_archived INTEGER, last_outcome TEXT);
    CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, sequence INTEGER, data TEXT);
    CREATE TABLE part (id TEXT PRIMARY KEY, session_id TEXT, message_id TEXT, sequence INTEGER, data TEXT);
    CREATE TABLE model_usage (session_id TEXT, status TEXT, input_tokens INTEGER, output_tokens INTEGER, cache_read_input_tokens INTEGER, cache_creation_input_tokens INTEGER);
    INSERT INTO session VALUES ('s1', NULL, '', 'Session', 1, 1, NULL, NULL, 'done');
    INSERT INTO model_usage VALUES ('s1', 'success', 100, 5, 20, 10), ('s1', 'success', 40, 3, 10, 0), ('s1', 'running', 9000, 9000, 0, 0);
  `);
  const find = () => scanZCodeSessions(home, "", { inboxRoot: "" }).find((s) => s.sessionId === "s1");
  const usage = find().usage;
  assert.equal(usage.inputTokens, 100);
  assert.equal(usage.outputTokens, 8);
  assert.equal(usage.cacheReadTokens, 30);
  assert.equal(usage.cacheCreationTokens, 10);
  assert.equal(usage.totalTokens, 148);
  assert.equal(usage.requestCount, 2);
  assert.equal(usage.cacheHitRate, 30 / 140);
  assert.equal(loadZCodeSessionDetail(home, "s1", null, { inboxRoot: "" }).usage.totalTokens, 148);
  db.exec("INSERT INTO model_usage VALUES ('s1', 'success', 20, 2, 0, 0)");
  assert.equal(find().usage.totalTokens, 170);
  assert.equal(find().usage.requestCount, 3);
});

test("legacy cached totals never enter versioned engine summaries", () => {
  const db = openUiDb(":memory:");
  try {
    const session = (engine) => ({ id: `${engine}:s1`, sessionId: "s1", engine, title: "Session", sourceMtimeMs: 100, usage: { contextTokens: 50, totalTokens: 999 } });
    db.upsertSessions([session("zcode"), session("antigravity")]);
    for (const engine of ["zcode", "antigravity"]) {
      assert.equal(db.getSession(`${engine}:s1`).usage.totalTokens, undefined);
      assert.equal(db.getEngineUsageSummary().get(engine).totalTokensObserved, 0);
    }
    db.upsertSessions([{ ...session("zcode"), usage: { totalTokens: 148, usageVersion: 2 } }]);
    assert.equal(db.getEngineUsageSummary().get("zcode").totalTokensObserved, 148);
    assert.equal(db.getSession("zcode:s1").usage.contextTokens, 50);
    db.upsertSessions([{ ...session("zcode"), usage: undefined }]);
    assert.equal(db.getEngineUsageSummary().get("zcode").totalTokensObserved, 0);
    assert.equal(db.getSession("zcode:s1").usage.contextTokens, 50);
  } finally { db.close(); }
});
