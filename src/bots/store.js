import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export const BOT_MEMORY_LIMIT = 8000;

function validId(id) {
  if (typeof id !== "string" || !/^[a-zA-Z0-9_-]{1,100}$/.test(id)) throw new Error("Invalid bot id");
  return id;
}

function readOptional(file) {
  try { return readFileSync(file, "utf8"); } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

function atomicWrite(file, contents) {
  const previous = readOptional(file);
  const fingerprint = (value) => createHash("sha256").update(value).digest("hex");
  if (previous !== null && fingerprint(previous) === fingerprint(contents)) return false;
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, contents, { encoding: "utf8", mode: 0o600, flag: "wx" });
    renameSync(tmp, file);
  } finally {
    try { unlinkSync(tmp); } catch (error) { if (error.code !== "ENOENT") throw error; }
  }
  return true;
}

function deliveryBinding(binding) {
  const allowed = ["memberId", "chainId", "chainStep", "parentSeq", "anchorUri", "senderAlias", "dispatchSource", "preset", "isArbitration", "isBypassArbiter", "startedAt", "deviceId", "isRemote", "contentHash", "intent", "engine", "contextGeneration"];
  const safe = {};
  for (const key of allowed) {
    const value = binding?.[key];
    if (typeof value === "string") safe[key] = value.slice(0, 512);
    else if (typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))) safe[key] = value;
  }
  return safe;
}

