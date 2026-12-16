import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

import { sanitizeSensitiveText } from "../../agents/store.js";
import { enrichToolStepWithOutput } from "../tool-normalizer.js";
import {
  MAX_SESSIONS_PER_ENGINE,
  buildSessionSummary,
  extractContentText,
  foldTimelineItems,
  getSqliteSync,
  normalizeToolStep,
  streamJsonLines,
  stripInjectedXml,
  summarizeTitle,
  withSummaryCache,
} from "./io-cache.js";

function normalizeBuddyCwd(rawCwd) {
  const clean = String(rawCwd || "").trim();
  if (!clean) return "";
  if (process.platform === "win32" && /^[a-zA-Z]:\//.test(clean)) {
    return path.normalize(clean);
  }
  return clean;
}

function extractBuddyMessageText(content) {
  if (typeof content === "string") return stripInjectedXml(content);
  if (Array.isArray(content)) {
    const joined = content
      .map((b) => {
        if (typeof b === "string") return b;
        if (b && typeof b === "object" && (b.type === "input_text" || b.type === "output_text" || b.type === "text")) {
          return String(b.text || "");
        }
        return "";
      })
      .filter(Boolean)
      .join("\n");
    return stripInjectedXml(joined);
  }
  return stripInjectedXml(extractContentText(content));
}

function parseBuddyJsonlFile(filePath, { sessionId, mtimeMs = 0, size = 0, needFull = false, existingMeta = null, collabCtx = null, hostId = "", parentSessionId = "" } = {}) {
  return withSummaryCache(`workbuddy:${filePath}`, mtimeMs, needFull, () => {
    let cwd = normalizeBuddyCwd(existingMeta?.cwd || "");
    let title = existingMeta?.title || "";
    let firstPrompt = "";
    let preview = "";
    let model = existingMeta?.usage?.model || "";
    const rawItems = [];
    const toolMap = new Map();
    let resolvedMtime = Number(mtimeMs) || 0;
    let resolvedSize = Number(size) || 0;

    const st = streamJsonLines(filePath, (line) => {
      if (!line) return;
      let obj;
      try {
        obj = JSON.parse(line);
      } catch {
        return;
      }
      if (!cwd && obj.cwd) cwd = normalizeBuddyCwd(obj.cwd);
      const t = obj.timestamp ? new Date(Number(obj.timestamp) || obj.timestamp).toISOString() : "";
      const pModel = obj.providerData?.model || obj.model || "";
      if (pModel) model = String(pModel);

      if (obj.type === "message" && (obj.role === "user" || obj.role === "assistant")) {
        const clean = extractBuddyMessageText(obj.content);
        if (!clean) return;
        if (obj.role === "user") {
          if (!firstPrompt) firstPrompt = summarizeTitle(clean);
          preview = clean.replace(/\s+/g, " ").slice(0, 140);
          if (needFull) rawItems.push({ kind: "user", text: clean, time: t });
        } else {
          preview = clean.replace(/\s+/g, " ").slice(0, 140);
          if (needFull) rawItems.push({ kind: "assistant", text: clean, time: t });
        }
      } else if (obj.type === "reasoning" && needFull) {
        const thought = Array.isArray(obj.rawContent)
          ? obj.rawContent.map((r) => r?.text || "").filter(Boolean).join("\n")
          : String(obj.text || obj.reasoning || "");
        if (thought.trim()) {
          rawItems.push({ kind: "thinking", text: thought.trim(), time: t });
        }
      } else if ((obj.type === "function_call" || obj.type === "tool_call") && needFull) {
        const callId = String(obj.callId || obj.call_id || obj.id || "").trim();
        const step = normalizeToolStep(
          {
            id: callId,
            name: obj.name || obj.toolName || "tool",
            arguments: obj.arguments ?? obj.args ?? obj.input ?? {},
            time: t,
          },
          cwd
        );
        const toolItem = { kind: "tool", ...step };
        rawItems.push(toolItem);
        if (callId) toolMap.set(callId, toolItem);
      } else if ((obj.type === "function_call_result" || obj.type === "tool_result") && needFull) {
        const callId = String(obj.callId || obj.call_id || "").trim();
        const target = callId ? toolMap.get(callId) : null;
        if (target) {
          const rawOut = obj.output?.text ?? obj.output ?? obj.result ?? "";
          const outStr = typeof rawOut === "string" ? rawOut : extractContentText(rawOut) || JSON.stringify(rawOut);
          enrichToolStepWithOutput(target, outStr, {
            isError: obj.status === "error" || Boolean(obj.isError || obj.error),
            sanitize: sanitizeSensitiveText,
          });
        }
      }
    });
    if (st.mtimeMs) resolvedMtime = Math.max(resolvedMtime, st.mtimeMs);
    if (st.size >= 0) resolvedSize = st.size;

    const effTitle = summarizeTitle(
      title || firstPrompt || existingMeta?.preview || "",
      cwd ? `${path.basename(cwd)} · ${sessionId.slice(0, 8)}` : `WorkBuddy ${sessionId.slice(0, 8)}`
    );
    const usage = model ? { model } : existingMeta?.usage;
    const isSub = Boolean(parentSessionId || existingMeta?.isSubagent);
    const parentSid = parentSessionId || existingMeta?.parentSessionId || "";

    return buildSessionSummary({
      engine: "workbuddy",
      sessionId,
      title: effTitle,
      cwd,
      status: existingMeta?.status || "ready",
      mtimeMs: resolvedMtime || Date.now(),
      sourcePath: filePath,
      sourceMtimeMs: resolvedMtime || Date.now(),
      sourceSize: resolvedSize,
      preview: preview || existingMeta?.preview || effTitle,
      usage,
      canReply: true,
      canStop: false,
      timeline: needFull
        ? foldTimelineItems(rawItems, {
            maxItems: 0,
            sessionStatus: existingMeta?.status || "ready",
            cwd,
            collabCtx,
            currentSessionId: `workbuddy:${sessionId}`,
          })
        : undefined,
      extra: {
        source: existingMeta?.source || (hostId === "codebuddy" ? "codebuddy_jsonl" : "workbuddy_jsonl"),
        ...(hostId ? { hostId } : {}),
        ...(isSub ? { isSubagent: true } : {}),
        ...(parentSid ? { parentSessionId: parentSid, parentEngine: "workbuddy" } : {}),
        ...(existingMeta?.status !== "running" ? { _logTerminalDone: true } : {}),
      },
    });
  });
}

