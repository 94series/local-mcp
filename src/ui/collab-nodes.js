import { sanitizeSensitiveText } from "../agents/store.js";
import { parseInboundCollabHeader } from "./tool-normalizer.js";

const UUID_SESSION_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const GENERIC_PEER_LABELS = new Set([
  "",
  "agent",
  "subagent",
  "assistant",
  "worker",
  "unknown",
  "custom",
  "auto",
]);
const KNOWN_SESSION_ENGINES = new Set([
  "antigravity",
  "ag",
  "codex",
  "claude",
  "cursor",
  "dsh",
  "opencode",
  "mimo",
  "gemini",
  "workbuddy",
  "zcode",
  "openclaw",
  "hermes",
  "factory",
  "accio",
  "pi",
]);

function normalizePeerEngine(raw) {
  const clean = String(raw || "").trim().toLowerCase();
  if (clean === "ag") return "antigravity";
  return clean;
}

function parseSessionKeyRef(raw) {
  const str = String(raw || "").trim();
  if (!str) return { engine: "", sessionId: "" };
  const idx = str.indexOf(":");
  if (idx > 0) {
    const pfx = str.slice(0, idx).trim().toLowerCase();
    const rest = str.slice(idx + 1).trim();
    if (KNOWN_SESSION_ENGINES.has(pfx) && rest) {
      return { engine: normalizePeerEngine(pfx), sessionId: rest };
    }
  }
  if (UUID_SESSION_RE.test(str)) {
    return { engine: "", sessionId: str };
  }
  return { engine: "", sessionId: "" };
}

function isUsablePeerTitle(raw, sessionId = "") {
  const clean = String(raw || "").trim();
  if (!clean) return false;
  const lower = clean.toLowerCase();
  if (GENERIC_PEER_LABELS.has(lower)) return false;
  if (sessionId && lower === String(sessionId).trim().toLowerCase()) return false;
  return true;
}

function isNavigableSessionId(sid) {
  const clean = String(sid || "").trim();
  if (!clean) return false;
  const lower = clean.toLowerCase();
  if (GENERIC_PEER_LABELS.has(lower)) return false;
  if (/^(?:tsk|task)_/i.test(clean)) return false;
  if (UUID_SESSION_RE.test(clean)) return true;
  return /^[a-zA-Z0-9][a-zA-Z0-9_-]{7,127}$/.test(clean);
}

function shortSessionLabel(engine, sessionId) {
  const eng = normalizePeerEngine(engine);
  const sid = String(sessionId || "").trim();
  if (eng && sid) return `${eng}:${sid.slice(0, 8)}`;
  return sid ? sid.slice(0, 12) : eng || "agent";
}