function fingerprint(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function assertPermissions(permissions) {
  if (!permissions || typeof permissions !== "object" || Array.isArray(permissions) ||
      Object.keys(permissions).some((key) => key !== "engineModes") ||
      !permissions.engineModes || typeof permissions.engineModes !== "object" || Array.isArray(permissions.engineModes)) {
    throw new Error("Invalid engine permission configuration");
  }
  for (const [engine, mode] of Object.entries(permissions.engineModes)) {
    if (!/^[a-z0-9_-]{1,64}$/.test(engine) || typeof mode !== "string" || !mode.trim() || mode.length > 100) {
      throw new Error("Invalid engine permission mode");
    }
  }
}

function assertEngineSettings({ defaultEngine, defaultModel, defaultEffort }) {
  for (const [name, value, limit] of [["defaultEngine", defaultEngine, 64], ["defaultModel", defaultModel, 200], ["defaultEffort", defaultEffort, 64]]) {
    if (typeof value !== "string" || value.length > limit) throw new Error(`Invalid ${name}`);
  }
}

export function createBotStore({ dataDir, deviceId, now = () => Date.now() }) {
  if (!dataDir || !deviceId) throw new Error("dataDir and deviceId are required");
  const root = path.join(dataDir, "bots");
  mkdirSync(root, { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, "bots.sqlite"));
  db.exec(`PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 3000;
  CREATE TABLE IF NOT EXISTS bot_runtime (
    bot_id TEXT PRIMARY KEY, device_id TEXT NOT NULL DEFAULT '', engine TEXT NOT NULL DEFAULT '',
    session_id TEXT NOT NULL DEFAULT '', pointer_revision INTEGER NOT NULL DEFAULT 0,
    last_interaction INTEGER, state_json TEXT NOT NULL DEFAULT '{}', context_revision INTEGER NOT NULL DEFAULT -1,
    context_generation INTEGER NOT NULL DEFAULT 0, injected_generation INTEGER NOT NULL DEFAULT -1
  );
  CREATE TABLE IF NOT EXISTS bot_switches (
    id INTEGER PRIMARY KEY, bot_id TEXT NOT NULL, device_id TEXT NOT NULL, engine TEXT NOT NULL,
    session_id TEXT NOT NULL, pointer_revision INTEGER NOT NULL, changed_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS bot_deliveries (
    bot_id TEXT NOT NULL, delivery_id TEXT NOT NULL, source_room_id TEXT NOT NULL DEFAULT '',
    sender_identity_id TEXT NOT NULL DEFAULT '', reply_to TEXT NOT NULL DEFAULT '',
    pointer_revision INTEGER NOT NULL, task_id TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'queued',
    binding_json TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (bot_id, delivery_id)
  );
  CREATE TABLE IF NOT EXISTS bot_merge_receipts (
    bot_id TEXT NOT NULL, proposal_id TEXT NOT NULL, target_hash TEXT NOT NULL,
    merged_at INTEGER NOT NULL, PRIMARY KEY (bot_id, proposal_id)
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_bot_deliveries_task ON bot_deliveries(task_id) WHERE task_id != '';
  CREATE UNIQUE INDEX IF NOT EXISTS idx_bot_one_running ON bot_deliveries(bot_id) WHERE status = 'running';`);
  if (!db.prepare("PRAGMA table_info(bot_deliveries)").all().some((column) => column.name === "binding_json")) {
    db.exec("ALTER TABLE bot_deliveries ADD COLUMN binding_json TEXT NOT NULL DEFAULT '{}'");
  }
  if (!db.prepare("PRAGMA table_info(bot_runtime)").all().some((column) => column.name === "context_revision")) {
    db.exec("ALTER TABLE bot_runtime ADD COLUMN context_revision INTEGER NOT NULL DEFAULT -1");
  }
  for (const [column, defaultValue] of [["context_generation", 0], ["injected_generation", -1]]) {
    if (!db.prepare("PRAGMA table_info(bot_runtime)").all().some((item) => item.name === column)) {
      db.exec(`ALTER TABLE bot_runtime ADD COLUMN ${column} INTEGER NOT NULL DEFAULT ${defaultValue}`);
    }
  }
  const dir = (id) => path.join(root, validId(id));
  const file = (id, name) => path.join(dir(id), name);
  const get = (id) => {
    const raw = readOptional(file(id, "bot.json"));
    return raw === null ? null : JSON.parse(raw);
  };
  const requireHome = (bot) => {
    if (!bot) throw new Error("Bot not found");
    if (bot.homeDeviceId !== deviceId) throw new Error("Only the home device can write this bot");
  };
  function withWriteLock(callback) {
    db.exec("BEGIN IMMEDIATE");
    try { const result = callback(); db.exec("COMMIT"); return result; }
    catch (error) { db.exec("ROLLBACK"); throw error; }
  }
  function create({ botId, id = botId || randomUUID(), ownerId = "", name, avatar = "", description = "", homeDeviceId = deviceId, defaultEngine = "", defaultModel = "", defaultEffort = "", defaultDistillEngine = "", permissions = { engineModes: {} }, skills = [], enabled = true, guardrails = {} }) {
    validId(id);
    if (homeDeviceId !== deviceId) throw new Error("Only the home device can create a bot");
    if (get(id)) throw new Error("Bot already exists");
    assertPermissions(permissions);
    assertEngineSettings({ defaultEngine, defaultModel, defaultEffort });
    const bot = { botId: id, ownerId, homeDeviceId, name: String(name || ""), avatar, description, defaultEngine, defaultModel, defaultEffort, defaultDistillEngine, permissions, skills, enabled: Boolean(enabled), guardrails };
    mkdirSync(dir(id));
    atomicWrite(file(id, "bot.json"), `${JSON.stringify(bot, null, 2)}\n`);
    atomicWrite(file(id, "SOUL.md"), "");
    atomicWrite(file(id, "MEMORY.md"), "");
    db.prepare("INSERT INTO bot_runtime (bot_id) VALUES (?)").run(id);
    return bot;
  }
  function writeDocument(id, name, content) {
    return withWriteLock(() => {
      requireHome(get(id));
      if (name !== "SOUL.md" && name !== "MEMORY.md") throw new Error("Invalid bot document");
      const text = String(content ?? "");
      const changed = atomicWrite(file(id, name), name === "MEMORY.md" ? text.slice(0, BOT_MEMORY_LIMIT) : text);
      if (changed) db.prepare("UPDATE bot_runtime SET context_generation = context_generation + 1 WHERE bot_id = ?").run(id);
      return changed;
    });
  }
  function update(id, changes) {
    return withWriteLock(() => {
      const bot = get(id);
      requireHome(bot);
      const allowed = ["name", "avatar", "description", "defaultEngine", "defaultModel", "defaultEffort", "defaultDistillEngine", "permissions", "skills", "enabled", "guardrails"];
      for (const key of Object.keys(changes)) if (!allowed.includes(key)) throw new Error("Unsupported bot field");
      if (Object.hasOwn(changes, "permissions")) assertPermissions(changes.permissions);
      const next = { ...bot, ...changes };
      assertEngineSettings({ defaultEngine: next.defaultEngine === undefined ? "" : next.defaultEngine, defaultModel: next.defaultModel === undefined ? "" : next.defaultModel, defaultEffort: next.defaultEffort === undefined ? "" : next.defaultEffort });
      atomicWrite(file(id, "bot.json"), `${JSON.stringify(next, null, 2)}\n`);
      return next;
    });
  }
  function runtime(id) {
    validId(id);
    const row = db.prepare("SELECT * FROM bot_runtime WHERE bot_id = ?").get(id);
    if (!row) return null;
    return { deviceId: row.device_id, engine: row.engine, sessionId: row.session_id, pointerRevision: row.pointer_revision, contextRevision: row.context_revision, contextGeneration: row.context_generation, injectedGeneration: row.injected_generation, lastInteraction: row.last_interaction, state: JSON.parse(row.state_json) };
  }
  function markContextInjected(id, revision, generation) {
    return withWriteLock(() => {
      requireHome(get(id));
      return db.prepare("UPDATE bot_runtime SET context_revision = ?, injected_generation = ? WHERE bot_id = ? AND pointer_revision = ? AND context_generation = ?").run(revision, generation, id, revision, generation).changes === 1;
    });
  }
  function recordInteraction(id) {
    return withWriteLock(() => {
      requireHome(get(id));
      return db.prepare("UPDATE bot_runtime SET last_interaction = ? WHERE bot_id = ?").run(now(), id).changes === 1;
    });
  }
  function beginDelivery(id, { deliveryId, contentHash, binding = {} }) {
    return withWriteLock(() => {
      requireHome(get(id));
      if (typeof deliveryId !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(deliveryId) || !/^[a-f0-9]{64}$/.test(contentHash)) throw new Error("Invalid delivery identity.");
      const existing = getDelivery(id, deliveryId);
      if (existing) {
        if (JSON.parse(existing.binding_json).contentHash !== contentHash) throw new Error("Delivery id already used for different content.");
        return { inserted: false, delivery: existing };
      }
      if (db.prepare("SELECT 1 FROM bot_deliveries WHERE bot_id = ? AND status IN ('running', 'queued')").get(id)) throw new Error("Bot is busy; retry after its current delivery.");
      const revision = runtime(id)?.pointerRevision;
      const timestamp = now();
      db.prepare("INSERT INTO bot_deliveries (bot_id, delivery_id, pointer_revision, binding_json, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'running', ?, ?)")
        .run(id, deliveryId, revision, JSON.stringify(deliveryBinding({ ...binding, contentHash })), timestamp, timestamp);
      return { inserted: true, delivery: getDelivery(id, deliveryId) };
    });
  }
  function completeDeliveryByTask(taskId, status = "completed") {
    if (!["completed", "failed", "cancelled"].includes(status)) throw new Error("Invalid terminal status");
    const row = db.prepare("SELECT bot_id, delivery_id FROM bot_deliveries WHERE task_id = ? AND status = 'running'").get(taskId);
    if (!row) return false;
    return withWriteLock(() => {
      requireHome(get(row.bot_id));
      return db.prepare("UPDATE bot_deliveries SET status = ?, updated_at = ? WHERE bot_id = ? AND delivery_id = ? AND status = 'running' AND task_id = ?")
        .run(status, now(), row.bot_id, row.delivery_id, taskId).changes === 1;
    });
  }
  function bindCreatedTask(task) {
    if (!task?.taskId || !task?.sessionId || !task?.engine) return null;
    const row = db.prepare("SELECT * FROM bot_deliveries WHERE task_id = ?").get(String(task.taskId));
    if (!row) return null;
    const meta = JSON.parse(row.binding_json);
    if (meta.intent !== "create" || task.engine !== meta.engine) return null;
    const bot = get(row.bot_id);
    requireHome(bot);
    const current = runtime(row.bot_id);
    if (!current || current.sessionId || current.pointerRevision !== row.pointer_revision) return null;
    const next = switchPointer(row.bot_id, { deviceId: bot.homeDeviceId, engine: task.engine, sessionId: task.sessionId }, row.pointer_revision);
    markContextInjected(row.bot_id, next.pointerRevision, meta.contextGeneration);
    return next;
  }
  function switchPointer(id, pointer, expectedRevision, { requireIdle = false } = {}) {
    requireHome(get(id));
    const current = runtime(id);
    if (!current || !Number.isInteger(expectedRevision) || current.pointerRevision !== expectedRevision) throw new Error("Stale pointer revision");
    const { deviceId: target, engine, sessionId } = pointer || {};
    if (![target, engine, sessionId].every((x) => typeof x === "string" && x.trim())) throw new Error("Incomplete pointer");
    db.exec("BEGIN IMMEDIATE");
    try {
      requireHome(get(id));
      if (requireIdle && db.prepare("SELECT 1 FROM bot_deliveries WHERE bot_id = ? AND status IN ('queued', 'running')").get(id)) throw new Error("Bot has an active delivery.");
      const result = db.prepare("UPDATE bot_runtime SET device_id = ?, engine = ?, session_id = ?, pointer_revision = pointer_revision + 1 WHERE bot_id = ? AND pointer_revision = ?").run(target, engine, sessionId, id, expectedRevision);
      if (result.changes !== 1) throw new Error("Stale pointer revision");
      db.prepare("INSERT INTO bot_switches (bot_id, device_id, engine, session_id, pointer_revision, changed_at) VALUES (?, ?, ?, ?, ?, ?)").run(id, target, engine, sessionId, expectedRevision + 1, now());
      db.exec("COMMIT");
    } catch (error) { db.exec("ROLLBACK"); throw error; }
    return runtime(id);
  }
  function enqueueDelivery(id, { deliveryId, sourceRoomId = "", senderIdentityId = "", replyTo = "", binding = {} }) {
    return withWriteLock(() => {
      requireHome(get(id));
      if (typeof deliveryId !== "string" || !deliveryId.trim()) throw new Error("deliveryId is required");
      const revision = runtime(id)?.pointerRevision;
      const timestamp = now();
      const result = db.prepare("INSERT OR IGNORE INTO bot_deliveries (bot_id, delivery_id, source_room_id, sender_identity_id, reply_to, pointer_revision, binding_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(id, deliveryId, sourceRoomId, senderIdentityId, replyTo, revision, JSON.stringify(deliveryBinding(binding)), timestamp, timestamp);
      return { inserted: result.changes === 1, delivery: getDelivery(id, deliveryId) };
    });
  }
  function getDelivery(id, deliveryId) {
    validId(id);
    return db.prepare("SELECT * FROM bot_deliveries WHERE bot_id = ? AND delivery_id = ?").get(id, deliveryId) || null;
  }
  function claimDelivery(id, deliveryId, taskId) {
    return withWriteLock(() => {
      requireHome(get(id));
      if (!taskId) throw new Error("taskId is required");
      const revision = runtime(id)?.pointerRevision;
      const result = db.prepare("UPDATE bot_deliveries SET status = 'running', task_id = ?, pointer_revision = ?, updated_at = ? WHERE bot_id = ? AND delivery_id = ? AND status = 'queued'").run(taskId, revision, now(), id, deliveryId);
      return result.changes === 1;
    });
  }
  function reserveNextDelivery(id) {
    requireHome(get(id));
    db.exec("BEGIN IMMEDIATE");
    try {
      requireHome(get(id));
      const busy = db.prepare("SELECT 1 FROM bot_deliveries WHERE bot_id = ? AND status = 'running'").get(id);
      const next = busy ? null : db.prepare("SELECT delivery_id FROM bot_deliveries WHERE bot_id = ? AND status = 'queued' ORDER BY created_at, rowid LIMIT 1").get(id);
      if (!next) { db.exec("COMMIT"); return null; }
      const revision = runtime(id)?.pointerRevision;
      db.prepare("UPDATE bot_deliveries SET status = 'running', pointer_revision = ?, updated_at = ? WHERE bot_id = ? AND delivery_id = ? AND status = 'queued'")
        .run(revision, now(), id, next.delivery_id);
      db.exec("COMMIT");
      return getDelivery(id, next.delivery_id);
    } catch (error) { db.exec("ROLLBACK"); throw error; }
  }
  function attachDeliveryTask(id, deliveryId, taskId) {
    return withWriteLock(() => {
      requireHome(get(id));
      if (typeof taskId !== "string" || !taskId.trim()) throw new Error("taskId is required");
      return db.prepare("UPDATE bot_deliveries SET task_id = ?, updated_at = ? WHERE bot_id = ? AND delivery_id = ? AND status = 'running' AND task_id = ''").run(taskId, now(), id, deliveryId).changes === 1;
    });
  }
  function completeDelivery(id, deliveryId) {
    return withWriteLock(() => {
      requireHome(get(id));
      const result = db.prepare("UPDATE bot_deliveries SET status = 'completed', updated_at = ? WHERE bot_id = ? AND delivery_id = ? AND status = 'running'").run(now(), id, deliveryId);
      return result.changes === 1;
    });
  }
  function failUnsentDelivery(id, deliveryId) {
    return withWriteLock(() => {
      requireHome(get(id));
      return db.prepare("UPDATE bot_deliveries SET status = 'failed', updated_at = ? WHERE bot_id = ? AND delivery_id = ? AND status = 'running' AND task_id = ''").run(now(), id, deliveryId).changes === 1;
    });
  }
  function migrateHomeDevice(id, newDeviceId) {
    return withWriteLock(() => {
      const bot = get(id);
      requireHome(bot);
      if (typeof newDeviceId !== "string" || !newDeviceId.trim()) throw new Error("New device id is required");
      if (db.prepare("SELECT 1 FROM bot_deliveries WHERE bot_id = ? AND status IN ('queued', 'running')").get(id)) throw new Error("Cannot migrate a bot with pending deliveries");
      const next = { ...bot, homeDeviceId: newDeviceId };
      atomicWrite(file(id, "bot.json"), `${JSON.stringify(next, null, 2)}\n`);
      return next;
    });
  }
  // Transport callers must authenticate that snapshots and proposals come from an owned device.
  function cacheSnapshot({ bot, soul = "", memory = "" }) {
    const id = validId(bot?.botId);
    if (!bot.homeDeviceId || bot.homeDeviceId === deviceId) throw new Error("Only a remote home snapshot can be cached");
    const current = get(id);
    if (current && current.homeDeviceId === deviceId) throw new Error("Cannot replace the home copy with a snapshot");
    if (current && current.homeDeviceId !== bot.homeDeviceId) throw new Error("Home migration requires explicit verification");
    const allowed = ["botId", "ownerId", "homeDeviceId", "name", "avatar", "description", "defaultEngine", "defaultModel", "defaultEffort", "defaultDistillEngine", "permissions", "skills", "enabled", "guardrails"];
    const sanitized = Object.fromEntries(allowed.filter((key) => Object.hasOwn(bot, key)).map((key) => [key, bot[key]]));
    mkdirSync(dir(id), { recursive: true });
    atomicWrite(file(id, "bot.json"), `${JSON.stringify(sanitized, null, 2)}\n`);
    atomicWrite(file(id, "SOUL.md"), String(soul));
    atomicWrite(file(id, "MEMORY.md"), String(memory).slice(0, BOT_MEMORY_LIMIT));
  }
  function queueMemoryProposal(id, memory) {
    const bot = get(id);
    if (!bot || bot.homeDeviceId === deviceId) throw new Error("Only a non-home device can queue a proposal");
    const base = readOptional(file(id, "MEMORY.md")) || "";
    const proposal = { id: randomUUID(), botId: id, deviceId, baseHash: fingerprint(base), memory: String(memory).slice(0, BOT_MEMORY_LIMIT) };
    const pendingDir = path.join(dataDir, "bot-pending", validId(id));
    mkdirSync(pendingDir, { recursive: true });
    atomicWrite(path.join(pendingDir, `${proposal.id}.json`), `${JSON.stringify(proposal)}\n`);
    return proposal;
  }
  function listMemoryProposals(id) {
    const pendingDir = path.join(dataDir, "bot-pending", validId(id));
    try { return readdirSync(pendingDir).filter((name) => /^[0-9a-f-]{36}\.json$/i.test(name)).map((name) => JSON.parse(readFileSync(path.join(pendingDir, name), "utf8"))); }
    catch (error) { if (error.code === "ENOENT") return []; throw error; }
  }
  function mergeMemoryProposal(proposal) {
    const id = validId(proposal?.botId);
    requireHome(get(id));
    if (!/^[0-9a-f-]{36}$/i.test(String(proposal.id || "")) || !/^[0-9a-f]{64}$/.test(String(proposal.baseHash || "")) || typeof proposal.memory !== "string" || proposal.memory.length > BOT_MEMORY_LIMIT) throw new Error("Invalid memory proposal");
    const targetHash = fingerprint(proposal.memory);
    db.exec("BEGIN IMMEDIATE");
    try {
      requireHome(get(id));
      const receipt = db.prepare("SELECT target_hash FROM bot_merge_receipts WHERE bot_id = ? AND proposal_id = ?").get(id, proposal.id);
      if (receipt) {
        if (receipt.target_hash !== targetHash) throw new Error("Proposal id was reused");
        db.exec("COMMIT");
        return { merged: false, duplicate: true };
      }
      const current = readOptional(file(id, "MEMORY.md")) || "";
      const currentHash = fingerprint(current);
      if (currentHash !== proposal.baseHash && currentHash !== targetHash) throw new Error("Memory proposal conflict");
      if (currentHash !== targetHash) {
        atomicWrite(file(id, "MEMORY.md"), proposal.memory);
        db.prepare("UPDATE bot_runtime SET context_generation = context_generation + 1 WHERE bot_id = ?").run(id);
      }
      db.prepare("INSERT INTO bot_merge_receipts (bot_id, proposal_id, target_hash, merged_at) VALUES (?, ?, ?, ?)").run(id, proposal.id, targetHash, now());
      db.exec("COMMIT");
      return { merged: true, duplicate: false };
    } catch (error) { db.exec("ROLLBACK"); throw error; }
  }
  return {
    create, get, update, writeDocument, migrateHomeDevice, cacheSnapshot, queueMemoryProposal, listMemoryProposals, mergeMemoryProposal, runtime, switchPointer, markContextInjected, recordInteraction, beginDelivery, bindCreatedTask, completeDeliveryByTask, enqueueDelivery, getDelivery, claimDelivery, reserveNextDelivery, attachDeliveryTask, completeDelivery, failUnsentDelivery,
    listOpenDeliveries(id) { validId(id); return db.prepare("SELECT * FROM bot_deliveries WHERE bot_id = ? AND status IN ('queued', 'running') ORDER BY created_at, rowid").all(id); },
    readDocument(id, name) {
      if (name !== "SOUL.md" && name !== "MEMORY.md") throw new Error("Invalid bot document");
      if (!get(id)) throw new Error("Bot not found");
      const content = readOptional(file(id, name)) || "";
      return name === "MEMORY.md" ? content.slice(0, BOT_MEMORY_LIMIT) : content;
    },
    list() { return readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => get(entry.name)).filter(Boolean); },
    pointerHistory(id) { validId(id); return db.prepare("SELECT device_id, engine, session_id, pointer_revision, changed_at FROM bot_switches WHERE bot_id = ? ORDER BY id").all(id).map((row) => ({ pointer: { deviceId: row.device_id, engine: row.engine, sessionId: row.session_id }, pointerRevision: row.pointer_revision, changedAt: row.changed_at })); },
    close() { db.close(); },
  };
}
