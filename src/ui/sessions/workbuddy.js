import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

import { isPidAlive } from "../../agents/process-utils.js";
import { sanitizeSensitiveText } from "../../agents/store.js";
import { enrichToolStepWithOutput, extractAskQuestionsPayload } from "../tool-normalizer.js";
import {
  ACTIVE_MTIME_WINDOW_MS,
  DAY_MS,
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

const BUDDY_RUNNING_RE = /\b(?:running|working|in_progress|executing|streaming|generating|pending)\b/i;
const BUDDY_WAITING_RE = /(?:wait|await|input_required|needs?_input|approval|confirm|ask|paused)/i;
const BUDDY_ERROR_RE = /\b(?:error|failed)\b/i;

function isBuddyAskToolName(rawName) {
  const low = String(rawName || "").trim().toLowerCase();
  return (
    low === "askuserquestion" ||
    low === "ask_user_question" ||
    low === "ask_user" ||
    low === "ask_question" ||
    low === "request_user_input" ||
    low === "exitplanmode" ||
    low === "exit_plan_mode"
  );
}

function readBuddyLiveHeartbeats(homeDir, nowMs = Date.now()) {
  const liveBySid = new Map();
  if (!homeDir) return liveBySid;
  for (const dotDir of [".workbuddy", ".codebuddy"]) {
    const sessDir = path.join(homeDir, dotDir, "sessions");
    if (!existsSync(sessDir)) continue;
    let ents = [];
    try {
      ents = readdirSync(sessDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of ents) {
      if (!ent.isFile() || !/\.json$/i.test(ent.name)) continue;
      try {
        const data = JSON.parse(readFileSync(path.join(sessDir, ent.name), "utf8"));
        const sid = String(data?.sessionId || data?.session_id || "").trim();
        const pid = Number(data?.pid || 0);
        const hb = Number(data?.lastHeartbeat || data?.updatedAt || 0);
        if (!sid || !pid || !isPidAlive(pid)) continue;
        if (hb > 0 && nowMs - hb > 120_000) continue;
        liveBySid.set(sid, { pid, lastHeartbeat: hb || nowMs, kind: String(data?.kind || "") });
      } catch {}
    }
  }
  return liveBySid;
}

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

function parseBuddyJsonlFile(
  filePath,
  { sessionId, mtimeMs = 0, size = 0, needFull = false, existingMeta = null, collabCtx = null, hostId = "", parentSessionId = "", liveHeartbeat = null } = {}
) {
  const parsedBase = withSummaryCache(`workbuddy:${filePath}`, mtimeMs, needFull, () => {
    let cwd = normalizeBuddyCwd(existingMeta?.cwd || "");
    let title = existingMeta?.title || "";
    let firstPrompt = "";
    let preview = "";
    let model = existingMeta?.usage?.model || "";
    const rawItems = [];
    const toolMap = new Map();
    const pendingToolIds = new Set();
    let pendingAskCall = null;
    let hasWaitingToolStep = false;
    let lastMeaningfulType = "";
    let lastErrorText = "";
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
        if (obj.role === "user") {
          pendingToolIds.clear();
          pendingAskCall = null;
          hasWaitingToolStep = false;
          lastErrorText = "";
          if (clean) {
            lastMeaningfulType = "user_message";
            if (!firstPrompt) firstPrompt = summarizeTitle(clean);
            preview = clean.replace(/\s+/g, " ").slice(0, 140);
            if (needFull) rawItems.push({ kind: "user", text: clean, time: t });
          }
        } else {
          const msgStatus = String(obj.status || "").trim().toLowerCase();
          const hasProviderErr = Boolean(obj.providerData?.error || obj.providerData?.skipRun || obj.error);
          if (msgStatus === "incomplete" && hasProviderErr) {
            lastMeaningfulType = "assistant_error";
            pendingToolIds.clear();
            pendingAskCall = null;
            hasWaitingToolStep = false;
            lastErrorText = String(obj.providerData?.error?.message || clean || "Incomplete response").slice(0, 300);
          } else if (msgStatus === "incomplete") {
            lastMeaningfulType = "assistant_streaming";
          } else {
            lastMeaningfulType = "assistant_completed";
            pendingToolIds.clear();
            pendingAskCall = null;
            hasWaitingToolStep = false;
            lastErrorText = "";
          }
          if (clean) {
            preview = clean.replace(/\s+/g, " ").slice(0, 140);
            if (needFull) rawItems.push({ kind: "assistant", text: clean, time: t });
          }
        }
      } else if (obj.type === "reasoning") {
        lastMeaningfulType = "reasoning";
        if (needFull) {
          const thought = Array.isArray(obj.rawContent)
            ? obj.rawContent.map((r) => r?.text || "").filter(Boolean).join("\n")
            : String(obj.text || obj.reasoning || "");
          if (thought.trim()) {
            rawItems.push({ kind: "thinking", text: thought.trim(), time: t });
          }
        }
      } else if (obj.type === "function_call" || obj.type === "tool_call") {
        lastMeaningfulType = "tool_call";
        const callId = String(obj.callId || obj.call_id || obj.id || "").trim();
        const toolName = String(obj.name || obj.toolName || "tool");
        const toolArgs = obj.arguments ?? obj.args ?? obj.input ?? {};
        const callStat = String(obj.status || "").trim();
        if (BUDDY_WAITING_RE.test(callStat)) {
          hasWaitingToolStep = true;
        }
        if (callId && !/^(?:completed|done|error|failed|cancelled|canceled)$/i.test(callStat)) {
          pendingToolIds.add(callId);
        }
        if (isBuddyAskToolName(toolName) && !/^(?:error|failed|cancelled|canceled)$/i.test(callStat)) {
          pendingAskCall = { id: callId, name: toolName, args: toolArgs, time: t };
        }
        if (needFull) {
          const step = normalizeToolStep(
            {
              id: callId,
              name: toolName,
              arguments: toolArgs,
              time: t,
            },
            cwd
          );
          const toolItem = { kind: "tool", ...step };
          rawItems.push(toolItem);
          if (callId) toolMap.set(callId, toolItem);
        }
      } else if (obj.type === "function_call_result" || obj.type === "tool_result") {
        lastMeaningfulType = "tool_result";
        const callId = String(obj.callId || obj.call_id || "").trim();
        const resStat = String(obj.status || "").trim();
        if (BUDDY_WAITING_RE.test(resStat)) {
          hasWaitingToolStep = true;
        } else if (!BUDDY_RUNNING_RE.test(resStat)) {
          hasWaitingToolStep = false;
          if (callId) {
            pendingToolIds.delete(callId);
            if (pendingAskCall && (!pendingAskCall.id || pendingAskCall.id === callId)) {
              pendingAskCall = null;
            }
          } else if (pendingAskCall && !pendingAskCall.id) {
            pendingAskCall = null;
          }
        }
        if (needFull) {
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
      }
    });
    if (st.mtimeMs) resolvedMtime = Math.max(resolvedMtime, st.mtimeMs);
    if (st.size >= 0) resolvedSize = st.size;

    const nowMs = Date.now();
    const ageMs = nowMs - (resolvedMtime || nowMs);
    const isTerminal = lastMeaningfulType === "assistant_completed" || lastMeaningfulType === "assistant_error";
    let jsonlStatus = "ready";
    let pendingQuestion = null;

    if (pendingAskCall && !isTerminal && ageMs < DAY_MS) {
      const parsedAsk = extractAskQuestionsPayload(pendingAskCall.args, {
        sanitize: sanitizeSensitiveText,
      });
      jsonlStatus = "waiting";
      if (parsedAsk && parsedAsk.questions.length > 0) {
        pendingQuestion = {
          engine: "workbuddy",
          toolName: pendingAskCall.name || "AskUserQuestion",
          stepId: pendingAskCall.id || "",
          time: pendingAskCall.time || "",
          questions: parsedAsk.questions,
        };
        if (!preview) {
          const firstQ = parsedAsk.questions[0]?.question || "";
          if (firstQ) preview = firstQ.replace(/\s+/g, " ").trim().slice(0, 140);
        }
      }
    } else if (hasWaitingToolStep && !isTerminal && ageMs < DAY_MS) {
      jsonlStatus = "waiting";
    } else if (lastMeaningfulType === "assistant_error" && ageMs < 5 * 60_000) {
      jsonlStatus = "error";
    } else if (!isTerminal && pendingToolIds.size > 0 && ageMs < 180_000) {
      jsonlStatus = "running";
    } else if (!isTerminal && lastMeaningfulType && ageMs < ACTIVE_MTIME_WINDOW_MS) {
      jsonlStatus = "running";
    }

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
      status: jsonlStatus,
      mtimeMs: resolvedMtime || Date.now(),
      sourcePath: filePath,
      sourceMtimeMs: resolvedMtime || Date.now(),
      sourceSize: resolvedSize,
      preview: preview || existingMeta?.preview || effTitle,
      usage,
      canReply: true,
      canStop: jsonlStatus === "running" || jsonlStatus === "waiting",
      timeline: needFull
        ? foldTimelineItems(rawItems, {
            maxItems: 0,
            sessionStatus: jsonlStatus,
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
        ...(pendingQuestion ? { pendingQuestion } : {}),
        ...(lastErrorText && jsonlStatus === "error" ? { lastError: sanitizeSensitiveText(lastErrorText) } : {}),
        ...(isTerminal ? { _logTerminalDone: true } : {}),
      },
    });
  });

  if (liveHeartbeat && parsedBase && parsedBase.status === "ready" && !parsedBase._logTerminalDone) {
    return {
      ...parsedBase,
      status: "running",
      canStop: true,
      _liveAuthoritative: true,
    };
  }
  return parsedBase;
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
        `SELECT id, cwd, title, custom_title, status, updated_at, created_at, last_activity_at
         FROM sessions
         WHERE deleted_at IS NULL
           AND cwd != ''
           AND (visibility IS NULL OR LOWER(visibility) NOT IN ('hidden', 'private'))
         ORDER BY updated_at DESC
         LIMIT ?`
      )
      .all(limit);
  } catch {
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
}

