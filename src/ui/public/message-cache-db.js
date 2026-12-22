/**
 * Asynchronous IndexedDB persistent message cache for Web / Electron / Android WebView.
 *
 * Pure text conversation history is intentionally uncapped by default (no arbitrary
 * byte/count/age expiry for text). Only heavy multimedia (`data:` base64 payloads),
 * oversized raw tool outputs, and secret metadata keys are stripped/bounded.
 * Stores text-first conversation history + version tokens so opening previously viewed
 * sessions/rooms renders immediately without flicker, then reconciles silently via
 * HTTP 304 Not Modified when unchanged.
 */

export const MSG_CACHE_DB_NAME = "lmcp_msg_cache_v1";
export const MSG_CACHE_DB_VERSION = 1;
export const MSG_CACHE_STORE_SESSIONS = "sessions";
export const MSG_CACHE_STORE_ROOMS = "rooms";

export const MSG_CACHE_SOFT_CAP_BYTES = Infinity;
export const MSG_CACHE_HARD_CAP_BYTES = Infinity;
export const MSG_CACHE_MAX_SESSIONS = Infinity;
export const MSG_CACHE_MAX_ROOMS = Infinity;
export const MSG_CACHE_MAX_TURNS = Infinity;
export const MSG_CACHE_MAX_ROOM_MESSAGES = Infinity;
export const MSG_CACHE_MAX_TEXT_CHARS = Infinity;
export const MSG_CACHE_MAX_TOOL_CHARS = 8192;
export const MSG_CACHE_MAX_AGE_MS = 0;

const DATA_URI_RE = /^data:[^;,]+;base64,[A-Za-z0-9+/=]{256,}$/;
const SECRET_META_KEYS = new Set([
  "secret",
  "secretKey",
  "token",
  "authToken",
  "peerToken",
  "apiKey",
  "accessToken",
  "refreshToken",
  "password",
  "credential",
  "credentials",
]);
const dbPromiseByFactory = new WeakMap();
let trimInFlight = false;
let writesSinceTrim = 0;

function resolveIdbFactory(override) {
  if (override) return override;
  try {
    if (typeof indexedDB !== "undefined" && indexedDB && typeof indexedDB.open === "function") {
      return indexedDB;
    }
  } catch {}
  try {
    if (typeof window !== "undefined" && window.indexedDB && typeof window.indexedDB.open === "function") {
      return window.indexedDB;
    }
  } catch {}
  return null;
}

export function buildMsgCacheKey(scopeKey, itemId) {
  const scope = String(scopeKey || "").trim();
  const id = String(itemId || "").trim();
  if (!scope || !id) return "";
  return `${scope}::${id}`;
}

export function estimateRecordBytes(value) {
  try {
    const json = JSON.stringify(value);
    if (!json) return 0;
    if (typeof TextEncoder === "function") {
      return new TextEncoder().encode(json).length;
    }
    return json.length * 2;
  } catch {
    return 0;
  }
}

function stripSecretMetaKeys(obj) {
  if (!obj || typeof obj !== "object") return obj;
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (SECRET_META_KEYS.has(k)) continue;
    out[k] = v;
  }
  return out;
}

function scrubValue(val, maxStrLen, state) {
  if (typeof val === "string") {
    if (DATA_URI_RE.test(val)) {
      state.truncated = true;
      return "";
    }
    if (Number.isFinite(maxStrLen) && val.length > maxStrLen) {
      state.truncated = true;
      return `${val.slice(0, maxStrLen)}\n... [truncated]`;
    }
    return val;
  }
  return val;
}

