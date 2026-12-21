import { existsSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { discoverMiMoLocations, discoverOpenCodeLocations } from "../../agents/embedded-runtimes.js";
import { aggregateOpenCodeUsage } from "./opencode-usage.js";

function signature(file) {
  try {
    const stat = statSync(file);
    return `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
  } catch { return "missing"; }
}

export function resolveOpenCodeDbPaths(homeDir, env = {}) {
  const candidates = [];
  if (env?.OPENCODE_DB) candidates.push(env.OPENCODE_DB);
  if (env?.XDG_DATA_HOME) candidates.push(path.join(env.XDG_DATA_HOME, "opencode", "opencode.db"));
  if (homeDir) candidates.push(path.join(homeDir, ".local", "share", "opencode", "opencode.db"));
  for (const loc of discoverOpenCodeLocations({ home: homeDir, env })) {
    if (loc?.dbPath) candidates.push(loc.dbPath);
  }
  const out = [];
  const seen = new Set();
  const isWin = os.platform() === "win32";
  for (const item of candidates) {
    if (!item || typeof item !== "string") continue;
    const resolved = path.resolve(item);
    const key = isWin ? resolved.toLowerCase() : resolved;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

export function resolveMiMoDbPaths(homeDir, env = {}) {
  const candidates = [];
  if (env?.MIMOCODE_DB) candidates.push(env.MIMOCODE_DB);
  if (env?.XDG_DATA_HOME) candidates.push(path.join(env.XDG_DATA_HOME, "mimocode", "mimocode.db"));
  if (homeDir) candidates.push(path.join(homeDir, ".local", "share", "mimocode", "mimocode.db"));
  for (const loc of discoverMiMoLocations({ home: homeDir, env })) {
    if (loc?.dbPath) candidates.push(loc.dbPath);
  }
  const out = [];
  const seen = new Set();
  const isWin = os.platform() === "win32";
  for (const item of candidates) {
    if (!item || typeof item !== "string") continue;
    const resolved = path.resolve(item);
    const key = isWin ? resolved.toLowerCase() : resolved;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

export function scanMiMoUsage(homeDir, env = {}, options = {}) {
  const dbPaths = (Array.isArray(options.dbPaths) ? options.dbPaths : resolveMiMoDbPaths(homeDir, env))
    .filter((dbPath) => dbPath && existsSync(dbPath));
  return scanOpenCodeUsage(homeDir, env, { ...options, dbPaths });
}

export function scanOpenCodeUsage(homeDir, env = {}, options = {}) {
  const dbPaths = (Array.isArray(options.dbPaths) ? options.dbPaths : resolveOpenCodeDbPaths(homeDir, env))
    .filter((dbPath) => dbPath && existsSync(dbPath));
  if (dbPaths.length === 0) return { available: false, complete: false, hasUsage: false };

  const rows = [];
  let hasV1 = false;
  let hasV2 = false;
  let sessionCount = 0;
  let changedDuringRead = false;
  let readError = false;
  let accountLoggedIn = false;
  let accountHost = "";
  let fallbackLatestModel = "";
  let fallbackLatestUpdatedMs = 0;

  for (const dbPath of dbPaths) {
    const before = `${signature(dbPath)}|${signature(`${dbPath}-wal`)}`;
    let db;
    try {
      db = new DatabaseSync(dbPath, { readOnly: true });
      db.exec("BEGIN");
      const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name));
      const v1 = tables.has("session") && tables.has("message");
      const v2 = tables.has("session_v2") && tables.has("session_message");
      if (!v1 && !v2) {
        db.exec("COMMIT");
        readError = true;
        continue;
      }
      if (v1) hasV1 = true;
      if (v2) hasV2 = true;

      if (tables.has("control_account")) {
        try {
          const ctrl = db.prepare("SELECT url FROM control_account WHERE active = 1 LIMIT 1").get();
          if (ctrl && !accountLoggedIn) {
            accountLoggedIn = true;
            try { accountHost = new URL(ctrl.url).host; } catch {}
          }
        } catch {}
      }
      if (!accountLoggedIn && tables.has("account")) {
        try {
          const acct = db.prepare("SELECT url FROM account LIMIT 1").get();
          if (acct) {
            accountLoggedIn = true;
            try { accountHost = new URL(acct.url).host; } catch {}
          }
        } catch {}
      }

      const sessionIds = new Set();
      if (v1) {
        const cols = new Set(db.prepare("PRAGMA table_info(session)").all().map((c) => c.name));
        const selectFields = [
          "id",
          cols.has("model") ? "model" : "NULL AS model",
          cols.has("time_updated") ? "time_updated" : "0 AS time_updated",
          cols.has("time_archived") ? "time_archived" : "NULL AS time_archived",
        ].join(", ");
        for (const row of db.prepare(`SELECT ${selectFields} FROM session`).all()) {
          sessionIds.add(String(row.id));
          if (row.time_archived == null || Number(row.time_archived) === 0) {
            sessionCount += 1;
            const upd = Number(row.time_updated || 0);
            let m = String(row.model || "").trim();
            if (m.startsWith("{")) {
              try {
                const parsed = JSON.parse(m);
                m = String(parsed?.modelID || parsed?.id || "").trim();
              } catch { m = ""; }
            }
            if (m && upd >= fallbackLatestUpdatedMs) {
              fallbackLatestUpdatedMs = upd;
              fallbackLatestModel = m;
            }
          }
        }
      }
      if (v2) {
        const cols = new Set(db.prepare("PRAGMA table_info(session_v2)").all().map((c) => c.name));
        const selectFields = [
          "id",
          cols.has("time_archived") ? "time_archived" : "NULL AS time_archived",
        ].join(", ");
        for (const row of db.prepare(`SELECT ${selectFields} FROM session_v2`).all()) {
          sessionIds.add(String(row.id));
          if (row.time_archived == null || Number(row.time_archived) === 0) sessionCount += 1;
        }
      }
      if (v1) {
        for (const row of db.prepare("SELECT id, session_id, data, time_created, time_updated FROM message").all()) {
          if (sessionIds.has(String(row.session_id))) rows.push({ ...row, source: "v1" });
        }
      }
      if (v2) {
        for (const row of db.prepare("SELECT id, session_id, type, data, time_created, time_updated FROM session_message WHERE type IN ('assistant', 'compaction')").all()) {
          if (sessionIds.has(String(row.session_id))) rows.push({ ...row, source: "v2" });
        }
      }
      db.exec("COMMIT");
      const after = `${signature(dbPath)}|${signature(`${dbPath}-wal`)}`;
      if (before !== after) changedDuringRead = true;
    } catch {
      readError = true;
    } finally {
      try { db?.close(); } catch {}
    }
  }

  const schema = hasV1 && hasV2 ? "mixed" : hasV1 ? "v1" : hasV2 ? "v2" : "unknown";
  if (readError && rows.length === 0) {
    return {
      available: true,
      complete: false,
      hasUsage: false,
      sessionCount,
      accountLoggedIn,
      accountHost,
      latestModel: fallbackLatestModel,
      schema,
      changedDuringRead,
    };
  }

  const usage = aggregateOpenCodeUsage(rows, options);
  const resolvedModel = usage.latestModel || fallbackLatestModel;
  const resolvedUpdatedAt = usage.latestUpdatedAt || (fallbackLatestUpdatedMs > 0 ? new Date(fallbackLatestUpdatedMs).toISOString() : "");
  const complete = !readError && !changedDuringRead && usage.requestCount > 0;

  return complete
    ? {
        ...usage,
        latestModel: resolvedModel,
        latestUpdatedAt: resolvedUpdatedAt,
        sessionCount,
        accountLoggedIn,
        accountHost,
        available: true,
        complete: true,
        hasUsage: true,
        schema,
      }
    : {
        totalTokens: null,
        partialUsage: usage,
        latestModel: resolvedModel,
        latestUpdatedAt: resolvedUpdatedAt,
        sessionCount,
        accountLoggedIn,
        accountHost,
        available: true,
        complete: false,
        hasUsage: usage.requestCount > 0,
        changedDuringRead,
        schema,
      };
}