function queryWorkBuddyRunningAutomationIds(db) {
  const out = new Set();
  try {
    const rows = db
      .prepare("SELECT running_conversation_id FROM automation_runtime_state WHERE running = 1 AND running_conversation_id IS NOT NULL")
      .all();
    for (const r of rows) {
      const cid = String(r.running_conversation_id || "").trim();
      if (cid) out.add(cid);
    }
  } catch {}
  return out;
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
    const liveHb = readBuddyLiveHeartbeats(homeDir).get(sid) || null;
    return parseBuddyJsonlFile(filePath, {
      sessionId: sid,
      mtimeMs,
      size,
      needFull: true,
      existingMeta,
      collabCtx,
      hostId: existingMeta?.hostId || hit?.hostId || "",
      parentSessionId: existingMeta?.parentSessionId || hit?.parentSessionId || "",
      liveHeartbeat: liveHb,
    });
  }
  return existingMeta || null;
}

const workbuddyDbCache = new Map();

function getWorkBuddyDbSig(dbPath) {
  try {
    const st = statSync(dbPath);
    let walSig = "";
    try {
      const wst = statSync(`${dbPath}-wal`);
      walSig = `:${wst.size}:${wst.mtimeMs}`;
    } catch {}
    return `${st.size}:${st.mtimeMs}${walSig}`;
  } catch {
    return "";
  }
}