function compactTurnForIdb(turn, state) {
  if (!turn || typeof turn !== "object" || turn._optimistic) return null;
  const out = { ...turn };
  if (typeof out.text === "string") out.text = scrubValue(out.text, MSG_CACHE_MAX_TEXT_CHARS, state);
  if (typeof out.rawText === "string") out.rawText = scrubValue(out.rawText, MSG_CACHE_MAX_TEXT_CHARS, state);
  if (typeof out.reasoning === "string") out.reasoning = scrubValue(out.reasoning, 16384, state);
  if (Array.isArray(out.tools)) {
    if (out.tools.length > 48) {
      state.truncated = true;
    }
    out.tools = out.tools.slice(0, 48).map((t) => {
      if (!t || typeof t !== "object") return t;
      const copy = { ...t };
      if (typeof copy.output === "string") copy.output = scrubValue(copy.output, MSG_CACHE_MAX_TOOL_CHARS, state);
      if (typeof copy.result === "string") copy.result = scrubValue(copy.result, MSG_CACHE_MAX_TOOL_CHARS, state);
      if (typeof copy.input === "string") copy.input = scrubValue(copy.input, MSG_CACHE_MAX_TOOL_CHARS, state);
      return copy;
    });
  }
  if (Array.isArray(out.blocks)) {
    if (out.blocks.length > 48) {
      state.truncated = true;
    }
    out.blocks = out.blocks.slice(0, 48).map((b) => {
      if (!b || typeof b !== "object") return b;
      const copy = { ...b };
      if (typeof copy.text === "string") copy.text = scrubValue(copy.text, MSG_CACHE_MAX_TEXT_CHARS, state);
      if (typeof copy.output === "string") copy.output = scrubValue(copy.output, MSG_CACHE_MAX_TOOL_CHARS, state);
      if (typeof copy.url === "string" && DATA_URI_RE.test(copy.url)) {
        state.truncated = true;
        copy.url = "";
      }
      return copy;
    });
  }
  return out;
}

/**
 * Compact a session detail record for IndexedDB persistence.
 * Preserves exact `version` whenever no turn text/content in the cached window was truncated,
 * so the background fetch can hit HTTP 304 Not Modified cleanly with zero flicker.
 */
export function compactSessionDetailForIdb(detail) {
  if (!detail || typeof detail !== "object" || !detail.id) return null;
  const rawTimeline = Array.isArray(detail.timeline) ? detail.timeline : [];
  const filteredTimeline = rawTimeline.filter((t) => t && !t._optimistic);
  const state = { truncated: false };
  const droppedPrefix = Number.isFinite(MSG_CACHE_MAX_TURNS) && filteredTimeline.length > MSG_CACHE_MAX_TURNS;
  const sliced = droppedPrefix ? filteredTimeline.slice(-MSG_CACHE_MAX_TURNS) : filteredTimeline;
  const compactedTimeline = sliced.map((t) => compactTurnForIdb(t, state)).filter(Boolean);
  const firstSeq = Number(compactedTimeline[0]?.seq || detail.oldestSeq || 1) || 1;
  const lossless = !state.truncated && !droppedPrefix;
  const version = lossless && typeof detail.version === "string" ? detail.version : "";
  return {
    ...stripSecretMetaKeys(detail),
    timeline: compactedTimeline,
    oldestSeq: firstSeq,
    hasOlder: firstSeq > 1 || Boolean(detail.hasOlder),
    olderCount: Math.max(firstSeq > 1 ? firstSeq - 1 : 0, Number(detail.olderCount || 0) || 0),
    version,
    _idbHydrated: true,
    _snapshotHydrated: false,
    _coldDeepLinkPending: false,
  };
}

export function compactRoomDetailForIdb(detail) {
  if (!detail || typeof detail !== "object" || !detail.room?.id) return null;
  const rawMsgs = Array.isArray(detail.messages) ? detail.messages : [];
  const filteredMsgs = rawMsgs.filter((m) => m && !m._optimistic);
  const state = { truncated: false };
  const sliced = Number.isFinite(MSG_CACHE_MAX_ROOM_MESSAGES) && filteredMsgs.length > MSG_CACHE_MAX_ROOM_MESSAGES
    ? filteredMsgs.slice(-MSG_CACHE_MAX_ROOM_MESSAGES)
    : filteredMsgs;
  const messages = sliced.map((m) => {
    if (!m || typeof m !== "object") return m;
    const copy = { ...m };
    if (typeof copy.text === "string") copy.text = scrubValue(copy.text, MSG_CACHE_MAX_TEXT_CHARS, state);
    if (Array.isArray(copy.attachments)) {
      copy.attachments = copy.attachments.slice(0, 16).map((a) => {
        if (!a || typeof a !== "object") return a;
        const ac = { ...a };
        if (typeof ac.dataUrl === "string" && DATA_URI_RE.test(ac.dataUrl)) {
          state.truncated = true;
          ac.dataUrl = "";
        }
        return ac;
      });
    }
    return copy;
  });
  return {
    room: stripSecretMetaKeys(detail.room),
    members: Array.isArray(detail.members) ? detail.members.slice(0, 64).map(stripSecretMetaKeys) : [],
    messages,
    triggers: Array.isArray(detail.triggers) ? detail.triggers.slice(0, 40) : [],
    activeChains: Array.isArray(detail.activeChains) ? detail.activeChains.slice(0, 24) : [],
    _idbHydrated: true,
    _snapshotHydrated: false,
  };
}