function summarizeText(raw, maxLen = 64) {
  const clean = String(raw || "").replace(/\s+/g, " ").trim();
  if (!clean) return "";
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}...` : clean;
}

function hasCompletion(status, result) {
  return !result?.steered && /^(completed|done)$/i.test(status || "");
}

function taskReply(task) {
  const result = task?.result;
  if (!hasCompletion(task?.status, result)) return "";
  const text = result?.summary || result?.text;
  return typeof text === "string" ? sanitizeSensitiveText(text).trim().slice(0, 320) : "";
}

function mapRemoteTaskStatus(rawStatus) {
  const s = String(rawStatus || "").trim().toLowerCase();
  if (s === "working" || s === "running" || s === "in_progress") return "running";
  if (s === "input_required" || s === "waiting") return "waiting";
  if (s === "failed" || s === "error" || s === "cancelled" || s === "declined") return "error";
  if (s === "completed" || s === "done" || s === "ok") return "ok";
  return "";
}

/**
 * Build a fast cross-session lookup index and sidebar collaboration badges
 * from discovered sessions, agentHub tasks, and registered agents.
 */
export function buildSessionCollaborationContext({ sessions = [], tasks = [], registered = [] } = {}) {
  const sessionsById = new Map();
  const sessionsByIdLower = new Map();
  const sessionsBySid = new Map();
  const sessionsBySidLower = new Map();
  const shortIndex = new Map();
  const registeredByAgentId = new Map();
  const tasksById = new Map();
  const hintTitleByRef = new Map();

  for (const s of Array.isArray(sessions) ? sessions : []) {
    if (!s?.id) continue;
    const entry = {
      id: s.id,
      sessionId: s.sessionId || s.id,
      engine: normalizePeerEngine(s.engine || ""),
      title: s.title || s.sessionId || s.id,
      status: s.status || "ready",
      updatedAt: s.updatedAt || "",
      mtimeMs: Number(s.mtimeMs) || Date.parse(s.updatedAt || 0) || 0,
      createdMs: Date.parse(s.createdAt || "") || Number(s.mtimeMs) || Date.parse(s.updatedAt || 0) || 0,
      nativeTopLevel: Boolean(s._nativeTopLevel),
      subagentAuthoritative: Boolean(s._subagentAuthoritative),
      hasSubagentInbound: Boolean(s.inboundCollabHint?.isSubagent),
    };
    sessionsById.set(entry.id, entry);
    sessionsByIdLower.set(entry.id.toLowerCase(), entry);
    if (entry.sessionId && !sessionsBySid.has(entry.sessionId)) {
      sessionsBySid.set(entry.sessionId, entry);
    }
    if (entry.sessionId && !sessionsBySidLower.has(entry.sessionId.toLowerCase())) {
      sessionsBySidLower.set(entry.sessionId.toLowerCase(), entry);
    }
    const shortPref = `${entry.engine}:${entry.sessionId.slice(0, 8)}`.toLowerCase();
    if (!shortIndex.has(shortPref)) shortIndex.set(shortPref, entry);
    if (entry.engine === "antigravity") {
      const agPref = `ag:${entry.sessionId.slice(0, 8)}`.toLowerCase();
      if (!shortIndex.has(agPref)) shortIndex.set(agPref, entry);
    }
    for (const outHint of Array.isArray(s.outboundCollabHints) ? s.outboundCollabHints : []) {
      const ref = String(outHint?.targetRef || "").trim();
      const hintTitle = String(outHint?.title || "").trim();
      if (!ref || !isUsablePeerTitle(hintTitle, ref)) continue;
      const lowerHintRef = ref.toLowerCase();
      if (!hintTitleByRef.has(lowerHintRef)) hintTitleByRef.set(lowerHintRef, hintTitle);
      const parsedRef = parseSessionKeyRef(ref);
      if (parsedRef.sessionId) {
        const lowerSid = parsedRef.sessionId.toLowerCase();
        if (!hintTitleByRef.has(lowerSid)) hintTitleByRef.set(lowerSid, hintTitle);
      }
    }
  }

  for (const r of Array.isArray(registered) ? registered : []) {
    if (!r?.agentId) continue;
    registeredByAgentId.set(String(r.agentId).toLowerCase(), r);
  }

  for (const t of Array.isArray(tasks) ? tasks : []) {
    if (!t?.taskId) continue;
    tasksById.set(String(t.taskId), t);
  }

  function resolveSessionRef(rawRef, hintEngine = "") {
    const ref = String(rawRef || "").trim();
    const engHint = normalizePeerEngine(hintEngine);
    if (!ref) return null;

    if (sessionsById.has(ref)) {
      return { ...sessionsById.get(ref), canNavigate: true };
    }
    const lowerRef = ref.toLowerCase();
    if (sessionsByIdLower.has(lowerRef)) {
      return { ...sessionsByIdLower.get(lowerRef), canNavigate: true };
    }
    if (sessionsBySid.has(ref)) {
      return { ...sessionsBySid.get(ref), canNavigate: true };
    }
    if (sessionsBySidLower.has(lowerRef)) {
      return { ...sessionsBySidLower.get(lowerRef), canNavigate: true };
    }
    if (engHint && sessionsByIdLower.has(`${engHint}:${lowerRef}`)) {
      return { ...sessionsByIdLower.get(`${engHint}:${lowerRef}`), canNavigate: true };
    }

    if (shortIndex.has(lowerRef)) {
      return { ...shortIndex.get(lowerRef), canNavigate: true };
    }

    const colonIdx = ref.indexOf(":");
    if (colonIdx > 0) {
      const pfxEngine = ref.slice(0, colonIdx).toLowerCase();
      const pfxSid = ref.slice(colonIdx + 1).trim();
      const normEngine = pfxEngine === "ag" ? "antigravity" : pfxEngine;
      if (sessionsById.has(`${normEngine}:${pfxSid}`)) {
        return { ...sessionsById.get(`${normEngine}:${pfxSid}`), canNavigate: true };
      }
      if (pfxSid.length >= 6) {
        for (const s of sessionsById.values()) {
          if (s.engine === normEngine && s.sessionId.toLowerCase().startsWith(pfxSid.toLowerCase())) {
            return { ...s, canNavigate: true };
          }
        }
      }
    }

    const reg = registeredByAgentId.get(lowerRef);
    if (reg) {
      const regEngine = String(reg.engine || engHint || "custom").toLowerCase();
      const targetSid = String(reg.targetId || "").trim();
      if (targetSid && sessionsById.has(`${regEngine}:${targetSid}`)) {
        return { ...sessionsById.get(`${regEngine}:${targetSid}`), canNavigate: true };
      }
      if (targetSid && sessionsBySid.has(targetSid)) {
        return { ...sessionsBySid.get(targetSid), canNavigate: true };
      }
      return {
        id: targetSid ? `${regEngine}:${targetSid}` : `agent:${reg.agentId}`,
        sessionId: targetSid || reg.agentId,
        engine: regEngine,
        title: reg.agentId,
        status: reg.status === "busy" ? "running" : "ready",
        canNavigate: false,
      };
    }

    return null;
  }

  // Build sidebar collaboration summaries per session from hub tasks + scanned session hints
  const collabSummaryBySession = new Map();
  const recordedEdgeKeys = new Set();
  const ensureSummary = (sid) => {
    let cur = collabSummaryBySession.get(sid);
    if (!cur) {
      cur = { dispatchedCount: 0, runningCount: 0, receivedCount: 0, peers: [], _peerIds: new Set() };
      collabSummaryBySession.set(sid, cur);
    }
    return cur;
  };

  const recordEdge = ({ fromResolved, fromRaw = "", fromEngine = "", toResolved, toRaw = "", toEngine = "", toFallbackTitle = "", status = "ok", dedupeKey = "" }) => {
    const taskUiState = mapRemoteTaskStatus(status) || "ok";
    const isRunning = taskUiState === "running" || taskUiState === "waiting";
    const toPeerKey = toResolved?.id || toRaw;
    const fromPeerKey = fromResolved?.id || fromRaw;
    if (dedupeKey && recordedEdgeKeys.has(dedupeKey)) return;
    if (dedupeKey) recordedEdgeKeys.add(dedupeKey);

    if (fromResolved?.canNavigate && fromResolved.id !== toResolved?.id) {
      const outEdge = `out:${fromResolved.id}->${toPeerKey}`;
      const isHint = !dedupeKey;
      if (!isHint || !recordedEdgeKeys.has(outEdge)) {
        recordedEdgeKeys.add(outEdge);
        const sum = ensureSummary(fromResolved.id);
        sum.dispatchedCount += 1;
        if (isRunning) sum.runningCount += 1;
        if (toPeerKey && !sum._peerIds.has(toPeerKey) && sum.peers.length < 4) {
          sum._peerIds.add(toPeerKey);
          sum.peers.push({
            id: toResolved?.id || "",
            title: toResolved?.title || toFallbackTitle || toRaw,
            engine: toResolved?.engine || toEngine || "custom",
            direction: "outbound",
            status: taskUiState,
          });
        }
      }
    }

    if (toResolved?.canNavigate && toResolved.id !== fromResolved?.id) {
      const inEdge = `in:${toResolved.id}<-${fromPeerKey}`;
      const isHint = !dedupeKey;
      if (!isHint || !recordedEdgeKeys.has(inEdge)) {
        recordedEdgeKeys.add(inEdge);
        const sum = ensureSummary(toResolved.id);
        sum.receivedCount += 1;
        if (fromPeerKey && !sum._peerIds.has(fromPeerKey) && sum.peers.length < 4) {
          sum._peerIds.add(fromPeerKey);
          sum.peers.push({
            id: fromResolved?.id || "",
            title: fromResolved?.title || fromRaw,
            engine: fromResolved?.engine || fromEngine || "",
            direction: "inbound",
            status: taskUiState,
          });
        }
      }
    }
  };

  for (const t of Array.isArray(tasks) ? tasks : []) {
    const fromRaw = String(t.fromSession || t.fromAgent || "").trim();
    const toRaw = t.sessionId ? `${t.engine || "custom"}:${t.sessionId}` : String(t.targetAgent || "").trim();
    const fromResolved = fromRaw && fromRaw !== "web-ui" && fromRaw !== "external" ? resolveSessionRef(fromRaw) : null;
    const toResolved = toRaw ? resolveSessionRef(toRaw, t.engine) : null;
    const isRealCrossSession = Boolean(
      (fromResolved && toResolved && fromResolved.id !== toResolved.id) ||
        (fromRaw && fromRaw !== "web-ui" && fromRaw !== "external" && toResolved)
    );
    if (!isRealCrossSession) continue;

    recordEdge({
      fromResolved,
      fromRaw,
      toResolved,
      toRaw,
      toEngine: t.engine,
      toFallbackTitle: t.title,
      status: t.status,
      dedupeKey: t.taskId ? `task:${t.taskId}` : "",
    });
  }

  // Fallback for historical/offline sessions scanned from disk
  for (const s of Array.isArray(sessions) ? sessions : []) {
    if (!s?.id) continue;
    const toResolved = { ...s, canNavigate: true };
    const inHint = s.inboundCollabHint?.fromRef ? s.inboundCollabHint : null;
    if (inHint?.fromRef) {
      const fromResolved = resolveSessionRef(inHint.fromRef, inHint.fromEngine);
      recordEdge({
        fromResolved,
        fromRaw: inHint.fromRef,
        fromEngine: inHint.fromEngine || "",
        toResolved,
        toRaw: s.id,
        toEngine: s.engine || "",
        toFallbackTitle: s.title || s.id,
        status: s.status,
      });
    }
    for (const outHint of Array.isArray(s.outboundCollabHints) ? s.outboundCollabHints : []) {
      if (!outHint?.targetRef) continue;
      const peerResolved = resolveSessionRef(outHint.targetRef, outHint.peerEngine);
      if (peerResolved?.id === s.id) continue;
      recordEdge({
        fromResolved: toResolved,
        fromRaw: s.id,
        fromEngine: s.engine || "",
        toResolved: peerResolved,
        toRaw: outHint.targetRef,
        toEngine: outHint.peerEngine || "",
        toFallbackTitle: outHint.targetRef,
        status: peerResolved?.status || s.status,
      });
    }
  }

  const subagentParentByChild = new Map();
  const subagentsByParent = new Map();
  const unlinkSubagent = (childId) => {
    const parentRec = subagentParentByChild.get(childId);
    if (!parentRec) return;
    subagentParentByChild.delete(childId);
    const childMap = subagentsByParent.get(parentRec.parentId);
    if (childMap) {
      childMap.delete(childId);
      if (childMap.size === 0) subagentsByParent.delete(parentRec.parentId);
    }
  };
  const linkSubagent = (parentEntry, childEntry) => {
    if (!parentEntry?.id || !childEntry?.id || parentEntry.id === childEntry.id) return;
    if (childEntry.nativeTopLevel) return;
    if (!subagentParentByChild.has(childEntry.id)) {
      subagentParentByChild.set(childEntry.id, {
        parentId: parentEntry.id,
        parentTitle: parentEntry.title || parentEntry.sessionId || parentEntry.id,
        parentEngine: parentEntry.engine || "",
      });
    }
    let childMap = subagentsByParent.get(parentEntry.id);
    if (!childMap) {
      childMap = new Map();
      subagentsByParent.set(parentEntry.id, childMap);
    }
    if (!childMap.has(childEntry.id)) {
      childMap.set(childEntry.id, {
        id: childEntry.id,
        sessionId: childEntry.sessionId || childEntry.id,
        engine: childEntry.engine || "",
        title: childEntry.title || childEntry.sessionId || childEntry.id,
        status: childEntry.status || "ready",
        updatedAt: childEntry.updatedAt || "",
        mtimeMs: Number(childEntry.mtimeMs) || 0,
      });
    }
  };

  for (const s of Array.isArray(sessions) ? sessions : []) {
    if (!s?.id) continue;
    const childEntry = sessionsById.get(s.id) || s;
    if (!childEntry.nativeTopLevel) {
      const inHint = s.inboundCollabHint?.fromRef ? s.inboundCollabHint : null;
      if (inHint?.isSubagent && inHint.fromRef) {
        const parentResolved = resolveSessionRef(inHint.fromRef, inHint.fromEngine || s.engine);
        if (parentResolved?.canNavigate && parentResolved.id !== s.id) {
          linkSubagent(parentResolved, childEntry);
        }
      } else if (s.isSubagent && s.parentSessionId) {
        const parentResolved = resolveSessionRef(s.parentSessionId, s.parentEngine || s.engine);
        if (parentResolved?.canNavigate && parentResolved.id !== s.id) {
          linkSubagent(parentResolved, childEntry);
        }
      }
    }
    for (const outHint of Array.isArray(s.outboundCollabHints) ? s.outboundCollabHints : []) {
      if (!outHint?.isSubagent || !outHint?.targetRef) continue;
      const childResolved = resolveSessionRef(outHint.targetRef, outHint.peerEngine || s.engine);
      if (!childResolved?.canNavigate || childResolved.id === s.id) continue;
      if (childResolved.nativeTopLevel) continue;
      if (childResolved.subagentAuthoritative && !childResolved.hasSubagentInbound) continue;
      linkSubagent(childEntry, childResolved);
    }
  }

  // Strict cycle-breaking & orphan-ancestor protection:
  // Never allow mutual cycles (A <-> B) or missing roots to hide sessions from the sidebar.
  let cycleRemoved = true;
  while (cycleRemoved) {
    cycleRemoved = false;
    for (const startId of Array.from(subagentParentByChild.keys())) {
      const pathNodes = [];
      const idxByNode = new Map();
      let cur = startId;
      while (cur && subagentParentByChild.has(cur)) {
        if (idxByNode.has(cur)) {
          const cycleSlice = pathNodes.slice(idxByNode.get(cur));
          let promoteId = cycleSlice[0];
          let bestScore = -Infinity;
          for (const cid of cycleSlice) {
            const ent = sessionsById.get(cid);
            const score =
              (ent?.nativeTopLevel ? 1000 : 0) +
              (!ent?.hasSubagentInbound ? 100 : 0) +
              (ent?.createdMs ? -ent.createdMs / 1e13 : 0);
            if (score > bestScore || (score === bestScore && cid < promoteId)) {
              bestScore = score;
              promoteId = cid;
            }
          }
          unlinkSubagent(promoteId);
          cycleRemoved = true;
          break;
        }
        idxByNode.set(cur, pathNodes.length);
        pathNodes.push(cur);
        cur = subagentParentByChild.get(cur)?.parentId || "";
      }
      if (cycleRemoved) break;
    }
  }
  for (const childId of Array.from(subagentParentByChild.keys())) {
    let cur = childId;
    let steps = 0;
    const maxSteps = sessionsById.size + 2;
    while (cur && subagentParentByChild.has(cur) && steps < maxSteps) {
      cur = subagentParentByChild.get(cur)?.parentId || "";
      steps += 1;
    }
    if (!cur || !sessionsById.has(cur) || steps >= maxSteps) {
      unlinkSubagent(childId);
    }
  }

  for (const [parentId, childMap] of subagentsByParent.entries()) {
    const items = Array.from(childMap.values())
      .sort((a, b) => {
        const aAct = a.status === "running" || a.status === "waiting" ? 1 : 0;
        const bAct = b.status === "running" || b.status === "waiting" ? 1 : 0;
        if (aAct !== bAct) return bAct - aAct;
        return (b.mtimeMs || 0) - (a.mtimeMs || 0);
      })
      .map(({ mtimeMs: _ignoreMtime, ...rest }) => rest);
    const runningSubagentCount = items.filter((c) => c.status === "running" || c.status === "waiting").length;
    const sum = ensureSummary(parentId);
    sum.subagents = items.slice(0, 24);
    sum.subagentCount = items.length;
    sum.runningSubagentCount = runningSubagentCount;
    if (runningSubagentCount > sum.runningCount) {
      sum.runningCount = runningSubagentCount;
    }
  }

  for (const [sid, sum] of collabSummaryBySession.entries()) {
    delete sum._peerIds;
    collabSummaryBySession.set(sid, sum);
  }

  return {
    sessionsById,
    sessionsBySid,
    tasksById,
    registeredByAgentId,
    hintTitleByRef,
    resolveSessionRef,
    collabSummaryBySession,
    subagentParentByChild,
    subagentsByParent,
  };
}

/**
 * Merge repeated cross-session dispatch / notify / result polling steps within
 * a single turn's process group into unified collaboration nodes.
 */
export function mergeCollabStepsInTurn(steps, collabCtx = null, { currentSessionId = "" } = {}) {
  const inputSteps = Array.isArray(steps) ? steps : [];
  if (!inputSteps.length) return [];

  const parentParsed = parseSessionKeyRef(currentSessionId);
  const parentEngine = parentParsed.engine;
  const currentSubagentsBySid = new Map();
  const parentSubMap = currentSessionId && collabCtx?.subagentsByParent?.get(currentSessionId);
  if (parentSubMap && typeof parentSubMap.values === "function") {
    for (const sub of parentSubMap.values()) {
      if (!sub) continue;
      if (sub.sessionId) currentSubagentsBySid.set(String(sub.sessionId).toLowerCase(), sub);
      if (sub.id) currentSubagentsBySid.set(String(sub.id).toLowerCase(), sub);
    }
  }
  const turnTitleBySid = new Map();
  const taskToPeer = new Map();
  const groupByPeer = new Map();
  const out = [];

  for (const step of inputSteps) {
    if (!step || step.stepKind !== "tool" || !step.collab) {
      out.push(step);
      continue;
    }

    const baseCollab = step.collab;
    const calls =
      Array.isArray(baseCollab.extraCalls) && baseCollab.extraCalls.length > 0
        ? [baseCollab, ...baseCollab.extraCalls]
        : [baseCollab];
    const baseStepId = step.stepId || step.id || "";
    const baseId = step.id || step.stepId || "";

    for (let callIdx = 0; callIdx < calls.length; callIdx += 1) {
      const c = calls[callIdx];
      if (!c) continue;
      const effId = calls.length > 1 && baseId ? `${baseId}__p${callIdx + 1}` : baseId;
      const effStepId = calls.length > 1 && baseStepId ? `${baseStepId}__p${callIdx + 1}` : baseStepId;

      const taskRecord = c.taskId && collabCtx?.tasksById ? collabCtx.tasksById.get(c.taskId) : null;
      const targetParsed = parseSessionKeyRef(c.targetRef);
      const sidParsed = parseSessionKeyRef(c.sessionId);
      const effectiveSid =
        sidParsed.sessionId ||
        String(c.sessionId || "").trim() ||
        String(taskRecord?.sessionId || "").trim() ||
        targetParsed.sessionId ||
        "";
      const explicitEngine = normalizePeerEngine(
        c.engine || taskRecord?.engine || sidParsed.engine || targetParsed.engine || ""
      );
      const effectiveEngine =
        explicitEngine || (effectiveSid && isNavigableSessionId(effectiveSid) && parentEngine ? parentEngine : "");
      const effectiveTarget =
        (effectiveSid && effectiveEngine ? `${effectiveEngine}:${effectiveSid}` : "") ||
        c.targetRef ||
        taskRecord?.targetAgent ||
        "";
      const effectiveFrom = c.fromRef || "";
      const primaryRef = c.direction === "inbound" ? effectiveFrom || effectiveTarget : effectiveTarget || effectiveFrom;

      let resolved = collabCtx?.resolveSessionRef ? collabCtx.resolveSessionRef(primaryRef, effectiveEngine) : null;
      if (!resolved && effectiveSid && collabCtx?.resolveSessionRef) {
        resolved = collabCtx.resolveSessionRef(effectiveSid, effectiveEngine);
      }
      if (!resolved && effectiveSid) {
        const subHit =
          currentSubagentsBySid.get(effectiveSid.toLowerCase()) ||
          (effectiveEngine ? currentSubagentsBySid.get(`${effectiveEngine}:${effectiveSid}`.toLowerCase()) : null);
        if (subHit?.id) {
          resolved = { ...subHit, canNavigate: true };
        }
      }

      if (effectiveSid && isUsablePeerTitle(c.title, effectiveSid)) {
        turnTitleBySid.set(effectiveSid.toLowerCase(), c.title.trim());
      }

      const syntheticPeerId =
        effectiveSid &&
        isNavigableSessionId(effectiveSid) &&
        effectiveEngine &&
        !GENERIC_PEER_LABELS.has(effectiveEngine)
          ? `${effectiveEngine}:${effectiveSid}`
          : "";
      const resolvedPeerId =
        resolved?.canNavigate && resolved.id && resolved.id !== currentSessionId
          ? resolved.id
          : syntheticPeerId && syntheticPeerId !== currentSessionId
          ? syntheticPeerId
          : "";

      let peerKey = "";
      if (c.taskId && taskToPeer.has(c.taskId)) {
        peerKey = taskToPeer.get(c.taskId);
      } else if (resolved?.id) {
        peerKey = `sess:${resolved.id}`;
      } else if (resolvedPeerId) {
        peerKey = `sess:${resolvedPeerId}`;
      } else if (effectiveSid) {
        peerKey = `sess:${effectiveEngine || "agent"}:${effectiveSid}`;
      } else if (primaryRef) {
        peerKey = `ref:${primaryRef.toLowerCase()}`;
      } else if (c.taskId) {
        peerKey = `task:${c.taskId}`;
      } else {
        peerKey = `role:${(c.title || step.name || "agent").toLowerCase()}`;
      }

      if (c.taskId) {
        taskToPeer.set(c.taskId, peerKey);
      }

      const inheritedHintTitle =
        (effectiveSid ? turnTitleBySid.get(effectiveSid.toLowerCase()) : "") ||
        (resolvedPeerId ? collabCtx?.hintTitleByRef?.get(resolvedPeerId.toLowerCase()) : "") ||
        (effectiveSid ? collabCtx?.hintTitleByRef?.get(effectiveSid.toLowerCase()) : "") ||
        (primaryRef ? collabCtx?.hintTitleByRef?.get(primaryRef.toLowerCase()) : "") ||
        "";

      let bucket = groupByPeer.get(peerKey);
      if (!bucket) {
        const peerId = resolvedPeerId;
        const peerSessionId = resolved?.sessionId || effectiveSid || "";
        const peerEngine =
          normalizePeerEngine(resolved?.engine || effectiveEngine) || (c.actionKind === "subagent" ? "subagent" : "");
        const peerTitle =
          (isUsablePeerTitle(resolved?.title, resolved?.sessionId) ? resolved.title : "") ||
          (isUsablePeerTitle(c.title, peerSessionId) ? c.title : "") ||
          (isUsablePeerTitle(inheritedHintTitle, peerSessionId) ? inheritedHintTitle : "") ||
          (taskRecord?.title && !String(taskRecord.title).startsWith("Task ") && isUsablePeerTitle(taskRecord.title, peerSessionId)
            ? taskRecord.title
            : "") ||
          (resolved?.title && !GENERIC_PEER_LABELS.has(String(resolved.title).trim().toLowerCase()) ? resolved.title : "") ||
          (peerSessionId ? shortSessionLabel(peerEngine, peerSessionId) : "") ||
          primaryRef ||
          shortSessionLabel(peerEngine, peerSessionId) ||
          step.name;

        bucket = {
          stepKind: "collab",
          id: effId,
          stepId: effStepId,
          name: "agent_collab",
          canonicalName: "agent_collab",
          category: "agent",
          variant: "agent",
          title: peerTitle,
          target: peerTitle,
          summary: peerTitle,
          suffix: "",
          stats: {},
          diffAdded: 0,
          diffRemoved: 0,
          exitCode: null,
          durationMs: 0,
          status: step.status === "error" ? "error" : step.status === "running" ? "running" : "ok",
          isDiff: false,
          time: step.time || "",
          _events: [],
          _actions: new Set(),
          _directions: new Set(),
          _collab: {
            peerKey,
            direction: c.direction || "outbound",
            peerId,
            peerSessionId,
            peerEngine,
            peerTitle,
            peerAgentLabel: primaryRef || shortSessionLabel(peerEngine, peerSessionId),
            taskId: c.taskId || "",
            status: "ok",
            canNavigate: Boolean(peerId),
            callCount: 0,
            dispatchCount: 0,
            notifyCount: 0,
            pollCount: 0,
            promptPreview: c.promptPreview || "",
            resultPreview: "",
          },
        };
        groupByPeer.set(peerKey, bucket);
        out.push(bucket);
      }

      const meta = bucket._collab;
      meta.callCount += 1;
      if (c.actionKind === "dispatch" || c.actionKind === "subagent") meta.dispatchCount += 1;
      else if (c.actionKind === "notify") meta.notifyCount += 1;
      else if (c.actionKind === "result") meta.pollCount += 1;
      if (c.actionKind) bucket._actions.add(c.actionKind);
      if (c.direction) bucket._directions.add(c.direction);

      const sameTask = Boolean(c.taskId && c.taskId === meta.taskId);
      if (c.taskId) meta.taskId = c.taskId;
      else if (c.actionKind === "notify" || c.actionKind === "dispatch") meta.taskId = "";
      if (!meta.peerId && resolvedPeerId) {
        meta.peerId = resolvedPeerId;
        meta.canNavigate = true;
      }
      if (!meta.peerSessionId && (resolved?.sessionId || effectiveSid)) {
        meta.peerSessionId = resolved?.sessionId || effectiveSid;
      }
      if (!meta.peerEngine && (resolved?.engine || effectiveEngine)) {
        meta.peerEngine = normalizePeerEngine(resolved?.engine || effectiveEngine);
      }
      const upgradedTitle =
        (isUsablePeerTitle(resolved?.title, resolved?.sessionId) ? resolved.title : "") ||
        (isUsablePeerTitle(inheritedHintTitle, meta.peerSessionId) ? inheritedHintTitle : "") ||
        (isUsablePeerTitle(c.title, meta.peerSessionId) ? c.title : "");
      if (
        upgradedTitle &&
        (!isUsablePeerTitle(meta.peerTitle, meta.peerSessionId) ||
          meta.peerTitle === meta.peerAgentLabel ||
          meta.peerTitle === shortSessionLabel(meta.peerEngine, meta.peerSessionId) ||
          (resolved?.title && meta.peerTitle === c.title))
      ) {
        meta.peerTitle = upgradedTitle;
        bucket.title = upgradedTitle;
        bucket.target = upgradedTitle;
        bucket.summary = upgradedTitle;
      }
      if (c.promptPreview) {
        meta.promptPreview = sanitizeSensitiveText(c.promptPreview);
        meta.replyPreview = "";
        meta.inboundPreview = "";
      }
      if (c.inboundPreview) {
        if (meta.promptPreview && sameTask) meta.replyPreview = sanitizeSensitiveText(c.inboundPreview);
        else meta.inboundPreview = sanitizeSensitiveText(c.inboundPreview);
      }
      if (c.replyPreview && step.status !== "error") meta.replyPreview = sanitizeSensitiveText(c.replyPreview);
      if (step.durationMs > 0) bucket.durationMs += step.durationMs;
      if (step.time) bucket.time = step.time;

      if (step.outputPreview && (c.actionKind === "result" || c.actionKind === "subagent" || c.actionKind === "inbox")) {
        meta.resultPreview = summarizeText(step.outputPreview, 140);
      }

      bucket._events.push({
        stepId: effStepId,
        name: step.name || "agent_collab",
        actionKind: c.actionKind || "collab",
        summary: c.title || c.targetRef || step.summary || step.name || "",
        status: step.status || "ok",
        durationMs: step.durationMs || 0,
        time: step.time || "",
        inputPreview: c.callInputPreview || step.inputPreview || "",
        outputPreview: step.outputPreview || "",
      });

      // Update live remote status
      const liveTaskStatus = taskRecord ? mapRemoteTaskStatus(taskRecord.status) : "";
      const outStatus = mapRemoteTaskStatus(c.remoteTaskStatus);
      const childLiveStatus =
        resolved?.status === "waiting"
          ? "waiting"
          : resolved?.status === "running"
          ? "running"
          : "";
      if (liveTaskStatus) {
        meta.status = liveTaskStatus;
      } else if (outStatus) {
        meta.status = outStatus;
      } else if (childLiveStatus && (c.isSubagentDispatch || (meta.dispatchCount > 0 && meta.pollCount === 0))) {
        meta.status = childLiveStatus;
      } else if (step.status === "running") {
        meta.status = "running";
      } else if (step.status === "error") {
        meta.status = "error";
      } else {
        meta.status = "ok";
      }
      // A successful tool call only acknowledges dispatch. Completion needs a task receipt.
      const receipt = liveTaskStatus ? taskRecord.status : c.remoteTaskStatus;
      if (step.status === "error" || outStatus === "error") meta.status = "error";
      meta.taskCompleted = meta.status === "ok" && hasCompletion(receipt, taskRecord?.result);
      if (meta.taskCompleted) meta.replyPreview = taskReply(taskRecord) || meta.replyPreview;
      bucket.status = meta.status === "waiting" ? "running" : meta.status;
    }
  }

  for (const node of out) {
    if (node?.stepKind !== "collab") continue;
    const meta = node._collab;
    if (node._directions.has("inbound") && node._directions.has("outbound")) {
      meta.direction = "roundtrip";
    } else if (node._directions.has("inbound")) {
      meta.direction = "inbound";
    } else if (meta.notifyCount > 0 && meta.dispatchCount > 0) {
      meta.direction = "roundtrip";
    }
    const events = node._events;
    const rawDetailSize = events.reduce(
      (sum, ev) => sum + Buffer.byteLength(ev.inputPreview || "", "utf8") + Buffer.byteLength(ev.outputPreview || "", "utf8"),
      0
    );
    node.collab = {
      ...meta,
      events,
    };
    node.stats = {
      callCount: meta.callCount,
      pollCount: meta.pollCount,
      notifyCount: meta.notifyCount,
      dispatchCount: meta.dispatchCount,
    };
    if (meta.callCount > 1) {
      node.suffix = `${meta.callCount} calls`;
    }
    node.payloadBytes = rawDetailSize;
    node.hasDetail = events.some((ev) => Boolean(ev.inputPreview || ev.outputPreview));
    delete node._events;
    delete node._actions;
    delete node._directions;
    delete node._collab;
  }

  return out;
}

/**
 * Re-hydrate cached timeline collaboration cards against live collabCtx (resolving newly discovered
 * subagent titles, navigable peerIds, and inherited Role titles across turns).
 */
export function hydrateTimelineCollabNodes(timeline, collabCtx = null, { currentSessionId = "" } = {}) {
  if (!Array.isArray(timeline) || timeline.length === 0) return timeline;

  const parentEngine = parseSessionKeyRef(currentSessionId).engine;
  const subagentBySid = new Map();
  const parentSubMap = currentSessionId && collabCtx?.subagentsByParent?.get(currentSessionId);
  if (parentSubMap && typeof parentSubMap.values === "function") {
    for (const sub of parentSubMap.values()) {
      if (!sub) continue;
      if (sub.sessionId) subagentBySid.set(String(sub.sessionId).toLowerCase(), sub);
      if (sub.id) subagentBySid.set(String(sub.id).toLowerCase(), sub);
    }
  }

  const seenTitleBySid = new Map();
  const extractSidFromCollab = (c) => {
    const candidates = [c.peerSessionId, c.peerId, c.peerAgentLabel];
    if (Array.isArray(c.events)) {
      for (const ev of c.events) {
        if (ev?.summary) candidates.push(ev.summary);
      }
    }
    for (const cand of candidates) {
      const parsed = parseSessionKeyRef(cand);
      if (parsed.sessionId) return parsed;
    }
    return { engine: "", sessionId: "" };
  };

  // First pass: collect real role/titles associated with subagent session IDs across turns
  for (const turn of timeline) {
    if (!turn || turn.kind !== "process_group") continue;
    for (const st of Array.isArray(turn.steps) ? turn.steps : []) {
      if (st?.stepKind !== "collab" || !st.collab) continue;
      const c = st.collab;
      const extracted = extractSidFromCollab(c);
      const sid = extracted.sessionId || String(c.peerSessionId || "").trim();
      const titleCand = String(c.peerTitle || st.title || "").trim();
      if (
        sid &&
        isUsablePeerTitle(titleCand, sid) &&
        titleCand !== shortSessionLabel(c.peerEngine || extracted.engine || parentEngine, sid)
      ) {
        if (!seenTitleBySid.has(sid.toLowerCase())) {
          seenTitleBySid.set(sid.toLowerCase(), titleCand);
        }
      }
    }
  }

  const hydrateStep = (step) => {
    if (!step || step.stepKind !== "collab" || !step.collab) return step;
    const c = step.collab;
    const extracted = extractSidFromCollab(c);
    const sid = extracted.sessionId || String(c.peerSessionId || "").trim();
    const eng =
      normalizePeerEngine(c.peerEngine || extracted.engine || "") ||
      (sid && isNavigableSessionId(sid) && parentEngine ? parentEngine : "");

    let resolved = null;
    if (collabCtx?.resolveSessionRef) {
      if (c.peerId) resolved = collabCtx.resolveSessionRef(c.peerId, eng);
      if (!resolved && sid && eng) resolved = collabCtx.resolveSessionRef(`${eng}:${sid}`, eng);
      if (!resolved && sid) resolved = collabCtx.resolveSessionRef(sid, eng);
      if (!resolved && c.peerAgentLabel) resolved = collabCtx.resolveSessionRef(c.peerAgentLabel, eng);
    }
    if (!resolved && sid) {
      const subHit =
        subagentBySid.get(sid.toLowerCase()) ||
        (eng ? subagentBySid.get(`${eng}:${sid}`.toLowerCase()) : null);
      if (subHit?.id) resolved = { ...subHit, canNavigate: true };
    }

    const nextEngine = normalizePeerEngine(resolved?.engine || eng || c.peerEngine || "");
    const nextSid = resolved?.sessionId || sid || c.peerSessionId || "";
    const syntheticId =
      nextSid && isNavigableSessionId(nextSid) && nextEngine && !GENERIC_PEER_LABELS.has(nextEngine)
        ? `${nextEngine}:${nextSid}`
        : "";
    const nextPeerId =
      (resolved?.canNavigate && resolved.id && resolved.id !== currentSessionId ? resolved.id : "") ||
      (c.peerId && c.peerId !== currentSessionId ? c.peerId : "") ||
      (syntheticId && syntheticId !== currentSessionId ? syntheticId : "");
    const nextCanNavigate = Boolean(nextPeerId);

    const hintTitle =
      (nextPeerId ? collabCtx?.hintTitleByRef?.get(nextPeerId.toLowerCase()) : "") ||
      (nextSid ? collabCtx?.hintTitleByRef?.get(nextSid.toLowerCase()) : "") ||
      (nextSid ? seenTitleBySid.get(nextSid.toLowerCase()) : "") ||
      "";
    const curTitle = String(c.peerTitle || step.title || "").trim();
    const curIsWeak =
      !isUsablePeerTitle(curTitle, nextSid) ||
      curTitle === String(c.peerAgentLabel || "").trim() ||
      curTitle === shortSessionLabel(nextEngine, nextSid) ||
      UUID_SESSION_RE.test(curTitle);
    let nextTitle = curTitle;
    if (isUsablePeerTitle(resolved?.title, resolved?.sessionId) && (curIsWeak || resolved.title !== curTitle)) {
      nextTitle = resolved.title;
    } else if (curIsWeak) {
      nextTitle =
        (isUsablePeerTitle(hintTitle, nextSid) ? hintTitle : "") ||
        (nextSid ? shortSessionLabel(nextEngine, nextSid) : "") ||
        curTitle;
    }

    const task = c.taskId ? collabCtx?.tasksById?.get(c.taskId) : null;
    const live = mapRemoteTaskStatus(task?.status);
    const taskCompleted = live ? hasCompletion(task.status, task.result) : c.taskCompleted;
    const replyPreview = taskReply(task) || c.replyPreview;
    const changed =
      (live && live !== c.status) || taskCompleted !== c.taskCompleted || replyPreview !== c.replyPreview ||
      nextPeerId !== (c.peerId || "") ||
      nextCanNavigate !== Boolean(c.canNavigate) ||
      nextEngine !== (c.peerEngine || "") ||
      nextSid !== (c.peerSessionId || "") ||
      nextTitle !== curTitle;
    if (!changed) return step;

    return {
      ...step,
      ...(live ? { status: live === "waiting" ? "running" : live } : {}),
      title: nextTitle,
      target: nextTitle,
      summary: nextTitle,
      collab: {
        ...c,
        status: live || c.status,
        taskCompleted,
        replyPreview,
        peerId: nextPeerId,
        peerSessionId: nextSid,
        peerEngine: nextEngine,
        peerTitle: nextTitle,
        canNavigate: nextCanNavigate,
      },
    };
  };

  return timeline.map((turn) => {
    if (!turn || turn.kind !== "process_group") return turn;
    let changed = false;
    const nextSteps = Array.isArray(turn.steps)
      ? turn.steps.map((st) => {
          const hs = hydrateStep(st);
          if (hs !== st) changed = true;
          return hs;
        })
      : turn.steps;
    const nextTools = Array.isArray(turn.tools)
      ? turn.tools.map((st) => {
          const hs = hydrateStep(st);
          if (hs !== st) changed = true;
          return hs;
        })
      : turn.tools;
    if (!changed) return turn;
    return {
      ...turn,
      steps: nextSteps,
      tools: nextTools,
    };
  });
}
