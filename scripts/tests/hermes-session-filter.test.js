import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

import { temporary } from "./backend-test-helpers.mjs";
import { loadHermesSessionDetail, scanHermesSessions } from "../../src/ui/sessions/hermes.js";

test("Hermes filters cron before the limit while preserving hidden and archived history", async (t) => {
  const home = await temporary(t);
  const dir = path.join(home, ".hermes");
  await mkdir(dir, { recursive: true });
  const db = new DatabaseSync(path.join(dir, "state.db"));
  // Relevant columns and defaults from Hermes v0.23.5; this is a synthetic subset, not a user database.
  db.exec("CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT NOT NULL, started_at REAL NOT NULL, hidden INTEGER NOT NULL DEFAULT 0, archived INTEGER NOT NULL DEFAULT 0)");
  const insert = db.prepare("INSERT INTO sessions VALUES (?, ?, ?, ?, ?)");
  insert.run("conversation", "telegram", 1, 0, 0);
  insert.run("hidden", "cli", 3, 1, 0);
  insert.run("archived", "cli", 4, 0, 1);
  for (let i = 0; i < 510; i += 1) insert.run(`cron-${i}`, "cron", 100 + i, 0, 0);
  db.close();

  assert.deepEqual(scanHermesSessions(home).map((s) => s.sessionId), ["archived", "hidden", "conversation"]);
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

test("Hermes HTTP and global history use isolated databases", { timeout: 30000 }, async (t) => {
  const root = await temporary(t);
  const home = path.join(root, "home");
  await mkdir(home, { recursive: true });
  const uiDbPath = path.join(root, "ui-cache.sqlite");
  const env = {
    SystemRoot: process.env.SystemRoot || "",
    WINDIR: process.env.WINDIR || "",
    HOME: home,
    USERPROFILE: home,
    APPDATA: path.join(home, "AppData", "Roaming"),
    LOCALAPPDATA: path.join(home, "AppData", "Local"),
    TEMP: home,
    TMP: home,
    PATH: "",
    LOCALMCP_RUNTIME_DIR: root,
    LOCALMCP_UI_DB_PATH: uiDbPath,
    LOCALMCP_INLINE_TURN_INDEXER: "1",
    HERMES_TEST_ROOT: root,
  };
  const fixture = fileURLToPath(new URL("./fixtures/hermes-isolated-http.mjs", import.meta.url));
  const { stdout } = await promisify(execFile)(process.execPath, [fixture], {
    cwd: root, env, timeout: 25000, windowsHide: true,
  });
  assert.match(stdout, /HERMES_ISOLATED_HTTP_OK/);
});
