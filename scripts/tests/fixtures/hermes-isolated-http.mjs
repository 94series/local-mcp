import assert from "node:assert/strict";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const real = (target) => {
  const resolved = path.resolve(target);
  try {
    let cur = resolved;
    while (!existsSync(cur) && path.dirname(cur) !== cur) cur = path.dirname(cur);
    return path.join(realpathSync(cur), path.relative(cur, resolved));
  } catch { return resolved; }
};
const root = real(process.env.HERMES_TEST_ROOT || "");
const home = path.join(root, "home");
const uiDb = path.join(root, "ui-cache.sqlite");
assert.ok(process.env.HERMES_TEST_ROOT && root !== path.parse(root).root);
assert.equal(real(process.cwd()), root);
assert.equal(real(process.env.HOME || ""), home);
assert.equal(real(process.env.USERPROFILE || ""), home);
assert.equal(real(os.homedir()), home);
assert.equal(real(process.env.LOCALMCP_RUNTIME_DIR || ""), root);
assert.equal(real(process.env.LOCALMCP_UI_DB_PATH || ""), uiDb);
assert.equal(process.env.PATH, "");

const hermesDir = path.join(home, ".hermes");
mkdirSync(hermesDir, { recursive: true });
const sourceDb = path.join(hermesDir, "state.db");
const db = new DatabaseSync(sourceDb);
try {
  // Synthetic subset of the schema in Hermes v0.23.5, not an exported user database.
  db.exec(`CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT NOT NULL, started_at REAL NOT NULL,
    title TEXT, hidden INTEGER NOT NULL DEFAULT 0, archived INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT NOT NULL, role TEXT NOT NULL,
    content TEXT, timestamp REAL NOT NULL); BEGIN`);
  const insert = db.prepare("INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?)");
  const now = Date.now() / 1000;
  insert.run("normal", "telegram", now - 900, "normal history", 0, 0);
  insert.run("hidden", "cli", now - 800, "hidden history", 1, 0);
  insert.run("archived", "cli", now - 700, "archived history", 0, 1);
  const message = db.prepare("INSERT INTO messages (session_id, role, content, timestamp) VALUES (?, ?, ?, ?)");
  for (const [id, text] of [["normal", "normaluniquebody"], ["hidden", "hiddenuniquebody"], ["archived", "archiveduniquebody"]]) {
    message.run(id, "user", "Question", now - 650);
    message.run(id, "assistant", text, now - 640);
    message.run(id, "assistant", "Closing summary", now - 630);
  }
  for (let i = 0; i < 510; i += 1) insert.run(`cron-${i}`, "cron", now - 600 + i, "scheduled", 0, 0);
  db.exec("COMMIT");
  assert.equal(real(db.prepare("PRAGMA database_list").all()[0].file), real(sourceDb));
} finally {
  db.close();
}

const [{ createRuntimeConfig }, { createAuthService }, { createAuditLogger }, { createAgentHub }, { createUiRouter }] = await Promise.all([
  import("../../../src/core/config.js"), import("../../../src/core/auth.js"), import("../../../src/core/audit.js"),
  import("../../../src/agents/hub.js"), import("../../../src/ui/api.js"),
]);
const config = createRuntimeConfig({ cwd: root, env: { ...process.env, SECRET_KEY: "isolated-hermes-test-secret", CONNECTION_MODE: "local" } });
assert.equal(real(config.state.artifactDir), path.join(root, ".mcp-artifacts"));
assert.equal(real(config.state.auditDir), path.join(root, ".mcp-audit"));
const auth = createAuthService({ config });
const audit = createAuditLogger({ auditDir: config.state.auditDir });
const hub = createAgentHub({ baseDir: config.state.artifactDir, defaultCwd: root, homeDir: home, env: process.env, providers: new Map() });
const router = createUiRouter({ config, auth, audit, agentHub: hub, homeDir: home, dbPath: uiDb,
  imgCacheDir: path.join(root, "images"), attachmentsDir: path.join(root, "attachments"),
  botDataDir: path.join(root, "bots"), sharesDir: path.join(root, "shares"), enableRoomScheduleTimer: false });
assert.equal(real(router.sessionCtl.uiDb.dbPath), real(uiDb));
const server = http.createServer(async (req, res) => {
  try {
    if (!(await router.handle(req, res, new URL(req.url, "http://127.0.0.1")))) res.writeHead(404).end();
  } catch { res.writeHead(500).end(); }
});
try {
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const address = server.address();
  assert.equal(address.address, "127.0.0.1");
  assert.ok(address.port > 0 && address.port !== 35039 && address.port !== 35040);
  const get = async (query) => {
    const response = await fetch(`http://127.0.0.1:${address.port}/api/ui/sessions?${query}`, {
      headers: { "x-secret-key": "isolated-hermes-test-secret" },
    });
    assert.equal(response.status, 200);
    return response.json();
  };
  const listed = await get("view=recent&limit=100");
  for (const id of ["normal", "hidden", "archived"]) assert.ok(listed.sessions.some((s) => s.id === `hermes:${id}`));
  assert.ok(!listed.sessions.some((s) => s.id.startsWith("hermes:cron-")));
  const cronDetail = await get("detail=hermes%3Acron-0");
  assert.equal(cronDetail.session?.id, "hermes:cron-0");

  // Force a disk rescan after direct detail access; do not count a cached list as a sync.
  const rescanned = router.sessionCtl.listSessions({ force: true, view: "recent", limit: 100 });
  for (const id of ["normal", "hidden", "archived"]) {
    assert.ok(rescanned.sessions.some((s) => s.id === `hermes:${id}`));
    assert.ok(router.sessionCtl.uiDb.getSession(`hermes:${id}`));
  }
  assert.ok(!rescanned.sessions.some((s) => s.id.startsWith("hermes:cron-")));
  const listedAgain = await get("view=recent&limit=100");
  assert.ok(!listedAgain.sessions.some((s) => s.id.startsWith("hermes:cron-")));

  // Index synchronously and require persisted turns before checking body-only search hits.
  const indexed = router.sessionCtl.turnIndexer.indexPendingBatch({ maxSessions: 100, maxMs: 20000 });
  assert.equal(indexed.remaining, 0);
  for (const [id, text] of [["normal", "normaluniquebody"], ["hidden", "hiddenuniquebody"], ["archived", "archiveduniquebody"]]) {
    const key = `hermes:${id}`;
    const turns = router.sessionCtl.uiDb.getSessionTurnsPage(key, { limit: 20 });
    assert.ok(turns.timeline.some((item) => item.text?.includes(text)), `Missing indexed turns for ${key}`);
    const hits = router.sessionCtl.searchSessions({ q: text, engine: "hermes", warmIndex: false });
    assert.ok(hits.sessions.some((item) => item.id === key && item.matchSource === "content"), `Missing content search hit for ${key}`);
  }

  // This exercises LocalMCP's own archive overlay, not a mapping of Hermes' archived flag.
  router.sessionCtl.setSessionArchived("hermes:archived", true);
  const archived = await get("view=recent&limit=100&q=archiveduniquebody");
  assert.ok(archived.sessions.some((s) => s.id === "hermes:archived" && s.archived));
  assert.ok(router.sessionCtl.uiDb.getSession("hermes:hidden"));
  console.log("HERMES_ISOLATED_HTTP_OK");
} finally {
  router.close();
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
  await hub.close();
}