function scanBuddyProjectFiles(homeDir) {
  const found = [];
  for (const [dotDir, hostId] of [
    [".workbuddy", "workbuddy"],
    [".codebuddy", "codebuddy"],
  ]) {
    const projectsDir = path.join(homeDir, dotDir, "projects");
    if (!existsSync(projectsDir)) continue;
    let projDirs = [];
    try {
      projDirs = readdirSync(projectsDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const pEnt of projDirs) {
      if (!pEnt.isDirectory()) continue;
      const pDir = path.join(projectsDir, pEnt.name);
      let entries = [];
      try {
        entries = readdirSync(pDir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const ent of entries) {
        const full = path.join(pDir, ent.name);
        if (ent.isFile() && ent.name.endsWith(".jsonl")) {
          const sid = ent.name.slice(0, -".jsonl".length).trim();
          if (!sid) continue;
          try {
            const fst = statSync(full);
            if (fst.size > 0) {
              found.push({ sessionId: sid, filePath: full, mtimeMs: fst.mtimeMs, size: fst.size, hostId, parentSessionId: "" });
            }
          } catch {}
        } else if (ent.isDirectory() && ent.name !== "memory") {
          const subDir = path.join(full, "subagents");
          if (!existsSync(subDir)) continue;
          try {
            for (const subEnt of readdirSync(subDir, { withFileTypes: true })) {
              if (!subEnt.isFile() || !subEnt.name.endsWith(".jsonl")) continue;
              const subFull = path.join(subDir, subEnt.name);
              const subSid = subEnt.name.slice(0, -".jsonl".length).trim();
              if (!subSid) continue;
              try {
                const fst = statSync(subFull);
                if (fst.size > 0) {
                  found.push({
                    sessionId: subSid,
                    filePath: subFull,
                    mtimeMs: fst.mtimeMs,
                    size: fst.size,
                    hostId,
                    parentSessionId: `workbuddy:${ent.name}`,
                  });
                }
              } catch {}
            }
          } catch {}
        }
      }
    }
  }
  return found;
}

function queryWorkBuddyDbSessions(db, limit) {
  try {
    return db
      .prepare(
        `SELECT id, cwd, title, custom_title, status, updated_at, created_at
         FROM sessions
         WHERE deleted_at IS NULL
           AND cwd != ''
           AND (visibility IS NULL OR LOWER(visibility) NOT IN ('hidden', 'private'))
         ORDER BY updated_at DESC
         LIMIT ?`
      )
      .all(limit);
  } catch {
    return db
      .prepare(
        "SELECT id, cwd, title, custom_title, status, updated_at, created_at FROM sessions WHERE deleted_at IS NULL AND cwd != '' ORDER BY updated_at DESC LIMIT ?"
      )
      .all(limit);
  }
}

export function findWorkBuddySessionCwd(homeDir, sessionId) {
  const sid = String(sessionId || "").trim();
  if (!homeDir || !sid) return "";
  const dbPath = path.join(homeDir, ".workbuddy", "workbuddy.db");
  const sqlite = getSqliteSync();
  if (sqlite?.DatabaseSync && existsSync(dbPath)) {
    let db = null;
    try {
      db = new sqlite.DatabaseSync(dbPath, { readOnly: true });
      const row = db.prepare("SELECT cwd FROM sessions WHERE id = ? AND deleted_at IS NULL LIMIT 1").get(sid);
      if (row?.cwd) return normalizeBuddyCwd(row.cwd);
    } catch {} finally {
      if (db) {
        try { db.close(); } catch {}
      }
    }
  }
  const hit = scanBuddyProjectFiles(homeDir).find((f) => f.sessionId === sid);
  if (hit) {
    const parsed = parseBuddyJsonlFile(hit.filePath, {
      sessionId: sid,
      mtimeMs: hit.mtimeMs,
      size: hit.size,
      needFull: false,
      hostId: hit.hostId,
      parentSessionId: hit.parentSessionId,
    });
    if (parsed?.cwd) return parsed.cwd;
  }
  return "";
}

export function loadWorkBuddySessionDetail(homeDir, sessionId, existingMeta = null, { collabCtx = null } = {}) {
  const sid = String(sessionId || "").trim();
  if (!homeDir || !sid) return existingMeta || null;
  let filePath = existingMeta?.sourcePath && /\.jsonl$/i.test(existingMeta.sourcePath) && existsSync(existingMeta.sourcePath)
    ? existingMeta.sourcePath
    : "";
  let hit = null;
  if (!filePath) {
    hit = scanBuddyProjectFiles(homeDir).find((f) => f.sessionId === sid) || null;
    filePath = hit?.filePath || "";
  }
  if (filePath && existsSync(filePath)) {
    let mtimeMs = existingMeta?.mtimeMs || hit?.mtimeMs || 0;
    let size = existingMeta?.sourceSize || hit?.size || 0;
    try {
      const st = statSync(filePath);
      mtimeMs = st.mtimeMs;
      size = st.size;
    } catch {}
    return parseBuddyJsonlFile(filePath, {
      sessionId: sid,
      mtimeMs,
      size,
      needFull: true,
      existingMeta,
      collabCtx,
      hostId: existingMeta?.hostId || hit?.hostId || "",
      parentSessionId: existingMeta?.parentSessionId || hit?.parentSessionId || "",
    });
  }
  return existingMeta || null;
}

export function scanWorkBuddySessions(homeDir, detailTargetId = "", { collabCtx = null } = {}) {
  const bySid = new Map();
  const dbPath = path.join(homeDir, ".workbuddy", "workbuddy.db");
  const sqlite = getSqliteSync();
  if (sqlite?.DatabaseSync && existsSync(dbPath)) {
    let db = null;
    try {
      db = new sqlite.DatabaseSync(dbPath, { readOnly: true });
      const rows = queryWorkBuddyDbSessions(db, MAX_SESSIONS_PER_ENGINE);
      const now = Date.now();
      for (const row of rows) {
        const sid = String(row.id || "").trim();
        if (!sid) continue;
        const cwd = normalizeBuddyCwd(row.cwd);
        const updatedMs = Number(row.updated_at) || Number(row.created_at) || now;
        const isWorkingFlag = /running|working|pending/i.test(String(row.status || ""));
        const ageMs = now - updatedMs;
        const wbStatus = isWorkingFlag && ageMs < 15 * 60_000 ? "running" : "ready";
        bySid.set(
          sid,
          buildSessionSummary({
            engine: "workbuddy",
            sessionId: sid,
            title: summarizeTitle(
              row.custom_title || row.title || "",
              cwd ? `${path.basename(cwd)} · ${sid.slice(0, 8)}` : `WorkBuddy ${sid.slice(0, 8)}`
            ),
            cwd,
            status: wbStatus,
            mtimeMs: updatedMs,
            sourcePath: dbPath,
            sourceMtimeMs: updatedMs,
            preview: summarizeTitle(row.title || "", ""),
            canReply: true,
            canStop: false,
            extra: {
              source: "workbuddy_sqlite",
              hostId: "workbuddy",
              ...(!isWorkingFlag ? { _logTerminalDone: true } : {}),
            },
          })
        );
      }
    } catch {
      // Ignore DB errors and fall back to JSONL scan.
    } finally {
      if (db) {
        try { db.close(); } catch {}
      }
    }
  }

  for (const fileItem of scanBuddyProjectFiles(homeDir)) {
    const prev = bySid.get(fileItem.sessionId) || null;
    const needFull = detailTargetId === `workbuddy:${fileItem.sessionId}`;
    const parsed = parseBuddyJsonlFile(fileItem.filePath, {
      sessionId: fileItem.sessionId,
      mtimeMs: fileItem.mtimeMs,
      size: fileItem.size,
      needFull,
      existingMeta: prev,
      collabCtx: needFull ? collabCtx : null,
      hostId: prev?.hostId || fileItem.hostId,
      parentSessionId: fileItem.parentSessionId,
    });
    if (prev) {
      bySid.set(fileItem.sessionId, {
        ...prev,
        ...parsed,
        title: prev.title || parsed.title,
        cwd: prev.cwd || parsed.cwd,
        mtimeMs: Math.max(Number(prev.mtimeMs) || 0, Number(parsed.mtimeMs) || 0),
        sourcePath: fileItem.filePath,
        sourceMtimeMs: Math.max(Number(prev.sourceMtimeMs) || 0, Number(parsed.sourceMtimeMs) || 0),
      });
    } else {
      bySid.set(fileItem.sessionId, parsed);
    }
  }

  return Array.from(bySid.values())
    .sort((a, b) => (Number(b.mtimeMs) || 0) - (Number(a.mtimeMs) || 0))
    .slice(0, MAX_SESSIONS_PER_ENGINE);
}

export function scanWorkBuddySessionIds(homeDir, maxItems) {
  const limit = Math.max(1, Math.min(Number(maxItems) || 200, 500));
  const bySid = new Map();
  const dbPath = path.join(homeDir, ".workbuddy", "workbuddy.db");
  const sqlite = getSqliteSync();
  if (sqlite?.DatabaseSync && existsSync(dbPath)) {
    let db = null;
    try {
      db = new sqlite.DatabaseSync(dbPath, { readOnly: true });
      const rows = queryWorkBuddyDbSessions(db, limit);
      for (const row of rows) {
        const sid = String(row.id || "").trim();
        if (!sid) continue;
        const ts = Number(row.updated_at) || Number(row.created_at) || Date.now();
        bySid.set(sid, { engine: "workbuddy", sessionId: sid, updatedAt: new Date(ts).toISOString(), mtimeMs: ts });
      }
    } catch {} finally {
      if (db) {
        try { db.close(); } catch {}
      }
    }
  }
  for (const fileItem of scanBuddyProjectFiles(homeDir)) {
    if (fileItem.parentSessionId) continue;
    const prev = bySid.get(fileItem.sessionId);
    if (!prev || fileItem.mtimeMs > prev.mtimeMs) {
      bySid.set(fileItem.sessionId, {
        engine: "workbuddy",
        sessionId: fileItem.sessionId,
        updatedAt: new Date(fileItem.mtimeMs).toISOString(),
        mtimeMs: fileItem.mtimeMs,
      });
    }
  }
  return Array.from(bySid.values())
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, limit)
    .map(({ mtimeMs: _ignore, ...rest }) => rest);
}
