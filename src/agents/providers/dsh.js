import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";

import {
  applyAvailabilityToProbe,
  evaluateEngineAvailability,
  inspectDshAuth,
} from "../availability.js";
import { decompressZstdSync } from "../../core/zstd-utils.js";
import { pushViaCua, stopViaCua } from "../cua-push.js";
import { resolveEngineDispatchDefaults } from "../model-catalog.js";
import { resolveDshPermissionArgs } from "../permission-modes.js";
import { isPidAlive, killProcessTree } from "../process-utils.js";
import { detectQuotaSignal, formatQuotaSystemMessage } from "../quota-signal.js";
import { TERMINAL_TASK_STATUSES } from "../store.js";
import {
  ensureDshProjectRegistered,
  findMatchingDshWorkspaceId,
  normalizeProjectPathKey,
} from "../projects.js";
import {
  PLATFORM,
  createBinResolver,
  findBundledAppExecutable,
  findBundledDshCandidates,
  guardMacAppQuarantine,
  resolveCwdPath,
} from "./bin-resolve.js";
import { appendTaskLogEvent } from "../task-log.js";
import {
  createWindowProbeState,
  formatCuaDispatchResult,
  spawnAsyncCli,
} from "./cli-runner.js";

export function encodeBase64Url(buf) {
  return Buffer.from(buf)
    .toString("base64")
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/g, "");
}

export function decodeBase64Url(value) {
  const str = String(value || "").trim();
  if (!/^[A-Za-z0-9_-]*$/.test(str) || str.length % 4 === 1) return null;
  const pad = "=".repeat((4 - (str.length % 4)) % 4);
  const decoded = Buffer.from(str.replaceAll("-", "+").replaceAll("_", "/") + pad, "base64");
  return encodeBase64Url(decoded) === str ? decoded : null;
}

function dshEventFingerprint(record) {
  try {
    return createHash("sha256").update(JSON.stringify(record)).digest("hex");
  } catch {
    return "";
  }
}

function dshTextFingerprint(value) {
  const text = String(value || "").trim();
  return text ? createHash("sha256").update(text).digest("hex") : "";
}

async function captureDshEventBaseline(server, sessionId, prompt, runFetch) {
  const dshExpectedUserHash = dshTextFingerprint(prompt);
  try {
    const page = await callDshRpc(server, "session/events", {
      request: { address: { kind: "session", sessionId }, maxMessages: 64 },
    }, runFetch);
    if (!Array.isArray(page?.records)) return { dshBaselineKnown: false, dshBaselineHashes: [], dshExpectedUserHash };
    const hashes = page.records.map(dshEventFingerprint);
    if (hashes.some((hash) => !hash)) return { dshBaselineKnown: false, dshBaselineHashes: [], dshExpectedUserHash };
    return { dshBaselineKnown: true, dshBaselineHashes: hashes, dshExpectedUserHash };
  } catch {
    return { dshBaselineKnown: false, dshBaselineHashes: [], dshExpectedUserHash };
  }
}

/**
 * Direct HTTP adapter compatibility note (R06 fail-closed contract):
 * DSH HTTP dispatch/pushMessage/steer require a valid persistent `taskId` and
 * `store` (`getTask`/`updateTask`) so the pre-send baseline and `dshRequestId`
 * are saved and read back before `session/prompt` is called. Direct callers
 * without `taskId`/`store` fail closed with `issue: "delivery_persistence_failed"`
 * before any prompt is transmitted.
 */
function persistDshBaseline(store, taskId, baseline, sessionId) {
  try {
    if (!taskId) throw new Error("Task identifier unavailable");
    if (typeof store?.updateTask !== "function" || typeof store?.getTask !== "function") throw new Error("Task store unavailable");
    const current = store.getTask(taskId);
    if (!current || current.taskId !== taskId || TERMINAL_TASK_STATUSES.has(current.status)) throw new Error("Task missing or finished");
    const written = store.updateTask(taskId, { ...baseline, sessionId, transport: "dsh_http" });
    const saved = store.getTask(taskId);
    const matches = (record) => record && record.taskId === taskId && !TERMINAL_TASK_STATUSES.has(record.status) &&
      record.sessionId === sessionId && record.transport === "dsh_http" && record.dshRequestId === baseline.dshRequestId &&
      record.dshBaselineKnown === baseline.dshBaselineKnown && record.dshExpectedUserHash === baseline.dshExpectedUserHash &&
      Array.isArray(record.dshBaselineHashes) && JSON.stringify(record.dshBaselineHashes) === JSON.stringify(baseline.dshBaselineHashes);
    if (!matches(written) || !matches(saved)) {
      throw new Error("Task delivery state could not be verified");
    }
  } catch (cause) {
    const error = new Error("Unable to persist DSH delivery state; message was not sent.");
    error.issue = "delivery_persistence_failed";
    error.cause = cause;
    throw error;
  }
}