export function computeRoomDetailFingerprint(detail) {
  if (!detail || typeof detail !== "object" || !detail.room?.id) return "";
  const r = detail.room;
  const msgs = Array.isArray(detail.messages) ? detail.messages : [];
  const lastMsg = msgs.length > 0 ? msgs[msgs.length - 1] : null;
  const lastId = String(lastMsg?.id || lastMsg?.clientMsgId || "");
  const lastLen = typeof lastMsg?.text === "string" ? lastMsg.text.length : 0;
  const lastTs = Number(lastMsg?.createdAt || lastMsg?.updatedAt || 0) || 0;
  const membersLen = Array.isArray(detail.members) ? detail.members.length : 0;
  const triggersLen = Array.isArray(detail.triggers) ? detail.triggers.length : 0;
  const chainsLen = Array.isArray(detail.activeChains) ? detail.activeChains.length : 0;
  const roomMeta = `${String(r.title || "")}|${String(r.announcement || "")}|${Number(r.updatedAt || 0) || 0}`;
  return `${r.id}|${roomMeta}|m:${msgs.length}|${lastId}|${lastLen}|${lastTs}|mb:${membersLen}|tr:${triggersLen}|ch:${chainsLen}`;
}

function openMsgCacheDb(idbFactoryOverride) {
  const factory = resolveIdbFactory(idbFactoryOverride);
  if (!factory) return Promise.resolve(null);
  const existing = dbPromiseByFactory.get(factory);
  if (existing) return existing;

  const promise = new Promise((resolve) => {
    let settled = false;
    const finish = (db) => {
      if (settled) return;
      settled = true;
      if (!db) dbPromiseByFactory.delete(factory);
      resolve(db);
    };
    try {
      const req = factory.open(MSG_CACHE_DB_NAME, MSG_CACHE_DB_VERSION);
      req.onupgradeneeded = () => {
        try {
          const db = req.result;
          if (!db.objectStoreNames.contains(MSG_CACHE_STORE_SESSIONS)) {
            const s = db.createObjectStore(MSG_CACHE_STORE_SESSIONS, { keyPath: "cacheKey" });
            s.createIndex("scopeKey", "scopeKey", { unique: false });
            s.createIndex("lastAccessAt", "lastAccessAt", { unique: false });
          }
          if (!db.objectStoreNames.contains(MSG_CACHE_STORE_ROOMS)) {
            const r = db.createObjectStore(MSG_CACHE_STORE_ROOMS, { keyPath: "cacheKey" });
            r.createIndex("scopeKey", "scopeKey", { unique: false });
            r.createIndex("lastAccessAt", "lastAccessAt", { unique: false });
          }
        } catch {}
      };
      req.onsuccess = () => {
        const db = req.result;
        if (db && typeof db.onversionchange === "object") {
          db.onversionchange = () => {
            try { db.close(); } catch {}
            dbPromiseByFactory.delete(factory);
          };
        }
        finish(db || null);
      };
      req.onerror = () => finish(null);
      req.onblocked = () => finish(null);
    } catch {
      finish(null);
    }
  });

  dbPromiseByFactory.set(factory, promise);
  return promise;
}

function reqToPromise(req) {
  return new Promise((resolve) => {
    try {
      req.onsuccess = () => resolve({ ok: true, result: req.result });
      req.onerror = () => resolve({ ok: false, result: undefined });
    } catch {
      resolve({ ok: false, result: undefined });
    }
  });
}

