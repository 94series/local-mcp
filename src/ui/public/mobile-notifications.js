export const MOBILE_NOTIF_MODE_KEY = "lmcp_ui_mobile_notif_mode";
export const DEFAULT_MOBILE_NOTIF_MODE = "action_only";
export const TERMINAL_NOTIFY_COOLDOWN_MS = 30_000;

const VALID_MODES = new Set(["all", "action_only", "off"]);
const URGENT_KINDS = new Set(["approval", "ask_user", "error"]);

export function normalizeMobileNotifMode(raw) {
  const val = String(raw || "").trim().toLowerCase();
  if (VALID_MODES.has(val)) return val;
  return DEFAULT_MOBILE_NOTIF_MODE;
}

export function readStoredMobileNotifMode(storage = typeof localStorage !== "undefined" ? localStorage : null) {
  try {
    return normalizeMobileNotifMode(storage?.getItem?.(MOBILE_NOTIF_MODE_KEY));
  } catch {
    return DEFAULT_MOBILE_NOTIF_MODE;
  }
}

export function isUrgentNotificationKind(kind) {
  return URGENT_KINDS.has(String(kind || "").trim().toLowerCase());
}

export function shouldAllowKindForMode(mode, kind) {
  const normMode = normalizeMobileNotifMode(mode);
  if (normMode === "off") return false;
  if (normMode === "all") return true;
  return isUrgentNotificationKind(kind);
}

function addBoundedSet(set, key, maxEntries) {
  if (!key) return;
  if (set.has(key)) return;
  set.add(key);
  while (set.size > maxEntries) {
    const oldest = set.values().next().value;
    if (oldest === undefined) break;
    set.delete(oldest);
  }
}