export function extractDshNewReply(records, task) {
  if (!task?.dshBaselineKnown || !task?.dshExpectedUserHash || !task?.dshRequestId || !Array.isArray(task.dshBaselineHashes) || !Array.isArray(records)) return "";
  const baseline = new Set(task.dshBaselineHashes);
  const eventType = (rec) => rec?.event?.type || rec?.type;
  const eventMessage = (rec) => {
    const type = eventType(rec);
    const data = rec?.event?.data || rec?.data;
    return rec?.message || data?.message || (type === "user/message" && data ? data : rec);
  };
  const isContextMessage = (msg) => ["agent-instructions", "runtime-context", "skill-catalog", "time-context"].includes(String(msg?.source?.kind || ""));
  const messageText = (msg) => typeof msg?.content === "string" ? msg.content : (Array.isArray(msg?.content) ? msg.content : []).filter((part) => part?.type === "text" && part?.text).map((part) => part.text).join("\n");
  if (records.some((rec) => eventType(rec) === "turn/start")) {
    let matchingReply = null;
    for (let start = 0; start < records.length; start += 1) {
      if (eventType(records[start]) !== "turn/start") continue;
      let end = start + 1;
      while (end < records.length && eventType(records[end]) !== "turn/start") end += 1;
      const users = [];
      for (let i = start + 1; i < end; i += 1) {
        const msg = eventMessage(records[i]);
        if ((msg?.role === "user" || eventType(records[i]) === "user/message") && !isContextMessage(msg)) users.push({ index: i, msg });
      }
      const matching = users.filter(({ msg }) => msg?.source?.rpcId === task.dshRequestId);
      if (matching.length > 0) {
        if (matchingReply !== null || matching.length !== 1 || users.length !== 1) return "";
        const { index, msg } = matching[0];
        if (dshTextFingerprint(messageText(msg)) !== task.dshExpectedUserHash) return "";
        if (baseline.size > 0 && !records.slice(0, index).some((rec) => baseline.has(dshEventFingerprint(rec)))) return "";
        let reply = "";
        for (let i = index + 1; i < end; i += 1) {
          const msg = eventMessage(records[i]);
          if (msg?.role === "assistant" || eventType(records[i]) === "assistant/message") {
            const text = messageText(msg).trim();
            if (text) reply = text.slice(0, 1200);
          }
        }
        matchingReply = reply;
      }
      start = end - 1;
    }
    return matchingReply || "";
  }
  let candidate = "";
  let matchedUser = false;
  for (let i = records.length - 1; i >= 0; i -= 1) {
    const rec = records[i];
    const fingerprint = dshEventFingerprint(rec);
    if (!fingerprint) return "";
    if (baseline.has(fingerprint)) {
      return matchedUser ? candidate : "";
    }
    const evtType = rec?.event?.type || rec?.type;
    const evtData = rec?.event?.data || rec?.data;
    const msg = rec?.message || evtData?.message || (evtType === "user/message" && evtData ? evtData : rec);
    if (msg?.role === "user" || evtType === "user/message") {
      if (isContextMessage(msg)) continue;
      const parts = Array.isArray(msg?.content) ? msg.content : [];
      const userText = typeof msg?.content === "string" ? msg.content : parts.filter((p) => p?.type === "text" && p?.text).map((p) => p.text).join("\n");
      if (matchedUser || msg?.source?.rpcId !== task.dshRequestId || dshTextFingerprint(userText) !== task.dshExpectedUserHash) return "";
      matchedUser = true;
      continue;
    }
    if (!matchedUser && !candidate && (msg?.role === "assistant" || evtType === "assistant/message")) {
      const parts = Array.isArray(msg?.content) ? msg.content : [];
      const textPart = typeof msg?.content === "string"
        ? msg.content.trim()
        : parts.filter((p) => p?.type === "text" && p?.text).map((p) => p.text).join("\n").trim();
      if (textPart) candidate = textPart.slice(0, 1200);
    }
  }
  // A successfully captured empty history has no anchor to encounter.
  return task.dshBaselineHashes.length === 0 && matchedUser ? candidate : "";
}

function inspectVerifiedDshTurnFailure(records, task) {
  if (!task?.dshBaselineKnown || !task?.dshRequestId || !task?.dshExpectedUserHash || !Array.isArray(task.dshBaselineHashes) || !Array.isArray(records)) {
    return { failed: false, errorPayload: null };
  }
  const baseline = new Set(task.dshBaselineHashes);
  const typeOf = (record) => record?.event?.type || record?.type;
  const dataOf = (record) => record?.event?.data || record?.data || {};
  let matchedFailure = null;
  let errorPayload = null;
  for (let start = 0; start < records.length; start += 1) {
    if (typeOf(records[start]) !== "turn/start") continue;
    let end = start + 1;
    while (end < records.length && typeOf(records[end]) !== "turn/start") end += 1;
    const users = [];
    for (let i = start + 1; i < end; i += 1) {
      const data = dataOf(records[i]);
      const message = records[i]?.message || data.message || data;
      const sourceKind = String(message?.source?.kind || "");
      if ((typeOf(records[i]) === "user/message" || message?.role === "user") && !["agent-instructions", "runtime-context", "skill-catalog", "time-context"].includes(sourceKind)) users.push({ index: i, message });
    }
    if (users.length === 1 && users[0].message?.source?.rpcId === task.dshRequestId) {
      if (matchedFailure !== null) return { failed: false, errorPayload: null };
      const { index, message } = users[0];
      const content = typeof message.content === "string" ? message.content : (Array.isArray(message.content) ? message.content : []).filter((part) => part?.type === "text" && part?.text).map((part) => part.text).join("\n");
      if (dshTextFingerprint(content) !== task.dshExpectedUserHash || baseline.has(dshEventFingerprint(records[index]))) return { failed: false, errorPayload: null };
      if (baseline.size > 0 && !records.slice(0, index).some((record) => baseline.has(dshEventFingerprint(record)))) return { failed: false, errorPayload: null };
      const turnSlice = records.slice(index + 1, end);
      const endErrRecord = turnSlice.find((record) => typeOf(record) === "turn/end" && dataOf(record)?.reason?.kind === "error");
      matchedFailure = Boolean(endErrRecord);
      if (matchedFailure) {
        const endData = dataOf(endErrRecord);
        const turnErrRecord = turnSlice.find((record) => /^(?:error|turn\/error)$/i.test(String(typeOf(record) || "")));
        errorPayload = endData?.error || endData?.reason || (turnErrRecord ? dataOf(turnErrRecord) : null) || endData;
      }
    }
    start = end - 1;
  }
  return { failed: matchedFailure === true, errorPayload };
}

function hasVerifiedDshTurnFailure(records, task) {
  return inspectVerifiedDshTurnFailure(records, task).failed;
}

function wrapDshHttpRpcFailure(err, { actionLabel = "dispatch", promptAttempted = false, model = "", taskId = null, store = null, explicitCuaFallbackOnHttpError = false } = {}) {
  const dshHttpError = err instanceof Error ? err : new Error(String(err || "DSH HTTP RPC failed."));
  if (taskId && store?.appendTaskOutput) {
    try { store.appendTaskOutput(taskId, `[dsh_http] ${actionLabel} RPC failed: ${dshHttpError.message}\n`); } catch {}
  }
  const quota = detectQuotaSignal(dshHttpError.message, { engine: "dsh", model, errorContext: true, nowMs: Date.now() });
  const quotaMsg = quota ? formatQuotaSystemMessage(quota) : "";
  if (quotaMsg && taskId && store?.appendTaskOutput) {
    try { store.appendTaskOutput(taskId, `\n[system] ${quotaMsg}\n`); } catch {}
  }
  if (!explicitCuaFallbackOnHttpError || dshHttpError.issue === "delivery_persistence_failed" || promptAttempted || quota) {
    const wrapped = new Error(quotaMsg && !promptAttempted ? quotaMsg : `DSH HTTP RPC failed: ${dshHttpError.message}`);
    wrapped.code = "DSH_HTTP_RPC_FAILED";
    wrapped.cause = dshHttpError;
    if (quota) wrapped.quota = quota;
    if (dshHttpError.issue === "delivery_persistence_failed") {
      wrapped.issue = dshHttpError.issue;
    } else if (promptAttempted) {
      wrapped.issue = "delivery_outcome_unknown";
      wrapped.nextStep = "Check the target session before retrying; the message may already be delivered.";
    } else if (quota) {
      wrapped.issue = "quota_exhausted";
      wrapped.nextStep = "请更换模型或等待恢复后重试。";
    }
    throw wrapped;
  }
  return dshHttpError;
}

