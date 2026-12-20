import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import { temporary } from "./backend-test-helpers.mjs";
import { loadHermesSessionDetail, scanHermesSessions } from "../../src/ui/sessions/hermes.js";

test("Hermes filters cron and hidden sessions before limiting results", async (t) => {
  const home = await temporary(t);
  const dir = path.join(home, ".hermes");
  await mkdir(dir, { recursive: true });
  const db = new DatabaseSync(path.join(dir, "state.db"));
  db.exec("CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT, started_at REAL, hidden INTEGER, archived INTEGER)");
  const insert = db.prepare("INSERT INTO sessions VALUES (?, ?, ?, ?, ?)");
  insert.run("conversation", "telegram", 1, 0, 0);
  insert.run("no-source", null, 2, null, null);
  insert.run("hidden", "cli", 3, 1, 0);
  insert.run("archived", "cli", 4, 0, 1);
  for (let i = 0; i < 510; i += 1) insert.run(`cron-${i}`, "cron", 100 + i, 0, 0);
  db.close();

  assert.deepEqual(scanHermesSessions(home).map((s) => s.sessionId), ["no-source", "conversation"]);
  assert.equal(loadHermesSessionDetail(home, "cron-0")?.sessionId, "cron-0");
});

test("Hermes accepts older schemas without optional filtering columns", async (t) => {
  const home = await temporary(t);
  const dir = path.join(home, ".hermes");
  await mkdir(dir, { recursive: true });
  const db = new DatabaseSync(path.join(dir, "state.db"));
  db.exec("CREATE TABLE sessions (id TEXT PRIMARY KEY, started_at REAL); INSERT INTO sessions VALUES ('legacy', 1)");
  db.close();
  assert.equal(scanHermesSessions(home)[0]?.sessionId, "legacy");
});
