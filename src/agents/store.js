import { randomBytes } from "node:crypto";
import {
  appendFileSync,
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

export const TASK_STATUSES = new Set([
  "queued",
  "working",
  "input_required",
  "completed",
  "failed",
  "cancelled",
]);

export const TERMINAL_TASK_STATUSES = new Set([
  "completed",
  "failed",
  "cancelled",
]);

export const DEFAULT_AGENT_TTL_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_TASK_TTL_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_POLL_INTERVAL_MS = 3000;
const MAX_INBOX_PER_AGENT = 200;
const MAX_TASKS_INDEX = 500;

export function sanitizeSensitiveText(value) {
  return String(value ?? "")
    .replace(/(secret-key=|x-secret-key[=: ]+)[^\s&"'`]+/gi, "$1[REDACTED]")
    .replace(/(ANTIGRAVITY_CSRF_TOKEN[=: ]+)[^\s&"'`]+/gi, "$1[REDACTED]")
    .replace(/("csrfToken"\s*:\s*")[^"]+(")/gi, "$1[REDACTED]$2");
}

function normalizeId(raw) {
  return String(raw ?? "").trim();
}

function normalizeKey(raw) {
  return normalizeId(raw).toLowerCase();
}

function atomicWriteJson(filePath, data) {
  mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp.${process.pid}.${randomBytes(4).toString("hex")}`;
  writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  renameSync(tmp, filePath);
}

function safeReadJson(filePath, fallback, { backupCorrupt = false } = {}) {
  try {
    if (!existsSync(filePath)) return fallback;
    return JSON.parse(readFileSync(filePath, "utf8"));
  } catch (err) {
    if (backupCorrupt && existsSync(filePath)) {
      try {
        copyFileSync(filePath, `${filePath}.corrupt-${Date.now()}`);
      } catch {}
    }
    console.error(`[AgentStore] Failed to parse JSON at ${filePath}:`, err instanceof Error ? err.message : String(err));
    return fallback;
  }
}

function isTempBaseDir(baseDir) {
  if (!baseDir) return false;
  const resolvedBase = path.resolve(String(baseDir));
  const resolvedTmp = path.resolve(os.tmpdir());
  if (process.platform === "win32") {
    const lb = resolvedBase.toLowerCase();
    const lt = resolvedTmp.toLowerCase().replace(/\\+$/, "");
    return lb === lt || lb.startsWith(`${lt}\\`);
  }
  const ct = resolvedTmp.replace(/\/+$/, "");
  return resolvedBase === ct || resolvedBase.startsWith(`${ct}/`);
}

export class AgentStore {
  constructor(baseDir, options = {}) {
    this.baseDir = baseDir;
    const explicitHome = options?.homeDir || "";
    this.homeDir = explicitHome || os.homedir();
    const explicitLogsDir = options?.taskLogsDir || process.env.LOCAL_MCP_TASK_LOGS_DIR || "";
    this.taskLogsDir = explicitLogsDir
      ? path.resolve(explicitLogsDir)
      : !explicitHome && isTempBaseDir(baseDir)
        ? path.join(path.resolve(baseDir), "logs", "tasks")
        : path.join(this.homeDir, ".local-mcp", "logs", "tasks");
    this.hubDir = path.join(baseDir, "agent-hub");
    this.registryPath = path.join(this.hubDir, "registry.json");
    this.inboxPath = path.join(this.hubDir, "inbox.json");
    this.tasksDir = path.join(this.hubDir, "tasks");
    this.tasksIndexPath = path.join(this.tasksDir, "index.json");
    this._outputListeners = new Set();
    this._taskUpdateListeners = new Set();
    this._liveTaskPrompts = new Map();
    this._knownTaskDirs = new Set();
    this._registryCache = null;
    this._inboxCache = null;
    this._tasksIndexCache = null;
    this._taskMetaCache = new Map();
    this._lastTouchPersistAt = new Map();
    this._lastPruneAt = 0;
    mkdirSync(this.tasksDir, { recursive: true });
  }

  _fileSig(filePath) {
    try {
      const st = statSync(filePath);
      return `${st.size}:${st.mtimeMs}`;
    } catch {
      return "";
    }
  }

  _setTaskMetaCache(taskId, meta, sig) {
    if (!taskId) return;
    if (this._taskMetaCache.has(taskId)) this._taskMetaCache.delete(taskId);
    this._taskMetaCache.set(taskId, { sig, meta });
    while (this._taskMetaCache.size > MAX_TASKS_INDEX) {
      const oldest = this._taskMetaCache.keys().next().value;
      if (oldest === undefined) break;
      this._taskMetaCache.delete(oldest);
    }
  }

  onOutputChunk(listener) {
    if (typeof listener !== "function") return () => {};
    this._outputListeners.add(listener);
    return () => this._outputListeners.delete(listener);
  }

  onTaskUpdate(listener) {
    if (typeof listener !== "function") return () => {};
    this._taskUpdateListeners.add(listener);
    return () => this._taskUpdateListeners.delete(listener);
  }

  _emitTaskUpdate(event) {
    if (this._taskUpdateListeners.size === 0) return;
    for (const fn of this._taskUpdateListeners) {
      try {
        fn(event);
      } catch {}
    }
  }

  resolveTaskLogPath(taskId) {
    const safe = String(taskId || "").trim();
    if (!/^tsk_[a-f0-9]{16}$/.test(safe)) throw new Error("Invalid task_id.");
    return path.join(this.taskLogsDir, `${safe}.log`);
  }

  _loadRegistry() {
    const sig = this._fileSig(this.registryPath);
    let agents;
    if (this._registryCache && this._registryCache.sig === sig) {
      agents = this._registryCache.agents;
    } else {
      const raw = safeReadJson(this.registryPath, { agents: {} }, { backupCorrupt: true });
      const loaded = raw && typeof raw.agents === "object" && raw.agents ? raw.agents : {};
      agents = Object.assign(Object.create(null), loaded);
      this._registryCache = { sig: this._fileSig(this.registryPath), agents };
    }
    const now = Date.now();
    let changed = false;
    for (const [id, rec] of Object.entries(agents)) {
      if (rec?.expiresAt && Date.parse(rec.expiresAt) <= now) {
        delete agents[id];
        this._lastTouchPersistAt.delete(id);
        changed = true;
      }
    }
    if (changed) {
      this._saveRegistry(agents);
    }
    return agents;
  }

  _saveRegistry(agents) {
    atomicWriteJson(this.registryPath, { agents });
    this._registryCache = { sig: this._fileSig(this.registryPath), agents };
  }

  _loadInbox() {
    const sig = this._fileSig(this.inboxPath);
    if (this._inboxCache && this._inboxCache.sig === sig) {
      return this._inboxCache.mailboxes;
    }
    const raw = safeReadJson(this.inboxPath, { mailboxes: {} }, { backupCorrupt: true });
    const mailboxes =
      raw && typeof raw.mailboxes === "object" && raw.mailboxes
        ? Object.assign(Object.create(null), raw.mailboxes)
        : Object.create(null);
    this._inboxCache = { sig: this._fileSig(this.inboxPath), mailboxes };
    return mailboxes;
  }

  _saveInbox(mailboxes) {
    atomicWriteJson(this.inboxPath, { mailboxes });
    this._inboxCache = { sig: this._fileSig(this.inboxPath), mailboxes };
  }

  _loadTasksIndex() {
    const sig = this._fileSig(this.tasksIndexPath);
    if (this._tasksIndexCache && this._tasksIndexCache.sig === sig) {
      return this._tasksIndexCache.order.slice();
    }
    const raw = safeReadJson(this.tasksIndexPath, { order: [] }, { backupCorrupt: true });
    const order = Array.isArray(raw?.order) ? raw.order : [];
    this._tasksIndexCache = { sig: this._fileSig(this.tasksIndexPath), order: order.slice() };
    return order;
  }

  _removeTaskFiles(taskId) {
    if (!/^tsk_[a-f0-9]{16}$/.test(String(taskId || ""))) return;
    try {
      const dir = this._taskDir(taskId);
      rmSync(dir, { recursive: true, force: true });
      this._knownTaskDirs.delete(dir);
    } catch {}
    try {
      const logPath = this.resolveTaskLogPath(taskId);
      if (logPath) rmSync(logPath, { force: true });
    } catch {}
    this._taskMetaCache.delete(taskId);
    this._liveTaskPrompts.delete(taskId);
  }

  _saveTasksIndex(order) {
    const trimmed = order.slice(-MAX_TASKS_INDEX);
    if (order.length > MAX_TASKS_INDEX) {
      const keepSet = new Set(trimmed);
      for (const evictedId of order.slice(0, order.length - MAX_TASKS_INDEX)) {
        if (!keepSet.has(evictedId)) {
          this._removeTaskFiles(evictedId);
        }
      }
    }
    atomicWriteJson(this.tasksIndexPath, { order: trimmed });
    this._tasksIndexCache = { sig: this._fileSig(this.tasksIndexPath), order: trimmed.slice() };
  }

  _taskDir(taskId) {
    const safe = String(taskId || "");
    if (!/^tsk_[a-f0-9]{16}$/.test(safe)) throw new Error("Invalid task_id.");
    return path.join(this.tasksDir, safe);
  }

  registerAgent({
    agentId,
    aliases = [],
    engine = "custom",
    role = "",
    workspace = "",
    deliveryMode = "inbox",
    targetId = "",
    status = "idle",
    ttlSeconds,
    implicit = false,
  }) {
    const cleanId = normalizeId(agentId);
    if (!cleanId) {
      throw new Error("agent_id is required.");
    }
    const agents = this._loadRegistry();
    const existing = this._findExistingRecord(agents, cleanId);
    const canonicalId = existing ? existing.agentId : cleanId;
    const nowIso = new Date().toISOString();
    const ttlMs =
      ttlSeconds !== undefined && ttlSeconds !== null
        ? Math.max(60, Number(ttlSeconds)) * 1000
        : existing?.ttlMs || DEFAULT_AGENT_TTL_MS;

    const mergedAliases = Array.from(
      new Set(
        [
          ...(existing?.aliases || []),
          ...(Array.isArray(aliases) ? aliases : []),
        ]
          .map((a) => normalizeId(a))
          .filter((a) => a && normalizeKey(a) !== normalizeKey(canonicalId))
      )
    );

    const record = {
      agentId: canonicalId,
      aliases: mergedAliases,
      engine: implicit && existing ? existing.engine : normalizeId(engine) || existing?.engine || "custom",
      role: implicit && existing ? existing.role : normalizeId(role) || existing?.role || "",
      workspace:
        implicit && existing
          ? existing.workspace
          : normalizeId(workspace) || existing?.workspace || "",
      deliveryMode:
        implicit && existing
          ? existing.deliveryMode
          : deliveryMode === "push" || deliveryMode === "inbox"
          ? deliveryMode
          : existing?.deliveryMode || "inbox",
      targetId:
        implicit && existing
          ? existing.targetId
          : normalizeId(targetId) || existing?.targetId || "",
      status: implicit && existing ? existing.status : normalizeId(status) || existing?.status || "idle",
      ttlMs,
      ...(implicit && (!existing || existing.implicit) ? { implicit: true } : {}),
      registeredAt: existing?.registeredAt || nowIso,
      lastSeenAt: nowIso,
      expiresAt: new Date(Date.now() + ttlMs).toISOString(),
    };

    agents[canonicalId] = record;
    this._saveRegistry(agents);
    return record;
  }

  touchAgent(agentId) {
    const cleanId = normalizeId(agentId);
    if (!cleanId) return null;
    const agents = this._loadRegistry();
    const existing = this._findExistingRecord(agents, cleanId);
    const now = Date.now();
    if (existing) {
      const ttlMs = existing.ttlMs || DEFAULT_AGENT_TTL_MS;
      existing.lastSeenAt = new Date(now).toISOString();
      existing.expiresAt = new Date(now + ttlMs).toISOString();
      const lastPersist = this._lastTouchPersistAt.get(existing.agentId) || 0;
      if (now - lastPersist >= 60_000) {
        this._lastTouchPersistAt.set(existing.agentId, now);
        this._saveRegistry(agents);
      }
      return existing;
    }
    const created = this.registerAgent({
      agentId: cleanId,
      engine: "custom",
      deliveryMode: "inbox",
      implicit: true,
    });
    if (created?.agentId) {
      this._lastTouchPersistAt.set(created.agentId, now);
    }
    return created;
  }

  _findExistingRecord(agents, idOrAlias) {
    const targetKey = normalizeKey(idOrAlias);
    if (!targetKey) return null;
    for (const rec of Object.values(agents)) {
      if (normalizeKey(rec.agentId) === targetKey) return rec;
      if (rec.targetId && normalizeKey(rec.targetId) === targetKey) return rec;
      if (Array.isArray(rec.aliases) && rec.aliases.some((a) => normalizeKey(a) === targetKey)) {
        return rec;
      }
    }
    return null;
  }

  resolveAgent(idOrAlias) {
    const agents = this._loadRegistry();
    return this._findExistingRecord(agents, idOrAlias);
  }

  setAgentStatus(agentId, status) {
    const agents = this._loadRegistry();
    const rec = this._findExistingRecord(agents, agentId);
    if (!rec) return null;
    rec.status = status;
    rec.lastSeenAt = new Date().toISOString();
    rec.expiresAt = new Date(Date.now() + (rec.ttlMs || DEFAULT_AGENT_TTL_MS)).toISOString();
    agents[rec.agentId] = rec;
    this._saveRegistry(agents);
    return rec;
  }

  listRegistered({ engine } = {}) {
    const agents = this._loadRegistry();
    const mailboxes = this._loadInbox();
    const filterEngine = engine ? normalizeKey(engine) : "";
    return Object.values(agents)
      .filter((rec) => !filterEngine || normalizeKey(rec.engine) === filterEngine)
      .map((rec) => {
        const msgs = mailboxes[rec.agentId] || [];
        const unreadCount = msgs.filter((m) => !m.readAt).length;
        return {
          ...rec,
          supportsPush: rec.deliveryMode === "push" && Boolean(rec.targetId || rec.engine === "antigravity"),
          unreadCount,
        };
      })
      .sort((a, b) => Date.parse(b.lastSeenAt) - Date.parse(a.lastSeenAt));
  }

  createTask({
    engine,
    targetAgent = "",
    fromAgent = "",
    fromSession = "",
    replyTo = "",
    sessionId = "",
    model = "",
    title = "",
    prompt = "",
    cwd = "",
    status = "working",
    statusMessage = "Task created",
    ttlMs = DEFAULT_TASK_TTL_MS,
    pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
    pid = null,
    transport = "",
    foregroundVisible = undefined,
    remoteStopSupported = true,
    queuedDispatch = null,
    logPath = "",
  }) {
    const taskId = `tsk_${randomBytes(8).toString("hex")}`;
    const nowIso = new Date().toISOString();
    const cleanFromSession = normalizeId(fromSession);
    const cleanReplyTo = normalizeId(replyTo);
    const resolvedStatus = TASK_STATUSES.has(status) ? status : "working";
    const task = {
      taskId,
      status: resolvedStatus,
      statusMessage: sanitizeSensitiveText(statusMessage),
      createdAt: nowIso,
      lastUpdatedAt: nowIso,
      ttlMs: ttlMs === null ? null : Math.max(60_000, Number(ttlMs) || DEFAULT_TASK_TTL_MS),
      ...(TERMINAL_TASK_STATUSES.has(resolvedStatus) ? {} : { pollIntervalMs }),
      engine: normalizeId(engine) || "custom",
      targetAgent: normalizeId(targetAgent),
      fromAgent: normalizeId(fromAgent),
      ...(cleanFromSession ? { fromSession: cleanFromSession } : {}),
      ...(cleanReplyTo ? { replyTo: cleanReplyTo } : {}),
      sessionId: normalizeId(sessionId),
      ...(model ? { model: normalizeId(model) } : {}),
      title: normalizeId(title),
      cwd: normalizeId(cwd),
      pid: typeof pid === "number" ? pid : null,
      ...(transport ? { transport: normalizeId(transport) } : {}),
      ...(typeof foregroundVisible === "boolean" ? { foregroundVisible } : {}),
      remoteStopSupported: Boolean(remoteStopSupported),
      ...(resolvedStatus === "queued" && queuedDispatch && typeof queuedDispatch === "object"
        ? { queuedDispatch }
        : {}),
      ...(logPath ? { logPath: normalizeId(logPath) } : {}),
    };

    const dir = this._taskDir(taskId);
    mkdirSync(dir, { recursive: true });
    this._knownTaskDirs.add(dir);
    const metaPath = path.join(dir, "meta.json");
    atomicWriteJson(metaPath, task);
    this._setTaskMetaCache(taskId, task, this._fileSig(metaPath));
    writeFileSync(path.join(dir, "output.log"), "", "utf8");

    const order = this._loadTasksIndex().filter((id) => id !== taskId);
    order.push(taskId);
    this._saveTasksIndex(order);
    const cleanPrompt = sanitizeSensitiveText(String(prompt || "")).trim();
    if (cleanPrompt) {
      this._liveTaskPrompts.set(taskId, cleanPrompt.slice(0, 4000));
      while (this._liveTaskPrompts.size > 200) {
        const oldest = this._liveTaskPrompts.keys().next().value;
        if (oldest === undefined) break;
        this._liveTaskPrompts.delete(oldest);
      }
    }
    if (Date.now() - this._lastPruneAt >= 10 * 60 * 1000) {
      this.pruneExpiredTasks();
    }
    this._emitTaskUpdate({ prev: null, task, patch: task });
    return task;
  }

  getTaskPrompt(taskId) {
    return this._liveTaskPrompts.get(String(taskId || "")) || "";
  }

  getTask(taskId) {
    const dir = this._taskDir(taskId);
    const metaPath = path.join(dir, "meta.json");
    const sig = this._fileSig(metaPath);
    if (!sig) {
      this._taskMetaCache.delete(taskId);
      return null;
    }
    const cached = this._taskMetaCache.get(taskId);
    let meta;
    if (cached && cached.sig === sig) {
      meta = cached.meta;
    } else {
      meta = safeReadJson(metaPath, null);
      if (meta) {
        this._setTaskMetaCache(taskId, meta, sig);
      } else {
        this._taskMetaCache.delete(taskId);
      }
    }
    if (!meta) return null;
    if (meta.ttlMs !== null && typeof meta.ttlMs === "number") {
      const created = Date.parse(meta.createdAt);
      if (Number.isFinite(created) && created + meta.ttlMs <= Date.now()) {
        return null;
      }
    }
    return meta;
  }

  updateTask(taskId, patch = {}) {
    const current = this.getTask(taskId);
    if (!current) return null;
    if (TERMINAL_TASK_STATUSES.has(current.status)) return current;
    if (patch.status && !TASK_STATUSES.has(patch.status)) throw new Error("Invalid task status.");
    const nextStatus =
      patch.status && TASK_STATUSES.has(patch.status)
        ? patch.status
        : current.status;

    const next = {
      ...current,
      ...patch,
      taskId: current.taskId,
      createdAt: current.createdAt,
      status: nextStatus,
      lastUpdatedAt: new Date().toISOString(),
    };
    if (patch.statusMessage !== undefined) {
      next.statusMessage = sanitizeSensitiveText(patch.statusMessage);
    }
    if (next.status !== "input_required") delete next.inputRequests;
    if (next.status !== "queued") delete next.queuedDispatch;
    if (TERMINAL_TASK_STATUSES.has(next.status)) {
      delete next.pollIntervalMs;
      delete next.inputRequests;
      delete next.queuedDispatch;
    } else if (!next.pollIntervalMs) {
      next.pollIntervalMs = DEFAULT_POLL_INTERVAL_MS;
    }

    const dir = this._taskDir(taskId);
    const metaPath = path.join(dir, "meta.json");
    atomicWriteJson(metaPath, next);
    this._setTaskMetaCache(taskId, next, this._fileSig(metaPath));
    this._emitTaskUpdate({ prev: current, task: next, patch });
    return next;
  }

  repairTaskSessionId(taskId, realSessionId) {
    const cleanId = normalizeId(realSessionId);
    if (!cleanId) return null;
    const current = this.getTask(taskId);
    if (!current || current.sessionId === cleanId) return current;
    const next = {
      ...current,
      sessionId: cleanId,
      ...(current.result && typeof current.result === "object" && "sessionId" in current.result
        ? { result: { ...current.result, sessionId: cleanId } }
        : {}),
    };
    const dir = this._taskDir(taskId);
    const metaPath = path.join(dir, "meta.json");
    atomicWriteJson(metaPath, next);
    this._setTaskMetaCache(taskId, next, this._fileSig(metaPath));
    return next;
  }

  appendTaskOutput(taskId, chunk) {
    if (!chunk) return;
    const dir = this._taskDir(taskId);
    if (!this._knownTaskDirs.has(dir)) {
      mkdirSync(dir, { recursive: true });
      this._knownTaskDirs.add(dir);
    }
    const sanitized = sanitizeSensitiveText(chunk);
    appendFileSync(path.join(dir, "output.log"), sanitized, "utf8");
    if (this._outputListeners.size > 0) {
      for (const fn of this._outputListeners) {
        try {
          fn({ taskId, chunk: sanitized });
        } catch {}
      }
    }
  }

  readTaskOutput(taskId, { cursor = null, maxChars = 4000 } = {}) {
    const logPath = path.join(this._taskDir(taskId), "output.log");
    let st = null;
    try {
      st = statSync(logPath);
    } catch {
      return { text: "", totalChars: 0, cursor: 0, nextCursor: null, hasMore: false, mtimeMs: 0 };
    }
    const mtimeMs = Number(st.mtimeMs) || 0;
    const limit = Math.min(Math.max(Number(maxChars) || 4000, 200), 32000);

    // Avoid reading massive multi-MB logs completely into RAM on tail reads (cursor === null).
    if ((cursor === null || cursor === undefined) && st.size > 256 * 1024) {
      const tailBytes = Math.min(st.size, Math.max(limit * 4 + 4096, 65536));
      const startByte = Math.max(0, st.size - tailBytes);
      let fd = -1;
      try {
        fd = openSync(logPath, "r");
        const buf = Buffer.allocUnsafe(tailBytes);
        const bytesRead = readSync(fd, buf, 0, tailBytes, startByte);
        let tailStr = buf.subarray(0, bytesRead).toString("utf8");
        if (startByte > 0) {
          const firstNl = tailStr.indexOf("\n");
          if (firstNl >= 0 && firstNl < tailStr.length - 1) {
            tailStr = tailStr.slice(firstNl + 1);
          }
        }
        const text = tailStr.length > limit ? tailStr.slice(-limit) : tailStr;
        const approxTotal = Math.max(st.size, text.length);
        return {
          text,
          totalChars: approxTotal,
          cursor: Math.max(0, approxTotal - text.length),
          nextCursor: approxTotal,
          hasMore: false,
          mtimeMs,
        };
      } catch {
        // Fall through to full read if descriptor read fails.
      } finally {
        if (fd >= 0) {
          try { closeSync(fd); } catch {}
        }
      }
    }

    const full = readFileSync(logPath, "utf8");
    const totalChars = full.length;

    if (cursor === null || cursor === undefined) {
      const start = Math.max(0, totalChars - limit);
      return {
        text: full.slice(start),
        totalChars,
        cursor: start,
        nextCursor: totalChars,
        hasMore: false,
        mtimeMs,
      };
    }

    const start = Math.min(Math.max(0, Number(cursor) || 0), totalChars);
    const end = Math.min(totalChars, start + limit);
    return {
      text: full.slice(start, end),
      totalChars,
      cursor: start,
      nextCursor: end,
      hasMore: end < totalChars,
      mtimeMs,
    };
  }

  hasActiveTasks(limit = 40) {
    const order = this._loadTasksIndex();
    for (let i = order.length - 1; i >= Math.max(0, order.length - limit); i--) {
      const id = order[i];
      // Terminal tasks cannot transition back to working. The index still
      // refreshes on every pulse to discover new tasks from other processes.
      if (TERMINAL_TASK_STATUSES.has(this._taskMetaCache.get(id)?.meta?.status)) continue;
      const task = this.getTask(id);
      if (task?.status === "working" || task?.status === "input_required") return true;
    }
    return false;
  }

  listTasks({ limit = 20, status, targetAgent } = {}) {
    const order = this._loadTasksIndex();
    const out = [];
    for (let i = order.length - 1; i >= 0 && out.length < limit; i -= 1) {
      const t = this.getTask(order[i]);
      if (!t) continue;
      if (status && t.status !== status) continue;
      if (targetAgent && normalizeKey(t.targetAgent) !== normalizeKey(targetAgent)) continue;
      out.push(t);
    }
    return out;
  }

  pruneExpiredTasks() {
    this._lastPruneAt = Date.now();
    const order = this._loadTasksIndex();
    const kept = [];
    const now = this._lastPruneAt;
    for (const id of order) {
      const dir = this._taskDir(id);
      const metaPath = path.join(dir, "meta.json");
      const sig = this._fileSig(metaPath);
      if (!sig) {
        this._taskMetaCache.delete(id);
        this._knownTaskDirs.delete(dir);
        continue;
      }
      const cached = this._taskMetaCache.get(id);
      const meta = cached && cached.sig === sig ? cached.meta : safeReadJson(metaPath, null);
      if (!meta) {
        kept.push(id);
        continue;
      }
      if (!cached || cached.sig !== sig) {
        this._setTaskMetaCache(id, meta, sig);
      }
      const expired =
        meta.ttlMs !== null &&
        typeof meta.ttlMs === "number" &&
        Date.parse(meta.createdAt) + meta.ttlMs <= now;
      if (expired && TERMINAL_TASK_STATUSES.has(meta.status)) {
        this._removeTaskFiles(id);
      } else {
        kept.push(id);
      }
    }
    if (kept.length !== order.length) {
      this._saveTasksIndex(kept);
    }
    this._pruneOrphanTaskLogs(new Set(kept), now);
  }

  _pruneOrphanTaskLogs(keptIds = new Set(), now = Date.now()) {
    if (!this.taskLogsDir || !existsSync(this.taskLogsDir)) return 0;
    let removed = 0;
    try {
      const entries = readdirSync(this.taskLogsDir, { withFileTypes: true });
      const survivors = [];
      for (const ent of entries) {
        if (!ent.isFile()) continue;
        const m = ent.name.match(/^(tsk_[a-f0-9]{16})\.log$/i);
        if (!m) continue;
        const taskId = m[1].toLowerCase();
        if (keptIds.has(taskId)) continue;
        const fullPath = path.join(this.taskLogsDir, ent.name);
        let mtimeMs = 0;
        try {
          mtimeMs = statSync(fullPath).mtimeMs;
        } catch {
          continue;
        }
        if (now - mtimeMs >= DEFAULT_TASK_TTL_MS) {
          try {
            rmSync(fullPath, { force: true });
            removed += 1;
          } catch {}
        } else {
          survivors.push({ fullPath, mtimeMs });
        }
      }
      const maxOrphanKeep = Math.max(0, MAX_TASKS_INDEX - keptIds.size);
      if (survivors.length > maxOrphanKeep) {
        survivors.sort((a, b) => a.mtimeMs - b.mtimeMs);
        const dropCount = survivors.length - maxOrphanKeep;
        for (let i = 0; i < dropCount; i += 1) {
          try {
            rmSync(survivors[i].fullPath, { force: true });
            removed += 1;
          } catch {}
        }
      }
    } catch {}
    return removed;
  }

  enqueueMessage({
    toAgent,
    fromAgent = "unknown",
    title = "",
    content = "",
    message = "",
    taskId = "",
    delivery = "inbox",
    meta = null,
  }) {
    const cleanTo = normalizeId(toAgent);
    if (!cleanTo) throw new Error("to_agent is required.");
    const reg = this.resolveAgent(cleanTo);
    const bucketKey = reg ? reg.agentId : cleanTo;
    const rawContent = content !== undefined && content !== "" ? content : message || "";

    const mailboxes = this._loadInbox();
    const list = Array.isArray(mailboxes[bucketKey]) ? mailboxes[bucketKey] : [];
    const entry = {
      messageId: `msg_${randomBytes(6).toString("hex")}`,
      toAgent: bucketKey,
      fromAgent: normalizeId(fromAgent) || "unknown",
      title: sanitizeSensitiveText(title).slice(0, 140),
      content: sanitizeSensitiveText(rawContent),
      taskId: normalizeId(taskId),
      delivery,
      ...(meta && typeof meta === "object" ? { meta } : {}),
      createdAt: new Date().toISOString(),
      readAt: null,
    };
    list.push(entry);
    mailboxes[bucketKey] = list.slice(-MAX_INBOX_PER_AGENT);
    this._saveInbox(mailboxes);
    return entry;
  }

  getUnreadSummary(agentId, { limit = 5 } = {}) {
    const cleanId = normalizeId(agentId);
    if (!cleanId) return null;
    const reg = this.resolveAgent(cleanId);
    const bucketKey = reg ? reg.agentId : cleanId;
    const mailboxes = this._loadInbox();
    const list = Array.isArray(mailboxes[bucketKey]) ? mailboxes[bucketKey] : [];
    const unread = list.filter((m) => !m.readAt);
    if (unread.length === 0) return null;
    return {
      agentId: bucketKey,
      unreadCount: unread.length,
      hint: `You have ${unread.length} unread inbox message(s). Call agent_notify with action='inbox' and from_agent='${bucketKey}' to read them.`,
      latest: unread.slice(-limit).map((m) => ({
        messageId: m.messageId,
        fromAgent: m.fromAgent,
        title: m.title,
        taskId: m.taskId || undefined,
        preview: m.content.slice(0, 140),
        createdAt: m.createdAt,
      })),
    };
  }

  readInbox(agentId, { markRead = true, includeRead = false, limit = 20 } = {}) {
    const cleanId = normalizeId(agentId);
    if (!cleanId) throw new Error("agent_id or from_agent is required to read inbox.");
    const reg = this.resolveAgent(cleanId);
    const bucketKey = reg ? reg.agentId : cleanId;
    const mailboxes = this._loadInbox();
    const list = Array.isArray(mailboxes[bucketKey]) ? mailboxes[bucketKey] : [];
    const allFiltered = includeRead ? list : list.filter((m) => !m.readAt);
    const selected = allFiltered.slice(-Math.max(1, limit));
    const nowIso = new Date().toISOString();

    if (markRead && selected.length > 0) {
      const ids = new Set(selected.map((m) => m.messageId));
      let touched = false;
      for (const m of list) {
        if (ids.has(m.messageId) && !m.readAt) {
          m.readAt = nowIso;
          touched = true;
        }
      }
      if (touched) {
        mailboxes[bucketKey] = list;
        this._saveInbox(mailboxes);
      }
    }

    const remainingUnread = list.filter((m) => !m.readAt).length;
    const truncated = allFiltered.length > selected.length;
    return {
      agentId: bucketKey,
      messages: selected,
      returnedCount: selected.length,
      totalCount: allFiltered.length,
      hasOlder: truncated,
      truncated,
      remainingUnread,
    };
  }

  getStats() {
    const registry = this._loadRegistry();
    const order = this._loadTasksIndex();
    const logBytes = order.reduce((acc, id) => {
      const p = path.join(this._taskDir(id), "output.log");
      try {
        return acc + (existsSync(p) ? statSync(p).size : 0);
      } catch {
        return acc;
      }
    }, 0);
    return {
      registeredCount: Object.keys(registry).length,
      taskCount: order.length,
      logBytes,
    };
  }
}