export function resolveDshHome(dshHomeOverride, { env = process.env, home = os.homedir() } = {}) {
  return String(dshHomeOverride || env?.DSH_HOME || path.join(home, ".dsh")).trim();
}

export function readDshBrowserSessionSecret(dshHomeOverride) {
  const credPath = path.join(resolveDshHome(dshHomeOverride), ".credentials.yaml");
  if (!existsSync(credPath)) return null;
  try {
    const raw = readFileSync(credPath, "utf8");
    const marker = "client-connection/browser-session";
    const idx = raw.indexOf(marker);
    if (idx === -1) return null;
    const block = raw.slice(idx, idx + 500);
    const lines = block.split(/\r?\n/);
    let inPayload = false;
    for (let i = 1; i < lines.length; i += 1) {
      const line = lines[i];
      if (/^\s{2}[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\s*:/.test(line) || /^[A-Za-z0-9_.-]+\s*:/.test(line)) {
        break;
      }
      if (/^\s+payload\s*:/.test(line)) {
        inPayload = true;
        continue;
      }
      if (inPayload || /^\s+secret\s*:/.test(line)) {
        const m = line.match(/^\s+secret\s*:\s*["']?([A-Za-z0-9_-]{32,})["']?\s*(?:#.*)?$/);
        if (m) {
          const decoded = decodeBase64Url(m[1]);
          if (decoded && decoded.byteLength === 32) return decoded;
        }
      }
    }
    return null;
  } catch {
    return null;
  }
}

const DSH_COOKIE_CACHE = new Map();
const DSH_COOKIE_TTL_MS = 3600_000;
const DSH_COOKIE_REFRESH_MARGIN_MS = 5 * 60_000;

function getDshCookieCacheKey(authority, secretBuf) {
  const secretHash = createHash("sha256").update(secretBuf).digest("hex");
  return `${authority}\0${secretHash}`;
}

export function mintDshAuthCookie(authority, secretBuf, nowMs = Date.now()) {
  if (!authority || !Buffer.isBuffer(secretBuf) || secretBuf.byteLength !== 32) return "";
  const effectiveNow = Math.floor(nowMs);
  const cacheKey = getDshCookieCacheKey(authority, secretBuf);
  const cached = DSH_COOKIE_CACHE.get(cacheKey);
  if (
    cached &&
    effectiveNow >= cached.issuedAt &&
    effectiveNow < cached.expiresAt - DSH_COOKIE_REFRESH_MARGIN_MS
  ) {
    return cached.cookie;
  }
  const cookieName = `dsh-auth-${encodeBase64Url(createHash("sha256").update(authority).digest())}`;
  const issuedAt = Math.max(0, effectiveNow - 1000);
  const expiresAt = issuedAt + DSH_COOKIE_TTL_MS;
  const body = encodeBase64Url(
    Buffer.from(JSON.stringify({ version: 1, authority, issuedAt, expiresAt }), "utf8")
  );
  const sig = encodeBase64Url(createHmac("sha256", secretBuf).update(body).digest());
  const cookie = `${cookieName}=v1.${body}.${sig}`;
  if (DSH_COOKIE_CACHE.size > 32) DSH_COOKIE_CACHE.clear();
  DSH_COOKIE_CACHE.set(cacheKey, { cookie, issuedAt, expiresAt });
  return cookie;
}

const execProbe = promisify(execFile);

export async function discoverDshLoopbackUrls() {
  const urls = [];
  try {
    if (PLATFORM === "win32") {
      const { stdout: taskOut } = await execProbe(
        "tasklist",
        ["/fi", "imagename eq DeepSeek Harness.exe", "/fo", "csv", "/nh"],
        { encoding: "utf8", timeout: 2000, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] }
      );
      const pids = new Set();
      for (const line of String(taskOut || "").split(/\r?\n/)) {
        const m = line.match(/^"[^"]+","(\d+)"/);
        if (m) pids.add(m[1]);
      }
      if (pids.size === 0) return [];
      const { stdout: netOut } = await execProbe("netstat", ["-ano", "-p", "tcp"], {
        encoding: "utf8",
        timeout: 2000,
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
      });
      for (const line of String(netOut || "").split(/\r?\n/)) {
        const m = line.trim().match(/^TCP\s+(127\.0\.0\.1|0\.0\.0\.0|\[::1\]|\[::\]):(\d+)\s+\S+\s+LISTENING\s+(\d+)$/i);
        if (m && pids.has(m[3])) {
          urls.push(`http://127.0.0.1:${m[2]}`);
        }
      }
    } else {
      const { stdout: lsofOut } = await execProbe("lsof", ["-nP", "-iTCP", "-sTCP:LISTEN"], {
        encoding: "utf8",
        timeout: 2000,
        stdio: ["ignore", "pipe", "ignore"],
        windowsHide: true,
      });
      for (const line of String(lsofOut || "").split(/\r?\n/)) {
        if (!/deepseek|dsh/i.test(line)) continue;
        const m = line.match(/(?:127\.0\.0\.1|localhost|\[::1\]|\*):(\d+)\s+\(LISTEN\)/i);
        if (m) {
          urls.push(`http://127.0.0.1:${m[1]}`);
        }
      }
    }
  } catch {
    return [];
  }
  return Array.from(new Set(urls));
}

export function findDshSessionCanonicalId(targetId, dshHome, liveItems = []) {
  const clean = String(targetId || "").trim();
  if (!clean) return "";
  if (Array.isArray(liveItems) && liveItems.length > 0) {
    const matched = liveItems.find(
      (item) =>
        item?.sessionId === clean ||
        item?.sessionId === `session-${clean}` ||
        `session-${item?.sessionId}` === clean
    );
    if (matched?.sessionId) return String(matched.sessionId);
  }
  if (clean.startsWith("session-")) return clean;
  const sessRoot = path.join(resolveDshHome(dshHome), "sessions");
  if (!existsSync(sessRoot)) return clean;
  try {
    for (const wsSlug of readdirSync(sessRoot)) {
      const wsDir = path.join(sessRoot, wsSlug);
      if (existsSync(path.join(wsDir, clean, "session.v4.jsonl.zstd"))) {
        return clean;
      }
      const prefixed = `session-${clean}`;
      if (existsSync(path.join(wsDir, prefixed, "session.v4.jsonl.zstd"))) {
        return prefixed;
      }
    }
  } catch {
    // Ignore filesystem scan errors.
  }
  return clean;
}

function resolveDshSessionCwd(sessionId, dshHome) {
  const canonical = findDshSessionCanonicalId(sessionId, dshHome, []);
  if (!canonical) return "";
  const root = resolveDshHome(dshHome);
  const cacheRoot = path.join(root, "storages", "session_projcache", "sessions");
  for (const name of [`${canonical}.json`, `${String(sessionId || "").trim()}.json`]) {
    if (!name || name === ".json") continue;
    const cacheFile = path.join(cacheRoot, name);
    if (!existsSync(cacheFile)) continue;
    try {
      const meta = JSON.parse(readFileSync(cacheFile, "utf8"));
      const cwd = String(meta?.record?.identity?.cwd || "").trim();
      if (cwd) return cwd.replace(/^\\\\\?\\/, "");
    } catch {}
  }
  const sessRoot = path.join(root, "sessions");
  if (!existsSync(sessRoot) || typeof zlib.zstdDecompressSync !== "function") return "";
  try {
    for (const wsSlug of readdirSync(sessRoot)) {
      const zf = path.join(sessRoot, wsSlug, canonical, "session.v4.jsonl.zstd");
      if (!existsSync(zf)) continue;
      const raw = decompressZstdSync(readFileSync(zf), { maxOutputLength: 8 * 1024 * 1024 }).toString("utf8");
      const firstLine = raw.split(/\r?\n/, 1)[0];
      if (!firstLine) continue;
      const obj = JSON.parse(firstLine);
      if (obj?.cwd) return String(obj.cwd).replace(/^\\\\\?\\/, "");
    }
  } catch {}
  return "";
}

export async function callDshRpc(server, method, args, runFetch, { timeoutMs = 8000 } = {}) {
  const canMint = !server.cookie && Buffer.isBuffer(server.secret) && server.secret.byteLength === 32 && Boolean(server.authority);
  const cacheKey = canMint ? getDshCookieCacheKey(server.authority, server.secret) : "";
  const existingCached = cacheKey ? DSH_COOKIE_CACHE.get(cacheKey) || null : null;
  const nowMs = Date.now();
  const usedCachedCookie = Boolean(
    existingCached &&
      nowMs >= existingCached.issuedAt &&
      nowMs < existingCached.expiresAt - DSH_COOKIE_REFRESH_MARGIN_MS
  );
  const initialCookie =
    server.cookie || (canMint ? mintDshAuthCookie(server.authority, server.secret, nowMs) : "");

  const sendOnce = async (cookie) => {
    const headers = {
      "content-type": "application/json",
      accept: "application/json",
      host: server.authority,
      ...(cookie ? { cookie } : {}),
    };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await runFetch(`${server.baseUrl}/api/${method}`, {
        method: "POST",
        headers,
        signal: controller.signal,
        body: JSON.stringify({
          type: "client-request",
          rpcId: randomUUID(),
          method,
          payload: { args },
        }),
      });
    } finally {
      clearTimeout(timer);
    }
  };

  let res = await sendOnce(initialCookie);
  if ((res.status === 401 || res.status === 403) && cacheKey) {
    DSH_COOKIE_CACHE.delete(cacheKey);
    if (usedCachedCookie && method !== "session/prompt") {
      const retryNow = Math.max(Date.now(), (existingCached?.issuedAt || 0) + 1001);
      const freshCookie = mintDshAuthCookie(server.authority, server.secret, retryNow);
      res = await sendOnce(freshCookie);
      if (res.status === 401 || res.status === 403) {
        DSH_COOKIE_CACHE.delete(cacheKey);
      }
    }
  }
  if (!res.ok) {
    throw new Error(`DSH HTTP RPC ${method} returned HTTP ${res.status}`);
  }
  const json = await res.json().catch(() => null);
  if (!json || json.type !== "server-response" || !json.result) {
    throw new Error(`DSH HTTP RPC ${method} returned invalid envelope`);
  }
  if (!json.result.ok) {
    const code = json.result.error?.code || "dsh/rpc-error";
    const msg = json.result.error?.message || "DSH RPC failed";
    const error = new Error(`${code}: ${msg}`);
    error.dshRpcCode = code;
    throw error;
  }
  return json.result.value;
}

async function resolveOrCreateDshWorkspace(server, targetCwd, dshHome, runFetch) {
  const wsListRes = await callDshRpc(server, "workspace/list", { _request: {} }, runFetch).catch(() => null);
  const remoteWorkspaces = Array.isArray(wsListRes?.items)
    ? wsListRes.items
    : Array.isArray(wsListRes?.workspaces)
    ? wsListRes.workspaces
    : [];
  const existingId = findMatchingDshWorkspaceId(targetCwd, {
    dshHome,
    remoteWorkspaces,
  });
  if (existingId) {
    return { workspaceId: existingId, alreadyPresent: true, updated: false };
  }
  const wsRes = await callDshRpc(server, "workspace/create", { request: { path: targetCwd } }, runFetch).catch(() => null);
  const createdId = String(wsRes?.workspace?.workspaceId || "").trim();
  return { workspaceId: createdId, alreadyPresent: false, updated: Boolean(createdId) };
}

export function parseDshLine(line, state) {
  try {
    const obj = JSON.parse(line);
    const sid = obj.session_id || obj.sessionId || obj.id;
    if (typeof sid === "string" && sid.trim()) state.sessionId = sid.trim();
    if (typeof obj.result === "string" && obj.result) {
      state.finalMessage = obj.result;
    } else if (typeof obj.content === "string" && obj.content) {
      state.finalMessage = obj.content;
    } else if (typeof obj.text === "string" && obj.text) {
      state.finalMessage = obj.text;
    } else if (typeof obj.message === "string" && obj.message) {
      state.finalMessage = obj.message;
    }
  } catch {
    // Non-JSON line.
  }
}

function buildDshApprovalRequest(pendingList = [], records = []) {
  const first = pendingList[0];
  const obj = first && typeof first === "object" ? first : null;
  let requestId = String(obj?.requestId || obj?.id || obj?.approvalId || obj?.callId || "").trim();
  let toolName = String(obj?.toolName || obj?.tool || obj?.name || "").trim();
  let command = String(obj?.command || obj?.cmd || obj?.arguments?.command || obj?.arguments?.CommandLine || "").trim();
  let reason = String(obj?.reason || obj?.message || obj?.prompt || obj?.question || obj?.title || "").trim();
  const options = Array.isArray(obj?.options)
    ? obj.options.map((o) => (typeof o === "string" ? o : String(o?.optionId || o?.id || o?.label || ""))).filter(Boolean)
    : [];

  if (Array.isArray(records) && (!requestId || !toolName || !command || !reason)) {
    for (let i = records.length - 1; i >= 0; i -= 1) {
      const rec = records[i];
      const evtType = rec?.event?.type || rec?.type;
      const evtData = rec?.event?.data || rec?.data;
      if (evtType === "approval/asked" && evtData) {
        if (!requestId) requestId = String(evtData.id || evtData.callId || evtData.requestId || "").trim();
        if (!toolName) toolName = String(evtData.toolName || "").trim();
        if (!command) command = String(evtData.command || evtData.cmd || evtData.arguments?.command || "").trim();
        if (!reason) reason = String(evtData.reason || evtData.message || "").trim();
        break;
      }
    }
  }

  const label = typeof first === "string" ? first.trim() : "";
  const summaryParts = [
    toolName || (label && label !== "approval" ? label : ""),
    command || reason,
  ].filter(Boolean);
  const summary = summaryParts.join(": ") || "DSH waiting for approval or user answer";
  return {
    ...(requestId ? { requestId } : {}),
    kind: String(obj?.kind || obj?.type || (toolName || command ? "approval" : "input")).trim() || "approval",
    ...(toolName ? { toolName } : {}),
    ...(command ? { command } : {}),
    summary: summary.slice(0, 400),
    ...(options.length > 0 ? { options } : {}),
    pendingCount: pendingList.length,
  };
}

export function createDshAdapter({
  findBin: findBinOverride,
  spawnCli: spawnCliOverride,
  fetchImpl: fetchOverride,
  probeServer: probeServerOverride,
  serverUrls: serverUrlsOverride,
  dshHome: dshHomeOverride,
  cuaClient,
  checkQuarantine,
  env: envOverride,
  homeDir: homeDirOverride,
} = {}) {
  const winState = createWindowProbeState("dsh", { cuaClient });
  const effectiveEnv = envOverride || process.env;
  const effectiveHome = homeDirOverride || os.homedir();
  const resolveDshBin = createBinResolver({
    findBinOverride,
    names: ["dsh"],
    extraCandidates: () => findBundledDshCandidates({ home: effectiveHome, env: effectiveEnv }),
    env: effectiveEnv,
    home: effectiveHome,
  });
  const findBin = () => resolveDshBin().path;
  const runFetch = typeof fetchOverride === "function" ? fetchOverride : fetch;
  const runSpawnCli = typeof spawnCliOverride === "function" ? spawnCliOverride : spawnAsyncCli;
  const resolvedDshHome = resolveDshHome(dshHomeOverride, { env: effectiveEnv, home: effectiveHome });
  const skipImplicitHostScan =
    typeof spawnCliOverride === "function" &&
    typeof fetchOverride !== "function" &&
    typeof probeServerOverride !== "function" &&
    !Array.isArray(serverUrlsOverride);

  let cachedServer = null;
  let cachedServerAt = 0;

  const buildServerDescriptor = async (entry) => {
    const raw = typeof entry === "string" ? entry.trim() : String(entry?.url || entry?.baseUrl || "").trim();
    if (!raw) return null;
    let parsed;
    try {
      parsed = new URL(raw);
    } catch {
      return null;
    }
    const baseUrl = `${parsed.protocol}//${parsed.host}`;
    const authority = parsed.host;
    let cookie = typeof entry === "object" && entry?.cookie ? String(entry.cookie) : "";
    const secret =
      typeof entry === "object" && Buffer.isBuffer(entry?.secret)
        ? entry.secret
        : readDshBrowserSessionSecret(resolvedDshHome);
    if (!cookie && parsed.searchParams.has("token")) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 800);
      try {
        const authRes = await runFetch(parsed.href, {
          method: "GET",
          redirect: "manual",
          signal: controller.signal,
          headers: { host: authority },
        });
        const setCookie = authRes.headers?.get?.("set-cookie") || "";
        const m = setCookie.match(/(dsh-auth-[A-Za-z0-9_-]+=[^;\s]+)/);
        if (m) cookie = m[1];
      } catch {
        // Fall back to HMAC secret if token exchange fails.
      } finally {
        clearTimeout(timer);
      }
    }
    return { baseUrl, authority, secret, cookie };
  };

  const probeDshServer = async ({ force = false } = {}) => {
    if (typeof probeServerOverride === "function") {
      const res = await probeServerOverride();
      cachedServer = res ? await buildServerDescriptor(res) : null;
      cachedServerAt = Date.now();
      return cachedServer;
    }
    if (skipImplicitHostScan) {
      cachedServer = null;
      cachedServerAt = Date.now();
      return null;
    }
    const now = Date.now();
    if (!force && now - cachedServerAt < 5000) return cachedServer;

    const candidates = [];
    if (Array.isArray(serverUrlsOverride)) {
      candidates.push(...serverUrlsOverride.filter(Boolean));
    } else {
      const envUrl = String(effectiveEnv.DSH_WEB_URL || effectiveEnv.DSH_SERVER_URL || "").trim();
      if (envUrl) candidates.push(envUrl);
      candidates.push(...await discoverDshLoopbackUrls());
    }

    for (const candidate of candidates) {
      const desc = await buildServerDescriptor(candidate);
      if (!desc) continue;
      if (!desc.cookie && !desc.secret && !Array.isArray(serverUrlsOverride) && typeof fetchOverride !== "function") {
        continue;
      }
      try {
        await callDshRpc(desc, "session/list", { _request: {} }, runFetch, { timeoutMs: 800 });
        cachedServer = desc;
        cachedServerAt = Date.now();
        return cachedServer;
      } catch {
        // Not a live/authenticated DSH RPC endpoint.
      }
    }

    cachedServer = null;
    cachedServerAt = Date.now();
    return null;
  };

  return {
    name: "dsh",
    supportsPush: true,
    async refreshProbe(opts) {
      await Promise.all([probeDshServer({ force: true }), winState.refresh(opts)]);
    },
    resolveSessionCwd(sessionId) {
      return resolveDshSessionCwd(sessionId, resolvedDshHome);
    },
    probe() {
      const binRes = resolveDshBin();
      const bin = binRes.path;
      const desktopExe =
        typeof findBinOverride === "function"
          ? ""
          : findBundledAppExecutable("dsh", { home: effectiveHome, env: effectiveEnv, cliBin: bin });
      const dataDir = path.join(resolvedDshHome, "sessions");
      const envUrl = skipImplicitHostScan
        ? ""
        : String(effectiveEnv.DSH_WEB_URL || effectiveEnv.DSH_SERVER_URL || "").trim();
      const activeUrl = cachedServer?.baseUrl || (cachedServerAt === 0 && envUrl ? envUrl.replace(/\/.*$/, "") : "");
      const win = winState.get();
      const windowDetected = Boolean(win.detected);
      const dshAuth = !activeUrl && bin ? inspectDshAuth({ home: effectiveHome, env: effectiveEnv, dshHome: resolvedDshHome }) : undefined;
      const cliReady = Boolean(bin && dshAuth?.loggedIn);
      const desktopInstalled = Boolean(desktopExe || activeUrl || windowDetected);
      const desktopRunning = Boolean(activeUrl || windowDetected);
      const transport = activeUrl
        ? "dsh_http"
        : cliReady
        ? "dsh_cli"
        : windowDetected
        ? "cua_ui"
        : bin
        ? "dsh_cli"
        : "none";
      const available = Boolean(activeUrl || cliReady || windowDetected || bin);
      const baseProbe = {
        engine: "dsh",
        available,
        installed: Boolean(activeUrl || bin || desktopExe || windowDetected),
        running: desktopRunning,
        cliInstalled: Boolean(bin),
        cliReady,
        desktopInstalled,
        desktopRunning,
        desktopExecutable: desktopExe || "",
        supportsPush: available,
        foregroundPush: desktopRunning,
        queueSupported: Boolean(activeUrl),
        steerSupported: Boolean(activeUrl || (!bin && windowDetected)),
        interruptSupported: Boolean(activeUrl || bin || windowDetected),
        bundledBin: Boolean(bin || desktopExe),
        windowDetected,
        transport,
        foregroundHint: activeUrl
          ? `Live foreground push & queue via DSH HTTP RPC (${activeUrl})`
          : cliReady
          ? "Headless CLI resume via dsh --profile headless --session-id (open DeepSeek Harness for live foreground push)"
          : windowDetected
          ? "DeepSeek Harness window open (CUA foreground push ready)"
          : desktopInstalled
          ? "Open DeepSeek Harness Desktop app"
          : "DSH CLI not installed",
        executable: bin || desktopExe || activeUrl || "",
        dataDir: existsSync(dataDir) ? dataDir : "",
        detail: activeUrl
          ? `DSH HTTP RPC active at ${activeUrl}`
          : transport === "cua_ui"
          ? "DeepSeek Harness window ready (CUA UI)"
          : bin
          ? `DSH CLI detected (${path.basename(bin)})`
          : desktopExe
          ? "DeepSeek Harness Desktop installed (open window to enable HTTP RPC / CUA UI)"
          : "DSH CLI not installed",
      };
      const availability = evaluateEngineAvailability(baseProbe, {
        onPath: binRes.onPath,
        cliEntry: bin,
        home: effectiveHome,
        env: effectiveEnv,
        dshHome: resolvedDshHome,
        dshAuth,
      });
      return applyAvailabilityToProbe(baseProbe, availability);
    },
    async registerWorkspace(projectDir) {
      const targetCwd = projectDir ? path.resolve(projectDir) : "";
      if (!targetCwd) return null;
      const server = await probeDshServer();
      if (!server) return null;
      const ws = await resolveOrCreateDshWorkspace(server, targetCwd, resolvedDshHome, runFetch);
      return ws.workspaceId ? { ok: true, alreadyPresent: ws.alreadyPresent, updated: ws.updated, workspaceId: ws.workspaceId } : null;
    },
    async dispatch({ prompt, cwd, model = "", mode = "", title = "", foreground = false, headless = false, allowCuaFallback, taskId, store }) {
      const targetCwd = resolveCwdPath(cwd);
      const { model: cleanModel } = resolveEngineDispatchDefaults("dsh", {
        model,
        homeDir: effectiveHome,
        env: effectiveEnv,
        dshHome: resolvedDshHome,
        allowNativeFallback: true,
      });
      const canFallbackToCua = !headless && allowCuaFallback !== false;
      const explicitCuaFallbackOnHttpError = !headless && allowCuaFallback === true;
      const server = await probeDshServer();
      let dshHttpError = null;
      if (server) {
        let promptAttempted = false;
        try {
          let workspaceId = "";
          if (targetCwd) {
            const ws = await resolveOrCreateDshWorkspace(server, targetCwd, resolvedDshHome, runFetch);
            workspaceId = ws.workspaceId;
          }
          const createReq = {
            ...(workspaceId ? { workspaceId } : targetCwd ? { cwd: targetCwd } : {}),
            ...(cleanModel ? { model: cleanModel } : {}),
          };
          const created = await callDshRpc(server, "session/create", { request: createReq }, runFetch);
          const sessionId = String(created?.sessionId || "").trim();
          if (!sessionId) {
            throw new Error("DSH HTTP RPC session/create returned an empty sessionId.");
          }
          const baseline = { ...(await captureDshEventBaseline(server, sessionId, prompt, runFetch)), dshRequestId: randomUUID() };
          persistDshBaseline(store, taskId, baseline, sessionId);
          promptAttempted = true;
          await callDshRpc(
            server,
            "session/prompt",
            {
              request: {
                requestId: baseline.dshRequestId,
                sessionId,
                mode: "queue",
                ...(cleanModel ? { model: cleanModel } : {}),
                content: [{ type: "text", text: prompt }],
                clientTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
              },
            },
            runFetch
          );
          return {
            sessionId,
            status: "working",
            statusMessage: `DSH foreground session started (${sessionId.slice(0, 16)})`,
            remoteStopSupported: true,
            transport: "dsh_http",
            foregroundVisible: true,
            baseline,
          };
        } catch (err) {
          dshHttpError = wrapDshHttpRpcFailure(err, {
            actionLabel: "dispatch",
            promptAttempted,
            model: cleanModel,
            taskId,
            store,
            explicitCuaFallbackOnHttpError,
          });
        }
      }

      const bin = findBin();
      const cliAuthed = Boolean(bin && inspectDshAuth({ home: effectiveHome, env: effectiveEnv, dshHome: resolvedDshHome }).loggedIn);
      if (canFallbackToCua && (foreground || !bin || !cliAuthed)) {
        await winState.refresh();
        if (winState.get().detected) {
          const cuaRes = await pushViaCua({ engine: "dsh", message: prompt, title, cwd: targetCwd, newSession: true, cuaClient });
          const formatted = formatCuaDispatchResult(cuaRes);
          if (dshHttpError) {
            formatted.fallbackReason = `dsh_http_failed: ${dshHttpError.message}`;
            formatted.dshHttpError = dshHttpError.message;
          }
          return formatted;
        }
      }
      if (dshHttpError) {
        const wrapped = new Error(`DSH HTTP RPC failed: ${dshHttpError.message}`);
        wrapped.code = "DSH_HTTP_RPC_FAILED";
        wrapped.cause = dshHttpError;
        throw wrapped;
      }
      if (!bin) {
        throw new Error(
          canFallbackToCua
            ? "DSH CLI is not installed on this machine."
            : "DSH CLI is not installed on this machine and CUA fallback is disabled (headless/allowCuaFallback=false)."
        );
      }
      await guardMacAppQuarantine({ engine: "dsh", bin, checkQuarantine, allowCuaFallback: false });
      if (targetCwd && typeof spawnCliOverride !== "function") {
        ensureDshProjectRegistered(targetCwd, { homeDir: effectiveHome });
      }
      const permArgs = resolveDshPermissionArgs(mode);
      const args = [
        "--profile",
        "headless",
        ...permArgs,
        ...(targetCwd ? ["--add-dir", targetCwd] : []),
        "--json",
        prompt,
      ];
      const child = runSpawnCli({ bin, args, cwd: targetCwd || cwd, taskId, store, parseLine: parseDshLine });
      return {
        pid: child.pid || null,
        status: "working",
        statusMessage: "DSH headless task started",
        remoteStopSupported: true,
        transport: "dsh_cli",
        foregroundVisible: false,
      };
    },
    async steer({ targetId = "", message, title = "", cwd, model = "", taskId, store } = {}) {
      const server = await probeDshServer();
      if (server) {
        return await this.pushMessage({
          targetId,
          message,
          title,
          cwd,
          model,
          deliveryMode: "steer",
          taskId,
          store,
        });
      }
      const bin = findBin();
      if (!bin || !targetId) {
        await winState.refresh();
        if (winState.get().detected) {
          return await pushViaCua({ engine: "dsh", message, title, cwd, mode: "steer", cuaClient });
        }
      }
      return { supported: false, reason: "dsh_http_server_offline" };
    },
    async pushMessage({ targetId = "", message, title = "", cwd, model = "", mode = "", deliveryMode = "auto", foreground = false, headless = false, allowCuaFallback, taskId, store }) {
      const targetCwd = resolveCwdPath(cwd);
      const cleanModel = String(model || "").trim();
      const canFallbackToCua = !headless && allowCuaFallback !== false;
      const explicitCuaFallbackOnHttpError = !headless && allowCuaFallback === true;
      const server = await probeDshServer();
      let dshHttpError = null;
      if (server) {
        let promptAttempted = false;
        try {
          const listRes = await callDshRpc(server, "session/list", { _request: {} }, runFetch).catch(() => null);
          const liveItems = Array.isArray(listRes?.items) ? listRes.items : [];
          let sessionId = targetId ? findDshSessionCanonicalId(targetId, resolvedDshHome, liveItems) : "";
          if (!sessionId) {
            const targetKey = targetCwd ? normalizeProjectPathKey(targetCwd) : "";
            const recent = targetKey
              ? liveItems.find(
                  (item) =>
                    item?.sessionId &&
                    !item?.blank &&
                    normalizeProjectPathKey(item?.cwd || item?.workspacePath || "") === targetKey
                )
              : liveItems.find((item) => item?.sessionId && !item?.blank) || liveItems[0];
            if (recent?.sessionId) {
              sessionId = String(recent.sessionId);
            } else {
              let workspaceId = "";
              if (targetCwd) {
                const ws = await resolveOrCreateDshWorkspace(server, targetCwd, resolvedDshHome, runFetch);
                workspaceId = ws.workspaceId;
              }
              const createReq = {
                ...(workspaceId ? { workspaceId } : targetCwd ? { cwd: targetCwd } : {}),
                ...(cleanModel ? { model: cleanModel } : {}),
              };
              const created = await callDshRpc(
                server,
                "session/create",
                { request: createReq },
                runFetch
              );
              sessionId = String(created?.sessionId || "").trim();
            }
          }
          if (!sessionId) {
            throw new Error("DSH HTTP RPC session/create returned an empty sessionId.");
          }
          const baseline = { ...(await captureDshEventBaseline(server, sessionId, message, runFetch)), dshRequestId: randomUUID() };
          persistDshBaseline(store, taskId, baseline, sessionId);
          const wantSteer = deliveryMode === "steer";
          let usedSteer = false;
          let steerStrategy = "";
          promptAttempted = true;
          if (wantSteer) {
            await callDshRpc(
              server,
              "session/prompt",
              {
                request: {
                  requestId: baseline.dshRequestId,
                  sessionId,
                  mode: "steer",
                  ...(cleanModel ? { model: cleanModel } : {}),
                  content: [{ type: "text", text: message }],
                  clientTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
                },
              },
              runFetch
            );
            usedSteer = true;
            steerStrategy = "dsh_steer";
          } else {
            await callDshRpc(
              server,
              "session/prompt",
              {
                request: {
                  requestId: baseline.dshRequestId,
                  sessionId,
                  mode: "queue",
                  ...(cleanModel ? { model: cleanModel } : {}),
                  content: [{ type: "text", text: message }],
                  clientTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
                },
              },
              runFetch
            );
          }
          if (taskId && store) {
            store.updateTask(taskId, {
              status: "working",
              statusMessage: usedSteer
                ? "Steered active DSH foreground session"
                : "Queued message to DSH foreground session",
              remoteStopSupported: true,
            });
          }
          return {
            delivered: true,
            queued: !usedSteer,
            ...(usedSteer ? { steered: true } : {}),
            ...(steerStrategy ? { steerStrategy } : {}),
            sessionId,
            transport: "dsh_http",
            foregroundVisible: true,
            remoteStopSupported: true,
            baseline,
            output: usedSteer
              ? `Steered DSH foreground session ${sessionId}`
              : `Queued message for DSH foreground session ${sessionId}`,
          };
        } catch (err) {
          dshHttpError = wrapDshHttpRpcFailure(err, {
            actionLabel: "pushMessage",
            promptAttempted,
            model: cleanModel,
            taskId,
            store,
            explicitCuaFallbackOnHttpError,
          });
        }
      }

      const bin = findBin();
      if (canFallbackToCua && (foreground || !bin || !targetId)) {
        await winState.refresh();
        if (winState.get().detected && (foreground || !bin || !targetId)) {
          const cuaRes = await pushViaCua({
            engine: "dsh",
            message,
            title,
            cwd: targetCwd,
            mode: deliveryMode === "interrupt" ? "interrupt" : deliveryMode === "steer" ? "steer" : "send",
            cuaClient,
          });
          if (dshHttpError && cuaRes && typeof cuaRes === "object") {
            cuaRes.fallbackReason = `dsh_http_failed: ${dshHttpError.message}`;
            cuaRes.dshHttpError = dshHttpError.message;
          }
          return cuaRes;
        }
      }
      if (dshHttpError) {
        const wrapped = new Error(`DSH HTTP RPC failed: ${dshHttpError.message}`);
        wrapped.code = "DSH_HTTP_RPC_FAILED";
        wrapped.cause = dshHttpError;
        throw wrapped;
      }
      if (!bin) {
        throw new Error(
          canFallbackToCua
            ? "DSH CLI is not installed on this machine."
            : "DSH CLI is not installed on this machine and CUA fallback is disabled (headless/allowCuaFallback=false)."
        );
      }
      const guard = await guardMacAppQuarantine({
        engine: "dsh",
        bin,
        checkQuarantine,
        winState,
        cuaClient,
        message,
        title,
        allowCuaFallback: canFallbackToCua,
      });
      if (guard.cuaResult) return guard.cuaResult;
      const canonicalId = findDshSessionCanonicalId(targetId, resolvedDshHome, []);
      const effectiveCwd = targetCwd || resolveCwdPath(resolveDshSessionCwd(canonicalId, resolvedDshHome)) || cwd;
      const permArgs = resolveDshPermissionArgs(mode);
      const args = [
        "--profile",
        "headless",
        "--session-id",
        canonicalId,
        ...permArgs,
        "--json",
        message,
      ];
      const child = runSpawnCli({ bin, args, cwd: effectiveCwd, taskId, store, parseLine: parseDshLine });
      return {
        delivered: true,
        transport: "dsh_cli",
        foregroundVisible: false,
        pid: child.pid || null,
      };
    },
    async inspect(task) {
      if ((task.status === "working" || (task.status === "input_required" && task.dshReplyUnverified)) && task.transport === "dsh_http" && task.sessionId) {
        const server = await probeDshServer();
        if (server) {
          try {
            const st = await callDshRpc(
              server,
              "session/state",
              { request: { sessionId: task.sessionId } },
              runFetch
            );
            if (Array.isArray(st?.pendingInput) && st.pendingInput.length > 0) {
              let records = [];
              const first = st.pendingInput[0];
              if (!first || typeof first !== "object" || (!first.command && !first.reason && !first.toolName)) {
                try {
                  const page = await callDshRpc(
                    server,
                    "session/events",
                    { request: { address: { kind: "session", sessionId: task.sessionId }, maxMessages: 16 } },
                    runFetch
                  );
                  records = Array.isArray(page?.records) ? page.records : [];
                } catch {}
              }
              const dshApproval = buildDshApprovalRequest(st.pendingInput, records);
              return {
                status: "input_required",
                statusMessage: dshApproval.summary || "DSH waiting for approval or user answer",
                dshReplyUnverified: false,
                inputRequests: { dsh_approval: dshApproval },
              };
            }
            if (st && !st.running && (!Array.isArray(st.queue) || st.queue.length === 0)) {
              let records;
              try {
                const page = await callDshRpc(
                  server,
                  "session/events",
                  { request: { address: { kind: "session", sessionId: task.sessionId }, maxMessages: 64 } },
                  runFetch
                );
                if (!Array.isArray(page?.records)) return null;
                records = page.records;
              } catch {
                return null;
              }
              const failureInfo = inspectVerifiedDshTurnFailure(records, task);
              if (failureInfo.failed) {
                const quota = failureInfo.errorPayload
                  ? detectQuotaSignal(failureInfo.errorPayload, { engine: "dsh", model: task.model, errorContext: true, nowMs: Date.now() })
                  : null;
                const message = quota ? formatQuotaSystemMessage(quota) : "DSH turn failed; inspect the target session for details.";
                return { status: "failed", statusMessage: message, dshReplyUnverified: false, error: { code: -32000, message, ...(quota ? { quota } : {}) } };
              }
              const summary = extractDshNewReply(records, task);
              if (!summary) {
                return {
                  status: "input_required",
                  statusMessage: "DSH reply could not be verified; check the target session before retrying.",
                  dshReplyUnverified: true,
                };
              }
              return {
                status: "completed",
                statusMessage: summary,
                dshReplyUnverified: false,
                error: null,
                result: { summary, sessionId: task.sessionId },
              };
            }
          } catch {
            // Keep working if transient RPC error.
          }
        }
        return null;
      }
      if (task.status === "working" && task.pid && !isPidAlive(task.pid)) {
        return {
          status: "failed",
          statusMessage: "DSH process exited unexpectedly",
          error: { code: -32000, message: "DSH process is no longer running." },
        };
      }
      return null;
    },
    async getSessionStatus(sessionId) {
      const cleanSid = String(sessionId || "").trim();
      if (!cleanSid) return { status: "idle", busy: false, waiting: false };
      const server = await probeDshServer();
      if (!server) return { status: "idle", busy: false, waiting: false };
      try {
        const canonicalId = findDshSessionCanonicalId(cleanSid, resolvedDshHome, []);
        const st = await callDshRpc(server, "session/state", { request: { sessionId: canonicalId || cleanSid } }, runFetch);
        if (Array.isArray(st?.pendingInput) && st.pendingInput.length > 0) {
          return { status: "waiting", busy: true, waiting: true, reason: "DSH pendingInput waiting approval" };
        }
        if (st?.running || (Array.isArray(st?.queue) && st.queue.length > 0)) {
          return { status: "busy", busy: true, waiting: false, reason: "DSH RPC session active" };
        }
      } catch {
        // Ignore transient RPC lookup failure.
      }
      return { status: "idle", busy: false, waiting: false };
    },
    async cancel(task, reason = "") {
      if (task?.logPath) {
        appendTaskLogEvent(task.logPath, "cancel", reason || "Cancelled by caller");
      }
      if (task?.sessionId && (task.transport === "dsh_http" || !task.pid)) {
        const server = await probeDshServer();
        if (server) {
          const canonicalId = findDshSessionCanonicalId(task.sessionId, resolvedDshHome, []);
          try {
            await callDshRpc(server, "session/cancel", { request: { sessionId: canonicalId || task.sessionId } }, runFetch);
            return { processKilled: false, remoteStopSupported: true, cancelled: true, transport: "dsh_http" };
          } catch {
            if (task.transport === "dsh_http") {
              return { processKilled: false, remoteStopSupported: true, cancelled: false, transport: "dsh_http" };
            }
          }
        }
      }
      if (task?.transport === "cua_ui") {
        return await stopViaCua({ engine: "dsh", cwd: task?.cwd || "", cuaClient });
      }
      const killed = task?.pid ? await killProcessTree(task.pid) : false;
      return { processKilled: killed, remoteStopSupported: true };
    },
  };
}
