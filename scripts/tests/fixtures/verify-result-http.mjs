import assert from "node:assert/strict";
import http from "node:http";
import os from "node:os";
import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createRuntimeConfig } from "../../../src/core/config.js";
import { createAuthService } from "../../../src/core/auth.js";
import { createAuditLogger } from "../../../src/core/audit.js";
import { createAgentHub, markTaskResultUnverified } from "../../../src/agents/hub.js";
import { createUiRouter } from "../../../src/ui/api.js";

const real = (target) => {
  const resolved = path.resolve(target);
  try {
    let cur = resolved;
    while (!existsSync(cur) && path.dirname(cur) !== cur) cur = path.dirname(cur);
    return path.join(realpathSync(cur), path.relative(cur, resolved));
  } catch { return resolved; }
};
const root = real(process.argv[2] || "");
const dbPath = path.join(root, "ui", "test.sqlite");
assert.equal(real(os.homedir()), root);
assert.equal(real(process.env.USERPROFILE), root);
assert.equal(real(process.env.LOCALMCP_UI_DB_PATH), dbPath);
const config = createRuntimeConfig({ cwd: root, env: { SECRET_KEY: "isolated-test-key", ALLOW_AGENTS: "1", ALLOWED_ROOTS: root } });
const auth = createAuthService({ config });
const audit = createAuditLogger({ auditDir: path.join(root, "audit") });
const hub = createAgentHub({ baseDir: path.join(root, "hub"), homeDir: root, defaultCwd: root, providers: new Map() });
const router = createUiRouter({ config, auth, audit, agentHub: hub, homeDir: root, dbPath, botDataDir: path.join(root, "bot"), enableRoomScheduleTimer: false });
assert.equal(real(router.sessionCtl.uiDb.dbPath), real(dbPath));
const db = new DatabaseSync(dbPath, { readOnly: true });
assert.equal(real(db.prepare("PRAGMA database_list").all().find((row) => row.name === "main").file), real(dbPath));
db.close();
const server = http.createServer((req, res) => {
  const role = String(req.headers["x-test-role"] || "owner");
  const peerContext = role === "owner" ? null : {
    deviceId: "isolated-peer", peerDeviceId: "isolated-peer",
    permission: role === "readonly" ? "readonly" : role === "full" ? "full" : "readwrite",
    localRecord: { contactType: role === "contact" ? "contact" : "device" },
  };
  void router.handle(req, res, new URL(req.url, "http://127.0.0.1"), { peerContext }).catch(() => res.writeHead(500).end());
});
try {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  assert.equal(server.address().address, "127.0.0.1");
  const base = `http://127.0.0.1:${server.address().port}`;
  const createPending = () => {
    const task = hub.store.createTask({ engine: "gemini", sessionId: "isolated-session" });
    markTaskResultUnverified(hub.store, task);
    return task;
  };
  const post = (role, task) => fetch(`${base}/api/ui/sessions/verify-result`, {
    method: "POST", headers: { "content-type": "application/json", "x-test-role": role, ...(role === "owner" ? { "x-secret-key": "isolated-test-key" } : {}) },
    body: JSON.stringify({ id: "gemini:isolated-session", taskId: task.taskId, requestId: hub.store.getTask(task.taskId).inputRequests.result_verification.requestId, resultText: "verified" }),
  });
  for (const role of ["owner", "full", "readwrite"]) {
    const task = createPending();
    const response = await post(role, task);
    assert.equal(response.status, 200, role);
    assert.equal(hub.store.getTask(task.taskId).status, "completed");
  }
  for (const role of ["readonly", "contact"]) {
    const task = createPending();
    const response = await post(role, task);
    assert.equal(response.status, 403, role);
    assert.equal(hub.store.getTask(task.taskId).status, "input_required");
  }
  const revoked = createPending();
  config.state.allowAgents = false;
  assert.equal((await post("owner", revoked)).status, 400);
  assert.equal(hub.store.getTask(revoked.taskId).status, "input_required");
  config.state.allowAgents = true;
  const auditFailure = createPending();
  audit.record = async () => { throw new Error("audit unavailable"); };
  const reported = await post("owner", auditFailure);
  assert.equal(reported.status, 200);
  assert.equal((await reported.json()).auditWarning, true);
  assert.equal(hub.store.getTask(auditFailure.taskId).status, "completed");
} finally {
  await new Promise((resolve) => server.close(resolve));
  router.close();
  hub.close();
}