export function scanWorkBuddySessions(homeDir, detailTargetId = "", { collabCtx = null } = {}) {
  const bySid = new Map();
  const now = Date.now();
  const liveHeartbeats = readBuddyLiveHeartbeats(homeDir, now);
  const dbPath = path.join(homeDir, ".workbuddy", "workbuddy.db");
  const sqlite = getSqliteSync();
  if (sqlite?.DatabaseSync && existsSync(dbPath)) {
    const dbSig = getWorkBuddyDbSig(dbPath);
    const cachedDb = dbSig ? workbuddyDbCache.get(dbPath) : null;
    let rows = null;
    let runningAutoIds = null;
    if (cachedDb && cachedDb.sig === dbSig) {
      rows = cachedDb.rows;
      runningAutoIds = cachedDb.runningAutoIds;
    } else {
      let db = null;
      try {
        db = new sqlite.DatabaseSync(dbPath, { readOnly: true });
        rows = queryWorkBuddyDbSessions(db, MAX_SESSIONS_PER_ENGINE);
        runningAutoIds = queryWorkBuddyRunningAutomationIds(db);
        if (dbSig) {
          if (workbuddyDbCache.size >= 8) workbuddyDbCache.clear();
          workbuddyDbCache.set(dbPath, { sig: dbSig, rows, runningAutoIds });
        }
      } catch {
        rows = null;
      } finally {
        if (db) {
          try { db.close(); } catch {}
        }
      }
    }
    if (Array.isArray(rows)) {
      for (const row of rows) {
        const sid = String(row.id || "").trim();
        if (!sid) continue;
        const cwd = normalizeBuddyCwd(row.cwd);
        const updatedMs = Math.max(Number(row.last_activity_at) || 0, Number(row.updated_at) || 0) || Number(row.created_at) || now;
        const rawStatus = String(row.status || "").trim();
        const isWaitingFlag = BUDDY_WAITING_RE.test(rawStatus);
        const isWorkingFlag = !isWaitingFlag && (BUDDY_RUNNING_RE.test(rawStatus) || runningAutoIds.has(sid));
        const isErrorFlag = !isWaitingFlag && !isWorkingFlag && BUDDY_ERROR_RE.test(rawStatus);
        const ageMs = now - updatedMs;
        let wbStatus = "ready";
        if (isWaitingFlag && ageMs < DAY_MS) {
          wbStatus = "waiting";
        } else if (isWorkingFlag && ageMs < 15 * 60_000) {
          wbStatus = "running";
        } else if (isErrorFlag && ageMs < 5 * 60_000) {
          wbStatus = "error";
        }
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
            canStop: wbStatus === "running" || wbStatus === "waiting",
            extra: {
              source: "workbuddy_sqlite",
              hostId: "workbuddy",
              ...(!isWorkingFlag && !isWaitingFlag ? { _logTerminalDone: true } : {}),
            },
          })
        );
      }
    }
  }

  for (const fileItem of scanBuddyProjectFiles(homeDir)) {
    const prev = bySid.get(fileItem.sessionId) || null;
    const needFull = detailTargetId === `workbuddy:${fileItem.sessionId}`;
    const liveHb = liveHeartbeats.get(fileItem.sessionId) || null;
    const parsed = parseBuddyJsonlFile(fileItem.filePath, {
      sessionId: fileItem.sessionId,
      mtimeMs: fileItem.mtimeMs,
      size: fileItem.size,
      needFull,
      existingMeta: prev,
      collabCtx: needFull ? collabCtx : null,
      hostId: prev?.hostId || fileItem.hostId,
      parentSessionId: fileItem.parentSessionId,
      liveHeartbeat: liveHb,
    });
    if (prev) {
      const prevMtime = Number(prev.sourceMtimeMs || prev.mtimeMs || 0);
      const parsedMtime = Number(parsed.sourceMtimeMs || parsed.mtimeMs || 0);
      let mergedStatus = parsed.status;
      let mergedTerminalDone = Boolean(parsed._logTerminalDone);
      if (parsed.status === "waiting") {
        mergedStatus = "waiting";
        mergedTerminalDone = false;
      } else if (prev.status === "waiting" && prevMtime >= parsedMtime - 1000) {
        mergedStatus = "waiting";
        mergedTerminalDone = false;
      } else if (prev.status === "running" && parsed.status === "ready" && (!parsed._logTerminalDone || prevMtime > parsedMtime + 1000)) {
        mergedStatus = "running";
        mergedTerminalDone = false;
      }
      bySid.set(fileItem.sessionId, {
        ...prev,
        ...parsed,
        title: prev.title || parsed.title,
        cwd: prev.cwd || parsed.cwd,
        status: mergedStatus,
        canStop: mergedStatus === "running" || mergedStatus === "waiting",
        ...(mergedTerminalDone ? { _logTerminalDone: true } : { _logTerminalDone: false }),
        mtimeMs: Math.max(Number(prev.mtimeMs) || 0, Number(parsed.mtimeMs) || 0),
        sourcePath: fileItem.filePath,
        sourceMtimeMs: Math.max(prevMtime, parsedMtime),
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