async function getRecord(storeName, scopeKey, itemId, opts = {}) {
  const cacheKey = buildMsgCacheKey(scopeKey, itemId);
  if (!cacheKey) return null;
  const db = await openMsgCacheDb(opts.indexedDB);
  if (!db) return null;
  const maxAgeMs = opts.maxAgeMs ?? MSG_CACHE_MAX_AGE_MS;
  try {
    const tx = db.transaction(storeName, "readwrite");
    const store = tx.objectStore(storeName);
    const res = await reqToPromise(store.get(cacheKey));
    const rec = res.ok ? res.result : null;
    if (!rec || !rec.detail) return null;
    const savedAt = Number(rec.savedAt || 0) || 0;
    if (maxAgeMs > 0 && savedAt > 0 && Date.now() - savedAt > maxAgeMs) {
      try { store.delete(cacheKey); } catch {}
      return null;
    }
    rec.lastAccessAt = Date.now();
    try { store.put(rec); } catch {}
    return rec.detail;
  } catch {
    return null;
  }
}

async function putRecord(storeName, scopeKey, itemId, detail, compactor, opts = {}) {
  const cacheKey = buildMsgCacheKey(scopeKey, itemId);
  if (!cacheKey || !detail) return false;
  const compacted = compactor(detail);
  if (!compacted) return false;
  const db = await openMsgCacheDb(opts.indexedDB);
  if (!db) return false;
  const now = Date.now();
  const record = {
    cacheKey,
    scopeKey: String(scopeKey),
    itemId: String(itemId),
    version: String(compacted.version || ""),
    savedAt: now,
    lastAccessAt: now,
    byteSize: estimateRecordBytes(compacted),
    detail: compacted,
  };
  try {
    const tx = db.transaction(storeName, "readwrite");
    const store = tx.objectStore(storeName);
    const res = await reqToPromise(store.put(record));
    if (!res.ok) return false;
    writesSinceTrim += 1;
    if (opts.forceTrim || writesSinceTrim >= 12) {
      writesSinceTrim = 0;
      void trimMsgCacheIfNeeded(opts);
    }
    return true;
  } catch {
    return false;
  }
}

async function deleteRecord(storeName, scopeKey, itemId, opts = {}) {
  const cacheKey = buildMsgCacheKey(scopeKey, itemId);
  if (!cacheKey) return false;
  const db = await openMsgCacheDb(opts.indexedDB);
  if (!db) return false;
  try {
    const tx = db.transaction(storeName, "readwrite");
    const store = tx.objectStore(storeName);
    const res = await reqToPromise(store.delete(cacheKey));
    return res.ok;
  } catch {
    return false;
  }
}

export function getCachedSessionDetail(scopeKey, sessionId, opts = {}) {
  return getRecord(MSG_CACHE_STORE_SESSIONS, scopeKey, sessionId, opts);
}

export function putCachedSessionDetail(scopeKey, sessionId, detail, opts = {}) {
  return putRecord(MSG_CACHE_STORE_SESSIONS, scopeKey, sessionId, detail, compactSessionDetailForIdb, opts);
}

export function deleteCachedSessionDetail(scopeKey, sessionId, opts = {}) {
  return deleteRecord(MSG_CACHE_STORE_SESSIONS, scopeKey, sessionId, opts);
}

export function getCachedRoomDetail(scopeKey, roomId, opts = {}) {
  return getRecord(MSG_CACHE_STORE_ROOMS, scopeKey, roomId, opts);
}

export function putCachedRoomDetail(scopeKey, roomId, detail, opts = {}) {
  return putRecord(MSG_CACHE_STORE_ROOMS, scopeKey, roomId, detail, compactRoomDetailForIdb, opts);
}

export function deleteCachedRoomDetail(scopeKey, roomId, opts = {}) {
  return deleteRecord(MSG_CACHE_STORE_ROOMS, scopeKey, roomId, opts);
}

export async function clearMsgCacheForScope(scopeKey, opts = {}) {
  const scope = String(scopeKey || "").trim();
  if (!scope) return false;
  const db = await openMsgCacheDb(opts.indexedDB);
  if (!db) return false;
  for (const storeName of [MSG_CACHE_STORE_SESSIONS, MSG_CACHE_STORE_ROOMS]) {
    try {
      const tx = db.transaction(storeName, "readwrite");
      const store = tx.objectStore(storeName);
      const index = store.index("scopeKey");
      const keysRes = await reqToPromise(index.getAllKeys(scope));
      if (keysRes.ok && Array.isArray(keysRes.result)) {
        for (const k of keysRes.result) {
          try { store.delete(k); } catch {}
        }
      }
    } catch {}
  }
  return true;
}

