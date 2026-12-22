import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { normalizeBotAvatar } from "./avatar.js";
import {
  BOT_MEMORY_SEED,
  buildStarterSoulMarkdown,
  buildTemplateAutomations,
  buildTemplateSoulMarkdown,
  getBotTemplate,
} from "./templates.js";
import { createBotFolderStore } from "./folders.js";
import { createBotWorkerRegistry } from "./workers.js";
import { createBotConnectorStore } from "./connectors.js";
import { normalizeBotMcpServers } from "./cli-inject.js";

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

function assertEngineSettings({ defaultEngine, defaultModel, defaultEffort, defaultCwd = "" }) {
  for (const [name, value, limit] of [["defaultEngine", defaultEngine, 64], ["defaultModel", defaultModel, 200], ["defaultEffort", defaultEffort, 64], ["defaultCwd", defaultCwd, 1024]]) {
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
  CREATE TABLE IF NOT EXISTS bot_shares (
    share_id TEXT PRIMARY KEY, bot_id TEXT NOT NULL, token_digest TEXT NOT NULL UNIQUE,
    scope TEXT NOT NULL, expires_at INTEGER NOT NULL, revoked_at INTEGER, created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS bot_private_sessions (
    bot_id TEXT NOT NULL, engine TEXT NOT NULL, session_id TEXT NOT NULL,
    created_at INTEGER NOT NULL, PRIMARY KEY (bot_id, engine, session_id)
  );
  CREATE TABLE IF NOT EXISTS bot_private_pending (
    id TEXT PRIMARY KEY, bot_id TEXT NOT NULL, created_at INTEGER NOT NULL, task_id TEXT NOT NULL DEFAULT ''
  );
  CREATE TABLE IF NOT EXISTS bot_create_requests (
    request_id TEXT PRIMARY KEY, bot_id TEXT NOT NULL, config_hash TEXT NOT NULL, created_at INTEGER NOT NULL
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
  if (!db.prepare("PRAGMA table_info(bot_private_pending)").all().some((column) => column.name === "task_id")) db.exec("ALTER TABLE bot_private_pending ADD COLUMN task_id TEXT NOT NULL DEFAULT ''");
  const dir = (id) => path.join(root, validId(id));
  const folders = createBotFolderStore({ dataDir, now });
  const workers = createBotWorkerRegistry({ db, dataDir, now });
  const connectors = createBotConnectorStore({ dataDir, now });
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
  function sanitizeAutomations(list) {
    if (!Array.isArray(list)) throw new Error("Invalid automations list");
    if (list.length > 100) throw new Error("Too many automations");
    return list.map((item, idx) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("Invalid automation entry");
      const kind = item.kind === "event" ? "event" : item.kind === "schedule" ? "schedule" : "";
      if (!kind) throw new Error("Invalid automation kind");
      const id = typeof item.id === "string" && /^[a-zA-Z0-9_:.-]{1,128}$/.test(item.id) ? item.id : `${kind}:${idx + 1}`;
      const name = String(item.name || "").trim().slice(0, 200);
      const prompt = String(item.prompt || "").slice(0, 16000);
      const base = {
        id,
        kind,
        name: name || id,
        prompt,
        enabled: Boolean(item.enabled),
      };
      if (kind === "schedule") {
        base.cron = String(item.cron || item.rrule || "").trim().slice(0, 120);
        base.when = String(item.when || "").trim().slice(0, 120);
      } else {
        base.source = String(item.source || "").trim().slice(0, 64);
        base.event = String(item.event || "").trim().slice(0, 64);
      }
      if (item.sourceTemplateId) base.sourceTemplateId = String(item.sourceTemplateId).trim().slice(0, 80);
      if (item.sourceApp) base.sourceApp = String(item.sourceApp).trim().slice(0, 64);
      if (item.lastRunAt) base.lastRunAt = Number(item.lastRunAt) || 0;
      if (item.lastStatus) base.lastStatus = String(item.lastStatus).trim().slice(0, 40);
      return base;
    });
  }
  function create({ botId, id = botId || randomUUID(), ownerId = "", name, avatar = "", description = "", purpose = "", templateId = "", folderId = "", sortOrder = null, firstRun = null, importedFrom = null, homeDeviceId = deviceId, defaultEngine = "", defaultModel = "", defaultEffort = "", defaultCwd = "", defaultDistillEngine = "", permissions = { engineModes: {} }, skills = [], mcpServers = [], enabled = true, guardrails = {}, runtimeKind = "local", requestId = "", configHash = "", source = "" }) {
    validId(id);
    if (homeDeviceId !== deviceId) throw new Error("Only the home device can create a bot");
    if (get(id)) throw new Error("Bot already exists");
    assertPermissions(permissions);
    assertEngineSettings({ defaultEngine, defaultModel, defaultEffort, defaultCwd });
    if (!["local", "external"].includes(runtimeKind)) throw new Error("Invalid bot runtime");
    const cleanPurpose = String(purpose || description || "").trim().slice(0, 500);
    const tpl = templateId ? getBotTemplate(templateId) : null;
    if (templateId && !tpl) throw new Error("Unknown bot template");
    const cleanFolderId = typeof folderId === "string" ? folderId.trim().slice(0, 100) : "";
    const cleanSortOrder = Number.isFinite(sortOrder) ? Math.trunc(sortOrder) : null;
    const cleanFirstRun = firstRun === null ? runtimeKind === "local" : Boolean(firstRun);
    const cleanImportedFrom = importedFrom && typeof importedFrom === "object" && !Array.isArray(importedFrom) ? {
      app: String(importedFrom.app || "").trim().slice(0, 40),
      path: String(importedFrom.path || "").trim().slice(0, 1024),
      ...(importedFrom.agent ? { agent: String(importedFrom.agent).trim().slice(0, 200) } : {}),
      ...(importedFrom.name ? { name: String(importedFrom.name).trim().slice(0, 200) } : {}),
    } : null;
    const cleanSource = String(source || "").trim();
    if (cleanSource && (cleanSource.length > 64 || /[\x00-\x1f\x7f]/.test(cleanSource))) throw new Error("Invalid bot source");
    if (requestId) {
      if (typeof requestId !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(requestId) || !/^[a-f0-9]{64}$/.test(String(configHash || ""))) {
        throw new Error("Invalid bot request identity");
      }
      const existingReq = db.prepare("SELECT bot_id, config_hash FROM bot_create_requests WHERE request_id = ?").get(requestId);
      if (existingReq) {
        if (existingReq.config_hash !== configHash) throw new Error("Bot request id conflict");
        const existingBot = get(existingReq.bot_id);
        if (existingBot) return existingBot;
      }
    }
    const safeAvatar = normalizeBotAvatar(avatar || (tpl ? tpl.avatar : ""));
    const createdAt = now();
    const mergedSkills = Array.isArray(skills) && skills.length ? skills : (tpl?.skills ? [...tpl.skills] : []);
    const cleanMcpServers = normalizeBotMcpServers(mcpServers);
    const bot = {
      botId: id,
      ownerId,
      homeDeviceId,
      name: String(name || ""),
      avatar: safeAvatar,
      description: description || cleanPurpose,
      ...(cleanPurpose ? { purpose: cleanPurpose } : {}),
      ...(tpl ? { templateId: tpl.id } : {}),
      ...(cleanFolderId ? { folderId: cleanFolderId } : {}),
      ...(cleanSortOrder !== null ? { sortOrder: cleanSortOrder } : {}),
      ...(cleanFirstRun ? { firstRun: true } : {}),
      ...(cleanImportedFrom ? { importedFrom: cleanImportedFrom } : {}),
      defaultEngine,
      defaultModel,
      defaultEffort,
      defaultCwd,
      defaultDistillEngine,
      permissions,
      skills: mergedSkills,
      ...(cleanMcpServers.length ? { mcpServers: cleanMcpServers } : {}),
      enabled: Boolean(enabled),
      guardrails,
      createdAt,
      updatedAt: createdAt,
      ...(runtimeKind === "external" ? { runtimeKind } : {}),
      ...(cleanSource ? { source: cleanSource } : {}),
    };
    mkdirSync(dir(id));
    mkdirSync(path.join(dir(id), "memory"), { recursive: true });
    atomicWrite(file(id, "bot.json"), `${JSON.stringify(bot, null, 2)}\n`);
    const seedSoul = tpl ? buildTemplateSoulMarkdown(tpl, bot.name) : (cleanPurpose ? buildStarterSoulMarkdown(bot.name, cleanPurpose) : "");
    atomicWrite(file(id, "SOUL.md"), seedSoul);
    atomicWrite(file(id, "MEMORY.md"), tpl ? BOT_MEMORY_SEED : "");
    atomicWrite(file(id, "CLAUDE.md"), "@AGENTS.md\n");
    const seedAutomations = tpl ? buildTemplateAutomations(tpl).map((item) => ({ ...item, enabled: false })) : [];
    atomicWrite(file(id, "automations.json"), `${JSON.stringify(seedAutomations, null, 2)}\n`);
    db.prepare("INSERT INTO bot_runtime (bot_id) VALUES (?)").run(id);
    if (requestId) {
      db.prepare("INSERT OR IGNORE INTO bot_create_requests (request_id, bot_id, config_hash, created_at) VALUES (?, ?, ?, ?)").run(requestId, id, configHash, createdAt);
    }
    return bot;
  }
  function findByRequestId(requestId, configHash = "") {
    if (typeof requestId !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(requestId)) return null;
    const row = db.prepare("SELECT bot_id, config_hash FROM bot_create_requests WHERE request_id = ?").get(requestId);
    if (!row) return null;
    if (configHash && row.config_hash !== configHash) throw new Error("Bot request id conflict");
    return get(row.bot_id);
  }
  function writeDocument(id, name, content) {
    return withWriteLock(() => {
      requireHome(get(id));
      if (!["SOUL.md", "MEMORY.md", "AGENTS.md"].includes(name)) throw new Error("Invalid bot document");
      const text = String(content ?? "");
      const changed = atomicWrite(file(id, name), name === "MEMORY.md" ? text.slice(0, BOT_MEMORY_LIMIT) : text);
      if (changed) db.prepare("UPDATE bot_runtime SET context_generation = context_generation + 1 WHERE bot_id = ?").run(id);
      return changed;
    });
  }
  function compareAndSetMemory(id, expected, content, { expectedEngine = "", requireAutoMemory = false } = {}) {
    return withWriteLock(() => {
      const bot = get(id);
      requireHome(bot);
      if ((expectedEngine && bot.defaultDistillEngine !== expectedEngine) || (requireAutoMemory && !bot.guardrails?.autoMemoryEnabled)) return false;
      if (typeof expected !== "string" || typeof content !== "string") throw new Error("Invalid memory content");
      if ((readOptional(file(id, "MEMORY.md")) || "") !== expected) return false;
      const changed = atomicWrite(file(id, "MEMORY.md"), content.slice(0, BOT_MEMORY_LIMIT));
      if (changed) db.prepare("UPDATE bot_runtime SET context_generation = context_generation + 1 WHERE bot_id = ?").run(id);
      return true;
    });
  }
  function update(id, changes) {
    return withWriteLock(() => {
      const bot = get(id);
      requireHome(bot);
      const allowed = ["name", "avatar", "description", "purpose", "folderId", "sortOrder", "firstRun", "importedFrom", "defaultEngine", "defaultModel", "defaultEffort", "defaultCwd", "defaultDistillEngine", "permissions", "skills", "mcpServers", "enabled", "guardrails"];
      for (const key of Object.keys(changes)) if (!allowed.includes(key)) throw new Error("Unsupported bot field");
      if (Object.hasOwn(changes, "permissions")) assertPermissions(changes.permissions);
      const nextChanges = Object.hasOwn(changes, "avatar") ? { ...changes, avatar: normalizeBotAvatar(changes.avatar) } : { ...changes };
      if (Object.hasOwn(nextChanges, "purpose")) nextChanges.purpose = String(nextChanges.purpose || "").trim().slice(0, 500);
      if (Object.hasOwn(nextChanges, "folderId")) nextChanges.folderId = String(nextChanges.folderId || "").trim().slice(0, 100);
      if (Object.hasOwn(nextChanges, "sortOrder")) nextChanges.sortOrder = nextChanges.sortOrder === null ? null : Math.trunc(Number(nextChanges.sortOrder) || 0);
      if (Object.hasOwn(nextChanges, "firstRun")) nextChanges.firstRun = Boolean(nextChanges.firstRun);
      if (Object.hasOwn(nextChanges, "mcpServers")) nextChanges.mcpServers = normalizeBotMcpServers(nextChanges.mcpServers);
      const next = { ...bot, ...nextChanges, updatedAt: now() };
      assertEngineSettings({ defaultEngine: next.defaultEngine === undefined ? "" : next.defaultEngine, defaultModel: next.defaultModel === undefined ? "" : next.defaultModel, defaultEffort: next.defaultEffort === undefined ? "" : next.defaultEffort, defaultCwd: next.defaultCwd === undefined ? "" : next.defaultCwd });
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
  function recordMemoryStatus(id, status, { privacyPending } = {}) {
    if (!["running", "completed", "failed", "unavailable", "memory_changed", "settings_changed"].includes(status)) throw new Error("Invalid memory status");
    return withWriteLock(() => {
      requireHome(get(id));
      const current = runtime(id);
      if (!current) throw new Error("Bot runtime not found");
      const previous = current.state.memoryDistill || {};
      const state = { ...current.state, memoryDistill: { ...previous, status, updatedAt: now(), ...(privacyPending === undefined ? {} : { privacyPending: Boolean(privacyPending) }) } };
      db.prepare("UPDATE bot_runtime SET state_json = ? WHERE bot_id = ?").run(JSON.stringify(state), id);
      return state.memoryDistill;
    });
  }
  function beginPrivateMemory(id) {
    return withWriteLock(() => {
      requireHome(get(id));
      const pendingId = randomUUID();
      db.prepare("INSERT INTO bot_private_pending (id, bot_id, created_at) VALUES (?, ?, ?)").run(pendingId, id, now());
      const current = runtime(id);
      const state = { ...current.state, memoryDistill: { ...(current.state.memoryDistill || {}), privacyPending: true } };
      db.prepare("UPDATE bot_runtime SET state_json = ? WHERE bot_id = ?").run(JSON.stringify(state), id);
      return pendingId;
    });
  }
  function recordPrivateSession(id, engine, sessionId, pendingId = "") {
    return withWriteLock(() => {
      requireHome(get(id));
      if (typeof engine !== "string" || !engine.trim() || typeof sessionId !== "string" || !sessionId.trim()) throw new Error("Invalid private session");
      db.prepare("INSERT OR IGNORE INTO bot_private_sessions (bot_id, engine, session_id, created_at) VALUES (?, ?, ?, ?)").run(id, engine, sessionId, now());
      if (pendingId) db.prepare("DELETE FROM bot_private_pending WHERE id = ? AND bot_id = ?").run(pendingId, id);
      const current = runtime(id);
      const privacyPending = Boolean(db.prepare("SELECT 1 FROM bot_private_pending WHERE bot_id = ? LIMIT 1").get(id));
      const state = { ...current.state, memoryDistill: { ...(current.state.memoryDistill || {}), privacyPending } };
      db.prepare("UPDATE bot_runtime SET state_json = ? WHERE bot_id = ?").run(JSON.stringify(state), id);
    });
  }
  function attachPrivateTask(id, pendingId, taskId) {
    return withWriteLock(() => {
      requireHome(get(id));
      if (!taskId) throw new Error("Private task id is required");
      const result = db.prepare("UPDATE bot_private_pending SET task_id = ? WHERE id = ? AND bot_id = ? AND task_id = ''").run(String(taskId), pendingId, id);
      if (result.changes === 1) return true;
      return db.prepare("SELECT 1 FROM bot_private_pending WHERE id = ? AND bot_id = ? AND task_id = ?").get(pendingId, id, String(taskId)) !== undefined;
    });
  }
  function resolvePrivateTask(task) {
    if (!task?.taskId || task.engine !== "codex") return false;
    let rows = db.prepare("SELECT id, bot_id FROM bot_private_pending WHERE task_id = ?").all(String(task.taskId));
    const match = String(task.fromAgent || "").match(/^bot-memory:([a-f0-9-]{36})$/i);
    if (!rows.length && match) {
      rows = db.prepare("SELECT id, bot_id FROM bot_private_pending WHERE id = ? AND task_id = ''").all(match[1]);
      for (const row of rows) attachPrivateTask(row.bot_id, row.id, String(task.taskId));
    }
    if (!task.sessionId) return false;
    for (const row of rows) recordPrivateSession(row.bot_id, "codex", String(task.sessionId), row.id);
    return rows.length > 0;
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
    if (!["create", "handoff"].includes(meta.intent) || task.engine !== meta.engine) return null;
    const bot = get(row.bot_id);
    requireHome(bot);
    const current = runtime(row.bot_id);
    if (!current || current.pointerRevision !== row.pointer_revision || (meta.intent === "create" && current.sessionId) || (meta.intent === "handoff" && !current.sessionId)) return null;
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
  function createShare(id, { expiresAt, scope = "message" } = {}) {
    return withWriteLock(() => {
      requireHome(get(id));
      const current = now();
      if (scope !== "message" || !Number.isSafeInteger(expiresAt) || expiresAt <= current || expiresAt > current + 30 * 86400000) throw new Error("Invalid share scope or expiry");
      const shareId = randomUUID();
      const token = randomBytes(32).toString("base64url");
      db.prepare("INSERT INTO bot_shares (share_id, bot_id, token_digest, scope, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)")
        .run(shareId, id, fingerprint(token), scope, expiresAt, current);
      return { shareId, botId: id, scope, expiresAt, token };
    });
  }
  function verifyShare(shareId, token) {
    if (typeof shareId !== "string" || !/^[a-f0-9-]{36}$/i.test(shareId) || typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
    const row = db.prepare("SELECT share_id, bot_id, scope, expires_at FROM bot_shares WHERE share_id = ? AND token_digest = ? AND revoked_at IS NULL AND expires_at > ?")
      .get(shareId, fingerprint(token), now());
    if (!row) return null;
    const bot = get(row.bot_id);
    if (!bot?.enabled || bot.homeDeviceId !== deviceId) return null;
    return { shareId: row.share_id, botId: row.bot_id, scope: row.scope, expiresAt: row.expires_at };
  }
  function listShares(id) {
    requireHome(get(id));
    return db.prepare("SELECT share_id, scope, expires_at, revoked_at, created_at FROM bot_shares WHERE bot_id = ? ORDER BY created_at DESC, share_id").all(id)
      .map((row) => ({ shareId: row.share_id, scope: row.scope, expiresAt: row.expires_at, revokedAt: row.revoked_at, createdAt: row.created_at }));
  }
  function revokeShare(id, shareId) {
    return withWriteLock(() => {
      requireHome(get(id));
      return db.prepare("UPDATE bot_shares SET revoked_at = ? WHERE bot_id = ? AND share_id = ? AND revoked_at IS NULL").run(now(), id, shareId).changes === 1;
    });
  }
  // Transport callers must authenticate that snapshots and proposals come from an owned device.
  function cacheSnapshot({ bot, soul = "", memory = "", agents = "" }) {
    const id = validId(bot?.botId);
    if (!bot.homeDeviceId || bot.homeDeviceId === deviceId) throw new Error("Only a remote home snapshot can be cached");
    const current = get(id);
    if (current && current.homeDeviceId === deviceId) throw new Error("Cannot replace the home copy with a snapshot");
    if (current && current.homeDeviceId !== bot.homeDeviceId) throw new Error("Home migration requires explicit verification");
    const allowed = ["botId", "ownerId", "homeDeviceId", "name", "avatar", "description", "defaultEngine", "defaultModel", "defaultEffort", "defaultCwd", "defaultDistillEngine", "permissions", "skills", "enabled", "guardrails", "runtimeKind", "createdAt", "updatedAt"];
    const sanitized = Object.fromEntries(allowed.filter((key) => Object.hasOwn(bot, key)).map((key) => [key, bot[key]]));
    if (Object.hasOwn(sanitized, "avatar")) {
      try { sanitized.avatar = normalizeBotAvatar(sanitized.avatar); } catch { sanitized.avatar = ""; }
    }
    mkdirSync(dir(id), { recursive: true });
    atomicWrite(file(id, "bot.json"), `${JSON.stringify(sanitized, null, 2)}\n`);
    atomicWrite(file(id, "SOUL.md"), String(soul));
    atomicWrite(file(id, "MEMORY.md"), String(memory).slice(0, BOT_MEMORY_LIMIT));
    atomicWrite(file(id, "AGENTS.md"), String(agents));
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
    create, findByRequestId, get, update, writeDocument, compareAndSetMemory, migrateHomeDevice, createShare, verifyShare, listShares, revokeShare, cacheSnapshot, queueMemoryProposal, listMemoryProposals, mergeMemoryProposal, runtime, switchPointer, markContextInjected, recordInteraction, recordMemoryStatus, beginPrivateMemory, recordPrivateSession, attachPrivateTask, resolvePrivateTask, beginDelivery, bindCreatedTask, completeDeliveryByTask, enqueueDelivery, getDelivery, claimDelivery, reserveNextDelivery, attachDeliveryTask, completeDelivery, failUnsentDelivery,
    listPendingPrivateTasks() { return db.prepare("SELECT id, bot_id, task_id, created_at FROM bot_private_pending ORDER BY created_at, id").all(); },
    hasPendingMemoryPrivacy() { return Boolean(db.prepare("SELECT 1 FROM bot_private_pending LIMIT 1").get()); },
    isPrivateSession(key) {
      const separator = String(key || "").indexOf(":");
      if (separator < 1) return false;
      const engine = key.slice(0, separator);
      const sessionId = key.slice(separator + 1);
      return Boolean(db.prepare("SELECT 1 FROM bot_private_sessions WHERE engine = ? AND session_id = ? LIMIT 1").get(engine, sessionId) || db.prepare("SELECT 1 FROM bot_switches WHERE engine = ? AND session_id = ? LIMIT 1").get(engine, sessionId) ||
        db.prepare("SELECT 1 FROM bot_runtime WHERE engine = ? AND session_id = ? LIMIT 1").get(engine, sessionId));
    },
    listOpenDeliveries(id) { validId(id); return db.prepare("SELECT * FROM bot_deliveries WHERE bot_id = ? AND status IN ('queued', 'running') ORDER BY created_at, rowid").all(id); },
    latestDelivery(id) { validId(id); return db.prepare("SELECT * FROM bot_deliveries WHERE bot_id = ? ORDER BY updated_at DESC, rowid DESC LIMIT 1").get(id) || null; },
    avatarDir: path.join(dataDir, "bot-avatars"),
    readAutomations(id) {
      if (!get(id)) throw new Error("Bot not found");
      const raw = readOptional(file(id, "automations.json"));
      if (!raw) return [];
      try {
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : [];
      } catch {
        return [];
      }
    },
    writeAutomations(id, items) {
      return withWriteLock(() => {
        requireHome(get(id));
        const clean = sanitizeAutomations(items);
        atomicWrite(file(id, "automations.json"), `${JSON.stringify(clean, null, 2)}\n`);
        return clean;
      });
    },
    listMemoryTopics(id) {
      if (!get(id)) throw new Error("Bot not found");
      const memDir = path.join(dir(id), "memory");
      try {
        return readdirSync(memDir, { withFileTypes: true })
          .filter((e) => e.isFile() && /^[a-zA-Z0-9._-]{1,100}\.md$/i.test(e.name))
          .map((e) => e.name)
          .sort();
      } catch (error) {
        if (error.code === "ENOENT") return [];
        throw error;
      }
    },
    readMemoryTopic(id, name) {
      if (!get(id)) throw new Error("Bot not found");
      if (!/^[a-zA-Z0-9._-]{1,100}\.md$/i.test(String(name || ""))) throw new Error("Invalid memory topic name");
      return readOptional(path.join(dir(id), "memory", name)) || "";
    },
    writeMemoryTopic(id, name, content) {
      return withWriteLock(() => {
        requireHome(get(id));
        if (!/^[a-zA-Z0-9._-]{1,100}\.md$/i.test(String(name || ""))) throw new Error("Invalid memory topic name");
        const memDir = path.join(dir(id), "memory");
        mkdirSync(memDir, { recursive: true });
        atomicWrite(path.join(memDir, name), String(content ?? "").slice(0, 64000));
        return true;
      });
    },
    readDocument(id, name) {
      if (!["SOUL.md", "MEMORY.md", "AGENTS.md", "CLAUDE.md"].includes(name)) throw new Error("Invalid bot document");
      if (!get(id)) throw new Error("Bot not found");
      const content = readOptional(file(id, name)) || "";
      return name === "MEMORY.md" ? content.slice(0, BOT_MEMORY_LIMIT) : content;
    },
    list() { return readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => get(entry.name)).filter(Boolean); },
    pointerHistory(id) { validId(id); return db.prepare("SELECT device_id, engine, session_id, pointer_revision, changed_at FROM bot_switches WHERE bot_id = ? ORDER BY id").all(id).map((row) => ({ pointer: { deviceId: row.device_id, engine: row.engine, sessionId: row.session_id }, pointerRevision: row.pointer_revision, changedAt: row.changed_at })); },
    botDir(id) { return dir(id); },
    folders,
    workers,
    connectors,
    close() { db.close(); },
  };
}