function setBoundedMap(map, key, val, maxEntries) {
  if (!key) return;
  if (map.has(key)) {
    map.delete(key);
  }
  map.set(key, val);
  while (map.size > maxEntries) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

export function extractApprovalKey(sessionId, payload) {
  const sid = String(sessionId || "").trim();
  if (!sid || !payload || typeof payload !== "object") return "";
  const perm = payload.pendingPermission;
  if (perm && typeof perm === "object") {
    const id = String(perm.requestId || perm.id || "").trim();
    if (id) return `perm:${sid}:${id}`;
    const desc = String(perm.title || perm.command || perm.toolName || "").trim().slice(0, 80);
    if (desc) return `perm:${sid}:${desc}`;
    return `perm:${sid}:generic`;
  }
  const pq = payload.pendingQuestion;
  if (pq && typeof pq === "object") {
    const id = String(pq.requestId || pq.stepId || pq.id || "").trim();
    if (id) return `q:${sid}:${id}`;
    const qText = String(pq.questions?.[0]?.question || pq.question || "").trim().slice(0, 80);
    if (qText) return `q:${sid}:${qText}`;
    return `q:${sid}:generic`;
  }
  return "";
}

export function extractQuestionKey(question) {
  if (!question || typeof question !== "object") return "";
  const id = String(question.id || "").trim();
  if (id) return `ask:${id}`;
  const scope = String(question.roomId || question.sessionKey || "").trim();
  const title = String(question.title || "").trim().slice(0, 60);
  const createdAt = String(question.createdAt || "").trim();
  if (!scope && !title) return "";
  return `ask:${scope}:${title}:${createdAt}`;
}

function buildTerminalKey(kind, delta, entry) {
  const newestSeq = Number(delta?.newestSeq ?? delta?.totalTurns ?? entry?.lastServerNewestSeq ?? 0) || 0;
  if (kind === "error") {
    const errTask = String(delta?.lastErrorTaskId || entry?.lastServerRunningTaskId || "").trim();
    const errHead = String(delta?.lastError || "").trim().slice(0, 48);
    return `error:${errTask}:${newestSeq}:${errHead}`;
  }
  const taskId = String(entry?.lastServerRunningTaskId || delta?.activeTaskId || "").trim();
  return `done:${taskId}:${newestSeq}`;
}

export function createMobileNotificationGate({
  cooldownMs = TERMINAL_NOTIFY_COOLDOWN_MS,
  maxSeenEntries = 500,
  maxSessions = 400,
  nowFn = () => Date.now(),
} = {}) {
  const sessionState = new Map();
  const seenApprovalKeys = new Set();
  const seenQuestionKeys = new Set();

  function getOrCreateEntry(sid) {
    let entry = sessionState.get(sid);
    if (!entry) {
      entry = {
        lastServerStatus: "",
        sawServerRunning: false,
        lastServerRunningTaskId: "",
        lastServerNewestSeq: 0,
        lastNotifiedTerminalKey: "",
        lastTerminalNotifyAt: 0,
      };
      setBoundedMap(sessionState, sid, entry, maxSessions);
    }
    return entry;
  }

  function syncServerSessionSnapshot(session) {
    if (!session || typeof session !== "object") return;
    const sid = String(session.id || session.sessionId || "").trim();
    if (!sid) return;
    const entry = getOrCreateEntry(sid);
    const status = String(session.status || "").trim();
    const taskId = String(session.activeTaskId || "").trim();
    const newestSeq = Number(session.newestSeq ?? session.totalTurns ?? 0) || 0;

    if (status === "running") {
      entry.sawServerRunning = true;
      if (taskId) entry.lastServerRunningTaskId = taskId;
    } else if (status && status !== "waiting") {
      entry.sawServerRunning = false;
    }
    if (status) entry.lastServerStatus = status;
    if (newestSeq > entry.lastServerNewestSeq) entry.lastServerNewestSeq = newestSeq;

    const approvalKey = extractApprovalKey(sid, session);
    if (approvalKey) {
      addBoundedSet(seenApprovalKeys, approvalKey, maxSeenEntries);
    }
  }

  function syncServerQuestionsSnapshot(questions) {
    if (!Array.isArray(questions)) return;
    for (const q of questions) {
      const key = extractQuestionKey(q);
      if (key) addBoundedSet(seenQuestionKeys, key, maxSeenEntries);
    }
  }

  function evaluateSessionDelta(delta, ctx = {}) {
    if (!delta || typeof delta !== "object") return null;
    const sid = String(delta.sessionId || "").trim();
    if (!sid) return null;

    const mode = normalizeMobileNotifMode(ctx.mode);
    const inBackground = Boolean(ctx.inBackground);
    const viewingSession = Boolean(ctx.viewingSession);
    const fallbackTitle = String(ctx.fallbackTitle || "LocalMCP").trim() || "LocalMCP";
    const copy = ctx.copy && typeof ctx.copy === "object" ? ctx.copy : {};

    const entry = getOrCreateEntry(sid);
    const nextStatus = String(delta.status || entry.lastServerStatus || "ready").trim();
    const nextTaskId = String(delta.activeTaskId || "").trim();
    const newestSeq = Number(delta.newestSeq ?? delta.totalTurns ?? 0) || 0;
    const title = String(delta.title || fallbackTitle || "LocalMCP").trim() || "LocalMCP";

    const approvalKey = extractApprovalKey(sid, delta);
    if (approvalKey && !seenApprovalKeys.has(approvalKey)) {
      addBoundedSet(seenApprovalKeys, approvalKey, maxSeenEntries);
      if (nextStatus === "running") {
        entry.sawServerRunning = true;
        if (nextTaskId) entry.lastServerRunningTaskId = nextTaskId;
      }
      entry.lastServerStatus = nextStatus;
      if (newestSeq > entry.lastServerNewestSeq) entry.lastServerNewestSeq = newestSeq;

      if (inBackground && !viewingSession && shouldAllowKindForMode(mode, "approval")) {
        const approvalText =
          delta.pendingPermission?.title ||
          delta.pendingPermission?.command ||
          delta.pendingQuestion?.questions?.[0]?.question ||
          delta.pendingQuestion?.question ||
          copy.notifApprovalFallback ||
          "Agent task waiting for approval";
        return {
          title,
          body: String(approvalText).trim().slice(0, 140),
          sessionId: sid,
          kind: "approval",
          dedupKey: approvalKey,
        };
      }
      return null;
    }

    if (nextStatus === "running") {
      entry.sawServerRunning = true;
      if (nextTaskId) entry.lastServerRunningTaskId = nextTaskId;
      entry.lastServerStatus = "running";
      if (newestSeq > entry.lastServerNewestSeq) entry.lastServerNewestSeq = newestSeq;
      return null;
    }

    if (nextStatus === "waiting") {
      entry.lastServerStatus = "waiting";
      if (newestSeq > entry.lastServerNewestSeq) entry.lastServerNewestSeq = newestSeq;
      return null;
    }

    const hadConfirmedRunning = Boolean(entry.sawServerRunning);
    const kind = nextStatus === "error" ? "error" : "done";
    const terminalKey = buildTerminalKey(kind, delta, entry);

    entry.sawServerRunning = false;
    entry.lastServerStatus = nextStatus;
    if (newestSeq > entry.lastServerNewestSeq) entry.lastServerNewestSeq = newestSeq;

    if (!hadConfirmedRunning) return null;
    if (terminalKey === entry.lastNotifiedTerminalKey) return null;

    if (!inBackground || viewingSession) {
      entry.lastNotifiedTerminalKey = terminalKey;
      return null;
    }

    if (!shouldAllowKindForMode(mode, kind)) {
      entry.lastNotifiedTerminalKey = terminalKey;
      return null;
    }

    const now = Number(nowFn()) || Date.now();
    if (entry.lastTerminalNotifyAt > 0 && now - entry.lastTerminalNotifyAt < cooldownMs) {
      entry.lastNotifiedTerminalKey = terminalKey;
      return null;
    }

    entry.lastNotifiedTerminalKey = terminalKey;
    entry.lastTerminalNotifyAt = now;
    const body =
      kind === "error"
        ? copy.notifTaskError || "Task ended with error"
        : copy.notifTaskDone || "Task completed";

    return {
      title,
      body: String(body).trim().slice(0, 140),
      sessionId: sid,
      kind,
      dedupKey: terminalKey,
    };
  }

  function evaluateQuestionCreated(question, ctx = {}) {
    if (!question || typeof question !== "object") return null;
    const qKey = extractQuestionKey(question);
    if (!qKey) return null;
    if (seenQuestionKeys.has(qKey)) return null;
    addBoundedSet(seenQuestionKeys, qKey, maxSeenEntries);

    const mode = normalizeMobileNotifMode(ctx.mode);
    const inBackground = Boolean(ctx.inBackground);
    const viewingRoom = Boolean(ctx.viewingRoom);
    const copy = ctx.copy && typeof ctx.copy === "object" ? ctx.copy : {};

    if (!inBackground || viewingRoom) return null;
    if (!shouldAllowKindForMode(mode, "ask_user")) return null;

    const title = String(question.title || copy.notifAskUserTitle || "Action Required").trim();
    const body = String(
      question.contextSummary || question.callerAgent || copy.notifAskUserFallback || "Tap to answer"
    )
      .trim()
      .slice(0, 140);
    const sessionId = String(question.sessionKey || question.roomId || "").trim();

    return {
      title,
      body,
      sessionId,
      kind: "ask_user",
      dedupKey: qKey,
    };
  }

  function reset() {
    sessionState.clear();
    seenApprovalKeys.clear();
    seenQuestionKeys.clear();
  }

  return {
    syncServerSessionSnapshot,
    syncServerQuestionsSnapshot,
    evaluateSessionDelta,
    evaluateQuestionCreated,
    reset,
  };
}