async function listStoreMeta(db, storeName) {
  try {
    const tx = db.transaction(storeName, "readonly");
    const store = tx.objectStore(storeName);
    const res = await reqToPromise(store.getAll());
    if (!res.ok || !Array.isArray(res.result)) return [];
    return res.result.map((rec) => ({
      storeName,
      cacheKey: rec.cacheKey,
      lastAccessAt: Number(rec.lastAccessAt || rec.savedAt || 0) || 0,
      byteSize: Number(rec.byteSize || 0) || 0,
    }));
  } catch {
    return [];
  }
}

export async function getMsgCacheStats(opts = {}) {
  const db = await openMsgCacheDb(opts.indexedDB);
  if (!db) return { sessionCount: 0, roomCount: 0, totalBytes: 0 };
  const [sessions, rooms] = await Promise.all([
    listStoreMeta(db, MSG_CACHE_STORE_SESSIONS),
    listStoreMeta(db, MSG_CACHE_STORE_ROOMS),
  ]);
  const totalBytes = [...sessions, ...rooms].reduce((sum, item) => sum + item.byteSize, 0);
  return { sessionCount: sessions.length, roomCount: rooms.length, totalBytes };
}

export async function trimMsgCacheIfNeeded(opts = {}) {
  if (trimInFlight) return { evicted: 0, totalBytes: 0 };
  trimInFlight = true;
  try {
    const db = await openMsgCacheDb(opts.indexedDB);
    if (!db) return { evicted: 0, totalBytes: 0 };
    const softCap = opts.softCapBytes ?? MSG_CACHE_SOFT_CAP_BYTES;
    const hardCap = opts.hardCapBytes ?? MSG_CACHE_HARD_CAP_BYTES;
    const maxSessions = opts.maxSessions ?? MSG_CACHE_MAX_SESSIONS;
    const maxRooms = opts.maxRooms ?? MSG_CACHE_MAX_ROOMS;
    // Uncapped defaults mean text history is kept permanently unless caller passes explicit limits.
    if (
      !Number.isFinite(softCap) &&
      !Number.isFinite(hardCap) &&
      !Number.isFinite(maxSessions) &&
      !Number.isFinite(maxRooms)
    ) {
      return { evicted: 0, totalBytes: 0 };
    }

    const [sessions, rooms] = await Promise.all([
      listStoreMeta(db, MSG_CACHE_STORE_SESSIONS),
      listStoreMeta(db, MSG_CACHE_STORE_ROOMS),
    ]);
    const victims = [];
    const dropSet = new Set();

    const markExcess = (items, limit) => {
      if (!Number.isFinite(limit) || items.length <= limit) return;
      const sorted = [...items].sort((a, b) => a.lastAccessAt - b.lastAccessAt);
      for (const item of sorted.slice(0, items.length - limit)) {
        const tag = `${item.storeName}::${item.cacheKey}`;
        if (!dropSet.has(tag)) {
          dropSet.add(tag);
          victims.push(item);
        }
      }
    };
    markExcess(sessions, maxSessions);
    markExcess(rooms, maxRooms);

    const remaining = [...sessions, ...rooms].filter((item) => !dropSet.has(`${item.storeName}::${item.cacheKey}`));
    let totalBytes = remaining.reduce((sum, item) => sum + item.byteSize, 0);
    if (Number.isFinite(hardCap) && totalBytes > hardCap) {
      remaining.sort((a, b) => a.lastAccessAt - b.lastAccessAt);
      for (const item of remaining) {
        if (totalBytes <= softCap) break;
        victims.push(item);
        totalBytes -= item.byteSize;
      }
    }

    if (victims.length > 0) {
      const byStore = new Map();
      for (const v of victims) {
        const list = byStore.get(v.storeName) || [];
        list.push(v.cacheKey);
        byStore.set(v.storeName, list);
      }
      for (const [storeName, keys] of byStore.entries()) {
        try {
          const tx = db.transaction(storeName, "readwrite");
          const store = tx.objectStore(storeName);
          for (const k of keys) {
            try { store.delete(k); } catch {}
          }
        } catch {}
      }
    }
    return { evicted: victims.length, totalBytes };
  } catch {
    return { evicted: 0, totalBytes: 0 };
  } finally {
    trimInFlight = false;
  }
}
