import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { sendJson } from "./protocol.js";
import {
  detectAuthPageLanguage,
  extractCredentialFromInput,
  renderAuthPageHtml,
} from "./auth-page.js";
import { extractRequestOrigin, normalizeHttpOrigin } from "./remote-links.js";

export { extractCredentialFromInput };

function safeEqual(a, b) {
  const left = Buffer.from(String(a ?? ""), "utf8");
  const right = Buffer.from(String(b ?? ""), "utf8");
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

function randomToken(bytes = 32) {
  return randomBytes(bytes).toString("base64url");
}

function pkceChallenge(verifier) {
  return createHash("sha256").update(verifier).digest("base64url");
}

async function readRequestBody(req, maxBytes = 65536) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      throw new Error("Request body too large.");
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export const UI_SESSION_TTL_SECONDS = 30 * 24 * 3600;
export const UI_SESSION_TTL_MS = UI_SESSION_TTL_SECONDS * 1000;
export const UI_SESSION_RENEW_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const UI_SESSION_TOKEN_PREFIX = "lmcp_ui_v3.";
export const TRUSTED_MOBILE_ORIGINS = Object.freeze([
  "https://appassets.androidplatform.net",
  "http://appassets.androidplatform.net",
]);

export const UI_COOKIE_NAME = "lmcp_ui_sess";
export const SUPPORTED_OAUTH_SCOPES = Object.freeze(["local.read", "local.control"]);
const OAUTH_CSRF_BUCKET_MS = 60 * 60 * 1000;

export function parseCookieHeader(header) {
  const out = {};
  if (typeof header !== "string" || !header) return out;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (!k) continue;
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

export function parseOAuthScopes(rawScope) {
  const text = String(rawScope ?? "").trim();
  if (!text) return ["local.read"];
  const requested = new Set(text.split(/\s+/).filter(Boolean));
  const out = SUPPORTED_OAUTH_SCOPES.filter((scope) => requested.has(scope));
  return out.length > 0 ? out : ["local.read"];
}

export function normalizeOAuthScope(rawScope) {
  return parseOAuthScopes(rawScope).join(" ");
}

export function isTrustedMobileOrigin(rawOrigin) {
  const normalized = String(rawOrigin || "").trim().replace(/\/+$/, "").toLowerCase();
  if (!normalized) return false;
  return TRUSTED_MOBILE_ORIGINS.includes(normalized);
}

export function signUiSessionToken({
  secretKey = "",
  peerToken = "",
  peerDeviceId = "",
  permission = "",
  nowMs = Date.now(),
  ttlMs = UI_SESSION_TTL_MS,
} = {}) {
  const iat = Math.floor(Number(nowMs));
  const ttl = Math.max(1000, Math.floor(Number(ttlMs) || UI_SESSION_TTL_MS));
  if (!Number.isFinite(iat)) return null;
  const exp = iat + ttl;
  const cleanPeerToken = String(peerToken || "").trim();
  let payload;
  let hmacKey;
  if (cleanPeerToken) {
    const pid = String(peerDeviceId || "").trim();
    const perm = String(permission || "readonly").trim() || "readonly";
    payload = { v: 3, iat, exp, k: "peer", pid, perm };
    hmacKey = `lmcp-ui-session-v3:peer:${pid}:${cleanPeerToken}`;
  } else {
    const sk = String(secretKey || "");
    if (!sk) return null;
    payload = { v: 3, iat, exp, k: "sk" };
    hmacKey = `lmcp-ui-session-v3:sk:${sk}`;
  }
  const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const body = `${UI_SESSION_TOKEN_PREFIX}${payloadB64}`;
  const sig = createHmac("sha256", hmacKey).update(body).digest("base64url");
  return {
    token: `${body}.${sig}`,
    issuedAt: iat,
    expiresAt: exp,
    ttlSeconds: Math.floor(ttl / 1000),
    kind: cleanPeerToken ? "peer" : "owner",
  };
}

export function verifyUiSessionToken(
  rawToken,
  {
    secretKey = "",
    peerToken = "",
    resolvePeerCredential = null,
    nowMs = Date.now(),
    ttlMs = UI_SESSION_TTL_MS,
    renewIntervalMs = UI_SESSION_RENEW_INTERVAL_MS,
  } = {}
) {
  const raw = String(rawToken || "").trim();
  const now = Number(nowMs);
  if (!raw || !Number.isFinite(now)) return null;
  const ttl = Math.max(1000, Number(ttlMs) || UI_SESSION_TTL_MS);
  const renewInterval = Math.max(0, Number(renewIntervalMs) || UI_SESSION_RENEW_INTERVAL_MS);

  if (raw.startsWith(UI_SESSION_TOKEN_PREFIX)) {
    const rest = raw.slice(UI_SESSION_TOKEN_PREFIX.length);
    const dotIdx = rest.indexOf(".");
    if (dotIdx <= 0 || rest.indexOf(".", dotIdx + 1) !== -1) return null;
    const payloadB64 = rest.slice(0, dotIdx);
    const sig = rest.slice(dotIdx + 1);
    if (!payloadB64 || !sig) return null;
    let payload;
    try {
      payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
    } catch {
      return null;
    }
    if (!payload || payload.v !== 3) return null;
    const iat = Number(payload.iat);
    const exp = Number(payload.exp);
    if (!Number.isFinite(iat) || !Number.isFinite(exp) || iat <= 0 || exp <= iat || exp <= now) {
      return null;
    }
    const body = `${UI_SESSION_TOKEN_PREFIX}${payloadB64}`;
    const elapsedMs = Math.max(0, now - iat);
    const remainingMs = exp - now;
    const needsRenewal = elapsedMs >= renewInterval || remainingMs <= ttl - renewInterval;

    if (payload.k === "peer") {
      const pid = String(payload.pid || "").trim();
      let cred = null;
      if (typeof resolvePeerCredential === "function") {
        cred = resolvePeerCredential(pid);
      } else if (peerToken) {
        cred = { peerToken, deviceId: pid, permission: payload.perm || "readonly" };
      }
      const activePeerToken = String(cred?.peerToken || cred?.token || "").trim();
      if (!activePeerToken) return null;
      const expected = createHmac("sha256", `lmcp-ui-session-v3:peer:${pid}:${activePeerToken}`)
        .update(body)
        .digest("base64url");
      if (!safeEqual(sig, expected)) return null;
      return {
        valid: true,
        version: 3,
        isLegacy: false,
        kind: "peer",
        peerDeviceId: pid || String(cred?.deviceId || ""),
        peerAlias: String(cred?.alias || ""),
        permission: String(cred?.permission || payload.perm || "readonly"),
        peerToken: activePeerToken,
        issuedAt: iat,
        expiresAt: exp,
        elapsedMs,
        remainingMs,
        needsRenewal,
      };
    }

    if (payload.k === "sk" || !payload.k) {
      const sk = String(secretKey || "");
      if (!sk) return null;
      const expected = createHmac("sha256", `lmcp-ui-session-v3:sk:${sk}`)
        .update(body)
        .digest("base64url");
      if (!safeEqual(sig, expected)) return null;
      return {
        valid: true,
        version: 3,
        isLegacy: false,
        kind: "owner",
        issuedAt: iat,
        expiresAt: exp,
        elapsedMs,
        remainingMs,
        needsRenewal,
      };
    }

    return null;
  }

  // Backward compatibility for legacy v2 tokens (`<expMs>.<sig>`): always trigger upgrade to v3 + SameSite=Lax.
  const sk = String(secretKey || "");
  if (!sk) return null;
  const dotIdx = raw.indexOf(".");
  if (dotIdx <= 0 || raw.indexOf(".", dotIdx + 1) !== -1) return null;
  const expStr = raw.slice(0, dotIdx);
  const sig = raw.slice(dotIdx + 1);
  if (!expStr || !sig) return null;
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp <= now) return null;
  const expected = createHmac("sha256", `lmcp-ui-session-v2:${sk}`)
    .update(expStr)
    .digest("base64url");
  if (!safeEqual(sig, expected)) return null;
  const remainingMs = exp - now;
  const issuedAt = exp - ttl;
  return {
    valid: true,
    version: 2,
    isLegacy: true,
    kind: "owner",
    issuedAt,
    expiresAt: exp,
    elapsedMs: Math.max(0, now - issuedAt),
    remainingMs,
    needsRenewal: true,
  };
}

export function createAuthService({ config, peerStore = null, now = () => Date.now() }) {
  let activePeerStore = peerStore;
  const oauthClients = new Map();
  const oauthCodes = new Map();
  const consumedCodes = new Map();
  const oauthTokens = new Map();
  const oauthGrants = new Map();
  const mcpSessions = new Map();
  const MAX_OAUTH_CLIENTS = 128;
  const MAX_OAUTH_CODES = 512;
  const MAX_OAUTH_TOKENS = 512;
  const MAX_OAUTH_GRANTS = 256;
  const MAX_USED_CODES = 512;
  const MAX_MCP_SESSIONS = 512;
  const REGISTER_WINDOW_MS = 60 * 1000;
  const MAX_REGISTRATIONS_PER_WINDOW = 20;
  const PENDING_CLIENT_TTL_MS = 30 * 60 * 1000;
  let registerWindowStart = now();
  let registrationCount = 0;
  const MCP_SESSION_TTL_MS = 24 * 60 * 60 * 1000;
  let lastSessionsFileSig = "";
  let lastGrantsFileSig = "";

  function pruneBoundedExpiryMap(map, maxEntries, nowMs = Date.now()) {
    for (const [k, v] of map) {
      if (!v || (Number.isFinite(v.expiresAt) && v.expiresAt <= nowMs)) {
        map.delete(k);
      }
    }
    while (map.size >= maxEntries) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  }

  function getAuthFingerprint() {
    const sk = String(config?.state?.secretKey || "");
    const pin = String(config?.state?.controlPin || "");
    return createHash("sha256").update(`localmcp-auth-fp:${sk}\0${pin}`).digest("hex");
  }

  config?.onSecretRotated?.(() => {
    oauthCodes.clear();
    consumedCodes.clear();
    oauthTokens.clear();
    oauthGrants.clear();
    mcpSessions.clear();
    lastGrantsFileSig = "";
    lastSessionsFileSig = "";
    for (const p of [getSessionsStorePath(), getUsedCodesStorePath(), getGrantsStorePath()]) {
      if (p) {
        try { fs.rmSync(p, { force: true }); } catch {}
      }
    }
  });

  function getClientsStorePath() {
    const dir = config?.state?.artifactDir;
    return dir ? path.join(dir, "oauth-clients.json") : "";
  }

  function getUsedCodesStorePath() {
    const dir = config?.state?.artifactDir;
    return dir ? path.join(dir, "oauth-used-codes.json") : "";
  }

  function getGrantsStorePath() {
    const dir = config?.state?.artifactDir;
    return dir ? path.join(dir, "oauth-grants.json") : "";
  }

  function writeJsonAtomic(storePath, data) {
    if (!storePath) return;
    fs.mkdirSync(path.dirname(storePath), { recursive: true });
    const tmp = `${storePath}.${randomBytes(4).toString("hex")}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", "utf8");
      for (let attempt = 0; ; attempt += 1) {
        try {
          fs.renameSync(tmp, storePath);
          break;
        } catch (error) {
          if (process.platform !== "win32" || attempt >= 6 || !["EPERM", "EBUSY", "EACCES"].includes(error?.code)) throw error;
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15 * (attempt + 1));
        }
      }
    } catch (err) {
      try { fs.rmSync(tmp, { force: true }); } catch {}
      throw err;
    }
  }

  function normalizeClientRecord(item) {
    const clientId = String(item?.clientId || "").trim();
    if (!clientId || !Array.isArray(item?.redirectUris)) return null;
    const redirectUris = Array.from(
      new Set(item.redirectUris.map((uri) => String(uri ?? "")).filter((uri) => uri.length > 0))
    );
    if (redirectUris.length === 0) return null;
    return {
      clientId,
      clientName: String(item.clientName || "MCP Client"),
      redirectUris,
      ...(Number.isFinite(item.pendingExpiresAt) ? { pendingExpiresAt: item.pendingExpiresAt } : {}),
    };
  }

  function isExpiredPendingClient(client) {
    return Number.isFinite(client?.pendingExpiresAt) && client.pendingExpiresAt <= now();
  }

  function readClientsFromDisk(storePath) {
    if (!storePath || !fs.existsSync(storePath)) return [];
    try {
      const parsed = JSON.parse(fs.readFileSync(storePath, "utf8"));
      if (!Array.isArray(parsed?.clients)) return [];
      const out = [];
      for (const item of parsed.clients) {
        const normalized = normalizeClientRecord(item);
        if (normalized && !isExpiredPendingClient(normalized)) out.push(normalized);
      }
      return out;
    } catch {
      return [];
    }
  }

  function loadPersistedClients() {
    for (const [id, client] of oauthClients) {
      if (isExpiredPendingClient(client)) oauthClients.delete(id);
    }
    const diskClients = readClientsFromDisk(getClientsStorePath());
    for (const item of diskClients) {
      const current = oauthClients.get(item.clientId);
      if (!current || Number.isFinite(current.pendingExpiresAt) || !Number.isFinite(item.pendingExpiresAt)) {
        oauthClients.set(item.clientId, item);
      }
    }
  }

  function savePersistedClients(touchClientId = "") {
    const storePath = getClientsStorePath();
    if (!storePath) return true;
    try {
      const merged = new Map();
      for (const item of readClientsFromDisk(storePath)) {
        merged.set(item.clientId, item);
      }
      for (const [cid, item] of oauthClients.entries()) {
        const normalized = normalizeClientRecord(item);
        if (normalized && !isExpiredPendingClient(normalized)) {
          const existing = merged.get(cid);
          if (existing && !Number.isFinite(existing.pendingExpiresAt) && Number.isFinite(normalized.pendingExpiresAt)) continue;
          merged.delete(cid);
          merged.set(cid, normalized);
        }
      }
      if (touchClientId && merged.has(touchClientId)) {
        const touched = merged.get(touchClientId);
        merged.delete(touchClientId);
        merged.set(touchClientId, touched);
      }
      if (merged.size > MAX_OAUTH_CLIENTS) return false;
      const all = Array.from(merged.values());
      writeJsonAtomic(storePath, { clients: all });
      oauthClients.clear();
      for (const item of all) {
        oauthClients.set(item.clientId, item);
      }
      return true;
    } catch { return false; }
  }

  function getSessionsStorePath() {
    const dir = config?.state?.artifactDir;
    return dir ? path.join(dir, "mcp-sessions.json") : "";
  }

  function readMcpSessionsFromDisk(storePath, now = Date.now()) {
    if (!storePath || !fs.existsSync(storePath)) return [];
    try {
      const parsed = JSON.parse(fs.readFileSync(storePath, "utf8"));
      if (parsed?.authFingerprint && parsed.authFingerprint !== getAuthFingerprint()) {
        return [];
      }
      if (!Array.isArray(parsed?.sessions)) return [];
      const out = [];
      for (const item of parsed.sessions) {
        if (item?.sessionId && Number(item.expiresAt) > now) {
          out.push({
            sessionId: String(item.sessionId),
            clientName: String(item.clientName || "").slice(0, 80),
            clientVersion: String(item.clientVersion || "").slice(0, 40),
            clientSessionId: String(item.clientSessionId || "").slice(0, 120),
            createdAt: Number(item.createdAt) || now,
            lastSeenAt: Number(item.lastSeenAt) || now,
            expiresAt: Number(item.expiresAt),
          });
        }
      }
      return out;
    } catch {
      return [];
    }
  }

  function getFileSigSafe(filePath) {
    if (!filePath) return "";
    try {
      const st = fs.statSync(filePath);
      return `${st.size}:${st.mtimeMs}`;
    } catch {
      return "";
    }
  }

  function loadPersistedMcpSessions({ force = false } = {}) {
    const storePath = getSessionsStorePath();
    const sig = getFileSigSafe(storePath);
    if (!force && sig === lastSessionsFileSig) return;
    lastSessionsFileSig = sig;
    if (!sig) return;
    const now = Date.now();
    for (const item of readMcpSessionsFromDisk(storePath, now)) {
      const existing = mcpSessions.get(item.sessionId);
      if (!existing || item.lastSeenAt > existing.lastSeenAt) {
        mcpSessions.set(item.sessionId, item);
      }
    }
  }

  function savePersistedMcpSessions() {
    const storePath = getSessionsStorePath();
    if (!storePath) return;
    const now = Date.now();
    try {
      const merged = new Map();
      for (const item of readMcpSessionsFromDisk(storePath, now)) {
        merged.set(item.sessionId, item);
      }
      for (const [sid, entry] of mcpSessions.entries()) {
        if (entry && entry.expiresAt > now) {
          merged.delete(sid);
          merged.set(sid, entry);
        }
      }
      const all = Array.from(merged.values()).slice(-MAX_MCP_SESSIONS);
      writeJsonAtomic(storePath, { authFingerprint: getAuthFingerprint(), sessions: all });
      lastSessionsFileSig = getFileSigSafe(storePath);
    } catch {}
  }

  function readUsedCodesFromDisk(storePath, now = Date.now()) {
    if (!storePath || !fs.existsSync(storePath)) return [];
    try {
      const parsed = JSON.parse(fs.readFileSync(storePath, "utf8"));
      if (parsed?.authFingerprint && parsed.authFingerprint !== getAuthFingerprint()) {
        return [];
      }
      if (!Array.isArray(parsed?.used)) return [];
      return parsed.used
        .filter((item) => item?.id && Number(item.exp) > now)
        .map((item) => ({ id: String(item.id), exp: Number(item.exp) }));
    } catch {
      return [];
    }
  }

  function isCodeConsumed(codeHash) {
    const now = Date.now();
    for (const [id, exp] of consumedCodes) {
      if (exp <= now) consumedCodes.delete(id);
    }
    const memExp = consumedCodes.get(codeHash);
    if (memExp && memExp > now) return true;
    for (const item of readUsedCodesFromDisk(getUsedCodesStorePath(), now)) {
      consumedCodes.set(item.id, item.exp);
    }
    const syncedExp = consumedCodes.get(codeHash);
    return Boolean(syncedExp && syncedExp > now);
  }

  function markCodeConsumed(codeHash, expiresAt) {
    const now = Date.now();
    const exp = Math.max(now + 1000, Number(expiresAt) || now + 5 * 60 * 1000);
    consumedCodes.set(codeHash, exp);
    const storePath = getUsedCodesStorePath();
    if (!storePath) return;
    try {
      const merged = new Map();
      for (const item of readUsedCodesFromDisk(storePath, now)) {
        merged.set(item.id, item.exp);
      }
      for (const [id, e] of consumedCodes.entries()) {
        if (e > now) merged.set(id, e);
      }
      const used = Array.from(merged.entries())
        .slice(-MAX_USED_CODES)
        .map(([id, e]) => ({ id, exp: e }));
      writeJsonAtomic(storePath, { authFingerprint: getAuthFingerprint(), used });
    } catch {}
  }

  function normalizeGrantRecord(item) {
    const grantId = String(item?.grantId || "").trim();
    const clientId = String(item?.clientId || "").trim();
    if (!grantId || !clientId) return null;
    const scope = normalizeOAuthScope(item?.scope);
    const createdAt = Number(item?.createdAt) || now();
    const lastUsedAt = Number(item?.lastUsedAt) || createdAt;
    const expiresAt = Number(item?.expiresAt) || 0;
    const revokedAt = Number.isFinite(item?.revokedAt) && item.revokedAt > 0 ? Number(item.revokedAt) : null;
    return {
      grantId,
      clientId,
      clientName: String(item?.clientName || "MCP Client").slice(0, 120),
      redirectUri: String(item?.redirectUri || ""),
      scope,
      scopes: parseOAuthScopes(scope),
      authMethod: ["session", "pin", "key"].includes(item?.authMethod) ? item.authMethod : "key",
      createdAt,
      lastUsedAt,
      expiresAt,
      revokedAt,
    };
  }

  function mergeGrantRecords(a, b) {
    if (!a) return b;
    if (!b) return a;
    const revokedAt =
      Number.isFinite(a.revokedAt) && Number.isFinite(b.revokedAt)
        ? Math.min(a.revokedAt, b.revokedAt)
        : Number.isFinite(a.revokedAt)
          ? a.revokedAt
          : Number.isFinite(b.revokedAt)
            ? b.revokedAt
            : null;
    return {
      ...a,
      ...b,
      createdAt: Math.min(a.createdAt || b.createdAt, b.createdAt || a.createdAt),
      lastUsedAt: Math.max(a.lastUsedAt || 0, b.lastUsedAt || 0),
      expiresAt: Math.max(a.expiresAt || 0, b.expiresAt || 0),
      revokedAt,
    };
  }

  function readGrantsFromDisk(storePath) {
    if (!storePath || !fs.existsSync(storePath)) return [];
    try {
      const parsed = JSON.parse(fs.readFileSync(storePath, "utf8"));
      if (parsed?.authFingerprint && parsed.authFingerprint !== getAuthFingerprint()) {
        return [];
      }
      if (!Array.isArray(parsed?.grants)) return [];
      const out = [];
      for (const item of parsed.grants) {
        const normalized = normalizeGrantRecord(item);
        if (normalized) out.push(normalized);
      }
      return out;
    } catch {
      return [];
    }
  }

  function loadPersistedGrants({ force = false } = {}) {
    const storePath = getGrantsStorePath();
    if (!storePath) return;
    const sig = getFileSigSafe(storePath);
    if (!force && sig === lastGrantsFileSig) return;
    lastGrantsFileSig = sig;
    if (!sig) return;
    for (const item of readGrantsFromDisk(storePath)) {
      const merged = mergeGrantRecords(oauthGrants.get(item.grantId), item);
      oauthGrants.set(item.grantId, merged);
    }
  }

  function pruneGrantMap(map, nowMs = now()) {
    for (const [gid, item] of map) {
      if (!item) {
        map.delete(gid);
        continue;
      }
      if (item.expiresAt > 0 && item.expiresAt <= nowMs && Number.isFinite(item.revokedAt)) {
        map.delete(gid);
      }
    }
    if (map.size <= MAX_OAUTH_GRANTS) return;
    const ordered = Array.from(map.values()).sort((a, b) => {
      const aRev = Number.isFinite(a.revokedAt) ? 0 : 1;
      const bRev = Number.isFinite(b.revokedAt) ? 0 : 1;
      if (aRev !== bRev) return aRev - bRev;
      return (a.lastUsedAt || a.createdAt || 0) - (b.lastUsedAt || b.createdAt || 0);
    });
    const toRemove = map.size - MAX_OAUTH_GRANTS;
    for (let i = 0; i < toRemove && i < ordered.length; i += 1) {
      map.delete(ordered[i].grantId);
    }
  }

  function savePersistedGrants() {
    const storePath = getGrantsStorePath();
    if (!storePath) return true;
    try {
      const merged = new Map();
      for (const item of readGrantsFromDisk(storePath)) {
        merged.set(item.grantId, item);
      }
      for (const [gid, item] of oauthGrants.entries()) {
        const normalized = normalizeGrantRecord(item);
        if (!normalized) continue;
        merged.set(gid, mergeGrantRecords(merged.get(gid), normalized));
      }
      pruneGrantMap(merged, now());
      const grants = Array.from(merged.values());
      writeJsonAtomic(storePath, { authFingerprint: getAuthFingerprint(), grants });
      oauthGrants.clear();
      for (const item of grants) {
        oauthGrants.set(item.grantId, item);
      }
      lastGrantsFileSig = getFileSigSafe(storePath);
      return true;
    } catch {
      return false;
    }
  }

  function purgeInMemoryByGrant(predicate) {
    for (const [code, rec] of oauthCodes.entries()) {
      if (rec && predicate(rec)) oauthCodes.delete(code);
    }
    for (const [tok, rec] of oauthTokens.entries()) {
      if (rec && predicate(rec)) oauthTokens.delete(tok);
    }
  }

  function createOAuthGrant({ clientId, clientName, redirectUri, scope, authMethod, expiresAt }) {
    loadPersistedGrants({ force: true });
    const nowMs = now();
    const normalizedScope = normalizeOAuthScope(scope);
    const record = normalizeGrantRecord({
      grantId: `gr_${randomToken(12)}`,
      clientId,
      clientName,
      redirectUri,
      scope: normalizedScope,
      authMethod,
      createdAt: nowMs,
      lastUsedAt: nowMs,
      expiresAt: Number(expiresAt) || nowMs + 90 * 86400 * 1000,
      revokedAt: null,
    });
    oauthGrants.set(record.grantId, record);
    savePersistedGrants();
    return record;
  }

  function isGrantRevoked(grantId) {
    const gid = String(grantId || "").trim();
    if (!gid) return false;
    loadPersistedGrants();
    const record = oauthGrants.get(gid);
    return Boolean(record && Number.isFinite(record.revokedAt) && record.revokedAt > 0);
  }

  function touchOAuthGrant(grantId, nextExpiresAt = 0) {
    const gid = String(grantId || "").trim();
    if (!gid) return;
    loadPersistedGrants();
    const record = oauthGrants.get(gid);
    if (!record || Number.isFinite(record.revokedAt)) return;
    const nowMs = now();
    record.lastUsedAt = nowMs;
    if (nextExpiresAt > (record.expiresAt || 0)) {
      record.expiresAt = nextExpiresAt;
    }
    oauthGrants.set(gid, record);
    savePersistedGrants();
  }

  function listOAuthGrants({ includeRevoked = true } = {}) {
    loadPersistedGrants({ force: true });
    const nowMs = now();
    const items = [];
    for (const record of oauthGrants.values()) {
      const revoked = Number.isFinite(record.revokedAt) && record.revokedAt > 0;
      if (revoked && !includeRevoked) continue;
      const expired = record.expiresAt > 0 && record.expiresAt <= nowMs;
      items.push({
        grantId: record.grantId,
        clientId: record.clientId,
        clientName: record.clientName,
        redirectUri: record.redirectUri,
        scope: record.scope,
        scopes: parseOAuthScopes(record.scope),
        authMethod: record.authMethod,
        createdAt: record.createdAt,
        lastUsedAt: record.lastUsedAt,
        expiresAt: record.expiresAt,
        revokedAt: revoked ? record.revokedAt : null,
        status: revoked ? "revoked" : expired ? "expired" : "active",
      });
    }
    items.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    return items;
  }

  function revokeOAuthGrant(grantId) {
    const gid = String(grantId || "").trim();
    if (!gid) return { ok: false, revoked: false, grantId: "" };
    loadPersistedGrants({ force: true });
    const existing = oauthGrants.get(gid);
    if (!existing) return { ok: true, revoked: false, grantId: gid };
    const alreadyRevoked = Number.isFinite(existing.revokedAt) && existing.revokedAt > 0;
    if (!alreadyRevoked) {
      existing.revokedAt = now();
      oauthGrants.set(gid, existing);
      purgeInMemoryByGrant((rec) => rec.grantId === gid);
      savePersistedGrants();
    }
    return { ok: true, revoked: !alreadyRevoked, grantId: gid, clientId: existing.clientId };
  }

  function revokeOAuthClient(clientId) {
    const cid = String(clientId || "").trim();
    if (!cid) return { ok: false, revokedCount: 0, clientId: "" };
    loadPersistedGrants({ force: true });
    const nowMs = now();
    let revokedCount = 0;
    for (const [gid, record] of oauthGrants.entries()) {
      if (record.clientId === cid && !Number.isFinite(record.revokedAt)) {
        record.revokedAt = nowMs;
        oauthGrants.set(gid, record);
        revokedCount += 1;
      }
    }
    purgeInMemoryByGrant((rec) => rec.clientId === cid);
    if (revokedCount > 0) savePersistedGrants();
    return { ok: true, revokedCount, clientId: cid };
  }

  function revokeAllOAuthGrants() {
    loadPersistedGrants({ force: true });
    const nowMs = now();
    let revokedCount = 0;
    for (const [gid, record] of oauthGrants.entries()) {
      if (!Number.isFinite(record.revokedAt)) {
        record.revokedAt = nowMs;
        oauthGrants.set(gid, record);
        revokedCount += 1;
      }
    }
    oauthCodes.clear();
    oauthTokens.clear();
    if (revokedCount > 0) savePersistedGrants();
    return { ok: true, revokedCount };
  }

  loadPersistedClients();
  loadPersistedMcpSessions();
  loadPersistedGrants();

  function getTokenSigningKey(kind = "access") {
    const base = String(config?.state?.secretKey || "");
    if (!base) return "";
    const pin = String(config?.state?.controlPin || "");
    return createHash("sha256").update(`localmcp-oauth-${kind}:${base}\0${pin}`).digest();
  }

  function signOAuthCsrfToken({ sessionToken, clientId, redirectUri, state, codeChallenge, scope, bucket } = {}) {
    const key = getTokenSigningKey("csrf");
    if (!key || !sessionToken) return "";
    const b = Number.isInteger(bucket) ? bucket : Math.floor(now() / OAUTH_CSRF_BUCKET_MS);
    const sessionHash = createHash("sha256").update(String(sessionToken)).digest("base64url");
    const msg = JSON.stringify([b, sessionHash, String(clientId || ""), String(redirectUri || ""), String(state || ""), String(codeChallenge || ""), normalizeOAuthScope(scope)]);
    const sig = createHmac("sha256", key).update(msg).digest("base64url");
    return `${b}.${sig}`;
  }

  function verifyOAuthCsrfToken(token, { sessionToken, clientId, redirectUri, state, codeChallenge, scope } = {}) {
    const raw = String(token || "").trim();
    if (!raw || !sessionToken) return false;
    const dotIdx = raw.indexOf(".");
    if (dotIdx <= 0 || raw.indexOf(".", dotIdx + 1) !== -1) return false;
    const bucket = Number(raw.slice(0, dotIdx));
    if (!Number.isInteger(bucket)) return false;
    const currentBucket = Math.floor(now() / OAUTH_CSRF_BUCKET_MS);
    if (bucket !== currentBucket && bucket !== currentBucket - 1) return false;
    const expected = signOAuthCsrfToken({ sessionToken, clientId, redirectUri, state, codeChallenge, scope, bucket });
    if (!expected) return false;
    return safeEqual(raw, expected);
  }

  function extractOwnerUiSession(req) {
    const sk = String(config?.state?.secretKey || "");
    if (!sk) return null;
    const cookies = parseCookieHeader(req?.headers?.cookie);
    const raw = String(cookies[UI_COOKIE_NAME] || "").trim();
    if (!raw) return null;
    const verified = verifyUiSessionToken(raw, { secretKey: sk, nowMs: now() });
    if (!verified || !verified.valid || verified.kind === "peer") return null;
    return { token: raw, session: verified };
  }

  function isSameOriginAuthorizePost(req) {
    const secFetchSite = String(req?.headers?.["sec-fetch-site"] || "").trim().toLowerCase();
    if (secFetchSite && secFetchSite !== "same-origin") {
      return false;
    }
    const allowedOriginMatches = (rawOrigin) => {
      const str = String(rawOrigin || "").trim();
      if (!str || str.toLowerCase() === "null") return false;
      try {
        const parsed = new URL(str);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
        const pubOrigin = normalizeHttpOrigin(config?.state?.publicMcpUrl);
        if (pubOrigin && pubOrigin.toLowerCase() === parsed.origin.toLowerCase()) return true;
        const originHost = parsed.host.toLowerCase();
        const fwdHost = String(req?.headers?.["x-forwarded-host"] || "").split(",")[0].trim().toLowerCase();
        const reqHost = String(req?.headers?.host || "").trim().toLowerCase();
        const fwdProto = String(req?.headers?.["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase();
        if (originHost && fwdHost && originHost === fwdHost) {
          if (fwdProto === "https" && parsed.protocol !== "https:") return false;
          return true;
        }
        if (originHost && reqHost && originHost === reqHost) {
          if (!fwdHost && fwdProto === "https" && parsed.protocol !== "https:") return false;
          return true;
        }
      } catch {}
      return false;
    };
    if (req?.headers?.origin !== undefined) {
      return allowedOriginMatches(req.headers.origin);
    }
    if (req?.headers?.referer !== undefined && String(req.headers.referer || "").trim()) {
      return allowedOriginMatches(req.headers.referer);
    }
    return true;
  }

  function signStatelessOAuthCode({ clientId, redirectUri, codeChallenge, codeChallengeMethod, scope, grantId = "", expiresAt }) {
    const key = getTokenSigningKey("code");
    if (!key) return "";
    const payload = Buffer.from(
      JSON.stringify({
        k: "ac",
        c: String(clientId || ""),
        r: String(redirectUri || ""),
        h: String(codeChallenge || ""),
        m: String(codeChallengeMethod || "S256"),
        s: normalizeOAuthScope(scope),
        ...(grantId ? { g: String(grantId) } : {}),
        e: Number(expiresAt),
        af: getAuthFingerprint().slice(0, 16),
        n: randomBytes(8).toString("base64url"),
      }),
      "utf8"
    ).toString("base64url");
    const sig = createHmac("sha256", key).update(payload).digest("base64url");
    return `lmcp_ac_${payload}.${sig}`;
  }

  function verifyStatelessOAuthCode(code) {
    const prefix = "lmcp_ac_";
    if (typeof code !== "string" || !code.startsWith(prefix)) return null;
    const key = getTokenSigningKey("code");
    if (!key) return null;
    const body = code.slice(prefix.length);
    const dotIdx = body.indexOf(".");
    if (dotIdx <= 0) return null;
    const payloadB64 = body.slice(0, dotIdx);
    const providedSig = body.slice(dotIdx + 1);
    const expectedSig = createHmac("sha256", key).update(payloadB64).digest("base64url");
    if (!safeEqual(providedSig, expectedSig)) return null;
    try {
      const decoded = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
      if (decoded?.k !== "ac") return null;
      if (decoded?.af !== getAuthFingerprint().slice(0, 16)) return null;
      const expiresAt = Number(decoded?.e || 0);
      if (!expiresAt || expiresAt <= Date.now()) return null;
      const grantId = String(decoded?.g || "");
      if (grantId && isGrantRevoked(grantId)) return null;
      return {
        clientId: String(decoded.c || ""),
        redirectUri: String(decoded.r || ""),
        codeChallenge: String(decoded.h || ""),
        codeChallengeMethod: String(decoded.m || "S256"),
        scope: normalizeOAuthScope(decoded.s),
        grantId,
        expiresAt,
        authFingerprint: getAuthFingerprint(),
      };
    } catch {
      return null;
    }
  }

  function signStatelessOAuthToken(kind, { clientId, scope, grantId = "", expiresAt }) {
    const key = getTokenSigningKey(kind);
    if (!key) return randomToken(32);
    const payload = Buffer.from(
      JSON.stringify({
        k: kind === "refresh" ? "rt" : "at",
        c: String(clientId || ""),
        s: normalizeOAuthScope(scope),
        ...(grantId ? { g: String(grantId) } : {}),
        e: Number(expiresAt),
        n: randomBytes(8).toString("base64url"),
      }),
      "utf8"
    ).toString("base64url");
    const sig = createHmac("sha256", key).update(payload).digest("base64url");
    return `lmcp_${kind === "refresh" ? "rt" : "at"}_${payload}.${sig}`;
  }

  function verifyStatelessOAuthToken(token, expectedKind = "access") {
    const prefix = expectedKind === "refresh" ? "lmcp_rt_" : "lmcp_at_";
    const expectedTag = expectedKind === "refresh" ? "rt" : "at";
    if (typeof token !== "string" || !token.startsWith(prefix)) return null;
    const key = getTokenSigningKey(expectedKind);
    if (!key) return null;
    const body = token.slice(prefix.length);
    const dotIdx = body.indexOf(".");
    if (dotIdx <= 0) return null;
    const payloadB64 = body.slice(0, dotIdx);
    const providedSig = body.slice(dotIdx + 1);
    const expectedSig = createHmac("sha256", key).update(payloadB64).digest("base64url");
    if (!safeEqual(providedSig, expectedSig)) return null;
    try {
      const decoded = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
      if (decoded?.k !== expectedTag) return null;
      const expiresAt = Number(decoded?.e || 0);
      if (!expiresAt || expiresAt <= Date.now()) return null;
      const grantId = String(decoded?.g || "");
      if (grantId && isGrantRevoked(grantId)) return null;
      return {
        clientId: String(decoded.c || ""),
        scope: normalizeOAuthScope(decoded.s),
        grantId,
        expiresAt,
      };
    } catch {
      return null;
    }
  }

  function isDirectLoopback(req) {
    if (
      req.headers["x-forwarded-for"] ||
      req.headers["x-forwarded-host"] ||
      req.headers["x-forwarded-proto"] ||
      req.headers["cf-connecting-ip"] ||
      req.headers["x-real-ip"] ||
      req.headers["forwarded"]
    ) {
      return false;
    }
    const addr = String(req.socket?.remoteAddress || "");
    return addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";
  }

  function getLoopbackHosts() {
    const port = Number(config?.state?.port);
    if (!Number.isInteger(port) || port <= 0) return [];
    return ["127.0.0.1", "localhost", "[::1]"].map((host) => (port === 80 ? host : `${host}:${port}`));
  }

  function isLoopbackHostHeader(req) {
    const host = String(req.headers.host || "").trim().toLowerCase();
    if (!host) return false;
    return getLoopbackHosts().includes(host);
  }

  function hasCrossSiteWebOrigin(req) {
    if (String(req.headers["sec-fetch-site"] || "").trim().toLowerCase() === "cross-site") {
      return true;
    }
    if (req.headers.origin !== undefined) {
      const origin = String(req.headers.origin || "").trim().toLowerCase();
      if (/^https?:\/\//i.test(origin)) {
        const allowed = getLoopbackHosts().map((host) => `http://${host}`);
        if (!allowed.includes(origin)) {
          return true;
        }
      }
    }
    return false;
  }

  function isRawTcpTunnelActive() {
    return (
      config.state.connectionMode !== "local" &&
      String(config.state.tunnelMode || "").trim().toLowerCase() === "frp_custom" &&
      String(config.state.frpProxyType || "").trim().toLowerCase() === "tcp"
    );
  }

  function isTrustedDirectLoopback(req) {
    return (
      isDirectLoopback(req) &&
      isLoopbackHostHeader(req) &&
      !hasCrossSiteWebOrigin(req) &&
      !isRawTcpTunnelActive()
    );
  }

  function extractSecretKey(req, url) {
    const headerKey = req.headers["x-secret-key"];
    if (typeof headerKey === "string" && headerKey.trim()) {
      return headerKey.trim();
    }
    return String(url.searchParams.get("secret-key") || "").trim();
  }

  function extractBearerToken(req) {
    const header = req.headers.authorization;
    if (typeof header !== "string") return "";
    const match = header.match(/^Bearer\s+(.+)$/i);
    return match ? match[1].trim() : "";
  }

  function extractPeerToken(req, url) {
    const headerToken = req?.headers?.["x-peer-token"];
    if (typeof headerToken === "string" && headerToken.trim()) {
      return headerToken.trim();
    }
    const queryToken = String(url?.searchParams?.get("peer-token") || "").trim();
    if (queryToken) return queryToken;
    const bearer = extractBearerToken(req);
    if (bearer && bearer.startsWith("lmcp_pt_")) {
      return bearer;
    }
    return "";
  }

  function authenticatePeer(req, url) {
    if (!activePeerStore || typeof activePeerStore.verifyPeerToken !== "function") return null;
    const token = extractPeerToken(req, url);
    if (!token) return null;
    return activePeerStore.verifyPeerToken(token);
  }

  function hasValidPeerToken(req, url) {
    return Boolean(authenticatePeer(req, url));
  }

  function setPeerStore(nextStore) {
    activePeerStore = nextStore || null;
  }

  function hasValidSecretKey(req, url) {
    if (!config.state.secretKey) return false;
    const provided = extractSecretKey(req, url);
    if (provided && safeEqual(provided, config.state.secretKey)) return true;
    const bearer = extractBearerToken(req);
    return Boolean(bearer && safeEqual(bearer, config.state.secretKey));
  }

  function pruneExpiredMcpSessions(now = Date.now()) {
    for (const [sid, entry] of mcpSessions) {
      if (!entry || entry.expiresAt <= now) {
        mcpSessions.delete(sid);
      }
    }
    while (mcpSessions.size >= MAX_MCP_SESSIONS) {
      const oldestKey = mcpSessions.keys().next().value;
      if (!oldestKey) break;
      mcpSessions.delete(oldestKey);
    }
  }

  function lookupMcpSession(sessionId) {
    const sid = String(sessionId || "").trim();
    if (!sid) return null;
    let entry = mcpSessions.get(sid);
    if (!entry) {
      loadPersistedMcpSessions();
      entry = mcpSessions.get(sid);
    }
    if (!entry) return null;
    const now = Date.now();
    if (entry.expiresAt <= now) {
      mcpSessions.delete(sid);
      return null;
    }
    mcpSessions.delete(sid);
    entry.lastSeenAt = now;
    entry.expiresAt = now + MCP_SESSION_TTL_MS;
    mcpSessions.set(sid, entry);
    return entry;
  }

  function registerMcpSession(clientInfo = {}, { req } = {}) {
    const now = Date.now();
    const existingSid = String(req?.headers?.["mcp-session-id"] || "").trim();
    const sid = existingSid && lookupMcpSession(existingSid) ? existingSid : `lmcp_sid_${randomToken(16)}`;
    if (!mcpSessions.has(sid)) {
      pruneExpiredMcpSessions(now);
    } else {
      mcpSessions.delete(sid);
    }
    const clientName = String(clientInfo?.name || "").trim().slice(0, 80);
    const clientVersion = String(clientInfo?.version || "").trim().slice(0, 40);
    const clientSessionId = String(clientInfo?.sessionId || "").trim().slice(0, 120);
    mcpSessions.set(sid, {
      sessionId: sid,
      clientName,
      clientVersion,
      clientSessionId,
      createdAt: now,
      lastSeenAt: now,
      expiresAt: now + MCP_SESSION_TTL_MS,
    });
    savePersistedMcpSessions();
    return sid;
  }

  function resolveCaller(req, url, baseAuth = { kind: "anonymous" }) {
    const headers = req?.headers || {};
    const params = url?.searchParams;
    const mcpSessionId = String(headers["mcp-session-id"] || "").trim();
    const sessionEntry = lookupMcpSession(mcpSessionId);
    const headerCaller = String(headers["x-localmcp-caller"] || "").trim().slice(0, 160);
    const queryClient = String(params?.get("client") || params?.get("agent") || "").trim().slice(0, 80);
    const querySession = String(params?.get("session") || "").trim().slice(0, 120);
    const oauthClientId = baseAuth?.kind === "oauth" ? String(baseAuth.clientId || "").trim() : "";
    if (oauthClientId && !oauthClients.has(oauthClientId)) {
      loadPersistedClients();
    }
    const oauthClientName = oauthClientId ? String(oauthClients.get(oauthClientId)?.clientName || oauthClientId) : "";
    const userAgent = String(headers["user-agent"] || "").trim();
    const compactUa = userAgent ? userAgent.split(/\s+/)[0].slice(0, 60) : "";
    const channel =
      baseAuth?.kind === "peer"
        ? "peer"
        : baseAuth?.kind === "oauth"
          ? "oauth"
          : isDirectLoopback(req || { headers: {} })
            ? "loopback"
            : "tunnel";

    let headerClient = headerCaller;
    let headerSession = "";
    const colonIdx = headerCaller.indexOf(":");
    if (colonIdx > 0 && colonIdx < headerCaller.length - 1 && !headerCaller.includes("://")) {
      headerClient = headerCaller.slice(0, colonIdx).trim();
      headerSession = headerCaller.slice(colonIdx + 1).trim();
    }

    const peerClientName =
      baseAuth?.kind === "peer" ? String(baseAuth.peerAlias || baseAuth.peerDeviceId || "peer").trim() : "";

    const clientName =
      headerClient ||
      queryClient ||
      sessionEntry?.clientName ||
      oauthClientName ||
      peerClientName ||
      compactUa ||
      (channel === "loopback" ? "local-client" : "remote-client");

    const sessionId = querySession || headerSession || sessionEntry?.clientSessionId || mcpSessionId || "";

    let id = "";
    if (headerCaller) {
      id = headerCaller;
    } else if (queryClient) {
      id = querySession ? `${queryClient}:${querySession}` : queryClient;
    } else if (sessionEntry?.clientName) {
      id = sessionEntry.clientSessionId
        ? `${sessionEntry.clientName}:${sessionEntry.clientSessionId}`
        : `${sessionEntry.clientName}:${mcpSessionId.slice(0, 18)}`;
    } else if (oauthClientName) {
      id = oauthClientId && oauthClientName !== oauthClientId ? `${oauthClientName}:${oauthClientId}` : oauthClientName;
    } else if (baseAuth?.kind === "peer" && baseAuth.peerDeviceId) {
      id = `peer:${baseAuth.peerDeviceId}`;
    } else if (compactUa) {
      id = `${compactUa}@${channel}`;
    } else {
      id = `${baseAuth?.kind || "anonymous"}@${channel}`;
    }

    const explicit = Boolean(
      headerCaller || queryClient || querySession || sessionEntry?.clientName || oauthClientId || baseAuth?.kind === "peer"
    );
    return {
      id,
      clientName,
      ...(sessionId ? { sessionId } : {}),
      ...(mcpSessionId ? { mcpSessionId } : {}),
      ...(sessionEntry?.clientVersion ? { clientVersion: sessionEntry.clientVersion } : {}),
      channel,
      explicit,
    };
  }

  function authenticateRequest(req, url) {
    let baseAuth = { kind: "anonymous", scope: "" };
    const presentedPeerToken = extractPeerToken(req, url);
    if (hasValidSecretKey(req, url)) {
      baseAuth = { kind: "secret-key", scope: "local.control" };
    } else {
      const peerMatch = authenticatePeer(req, url);
      if (peerMatch) {
        baseAuth = {
          kind: "peer",
          scope: peerMatch.permission === "full" ? "local.read local.control" : "local.read",
          permission: peerMatch.permission,
          peerDeviceId: peerMatch.deviceId,
          peerAlias: peerMatch.alias,
        };
      }
      const token = baseAuth.kind === "anonymous" && !presentedPeerToken ? extractBearerToken(req) : "";
      if (token) {
        const stateless = verifyStatelessOAuthToken(token, "access");
        if (stateless) {
          baseAuth = {
            kind: "oauth",
            scope: stateless.scope,
            clientId: stateless.clientId,
            ...(stateless.grantId ? { grantId: stateless.grantId } : {}),
          };
        } else {
          const record = oauthTokens.get(token);
          if (record) {
            if (
              record.expiresAt <= Date.now() ||
              record.authFingerprint !== getAuthFingerprint() ||
              (record.grantId && isGrantRevoked(record.grantId))
            ) {
              oauthTokens.delete(token);
            } else {
              baseAuth = {
                kind: "oauth",
                scope: record.scope,
                clientId: record.clientId,
                ...(record.grantId ? { grantId: record.grantId } : {}),
              };
            }
          }
        }
      }
      if (baseAuth.kind === "anonymous" && !presentedPeerToken && isTrustedDirectLoopback(req)) {
        baseAuth = { kind: "local", scope: "local.control" };
      }
    }
    return {
      ...baseAuth,
      requestOrigin: extractRequestOrigin(req, config.state.port, config),
      caller: resolveCaller(req, url, baseAuth),
    };
  }

  function requireReadAuth(authContext) {
    if (authContext?.kind === "external-bot") {
      if (authContext.externalReadAuthorized === true) return;
      throw new Error("Bot read authorization required.");
    }
    if (authContext?.kind === "peer") {
      if (!String(authContext.scope || "").trim()) {
        throw new Error("Peer read authorization required.");
      }
      return;
    }
    if (authContext?.kind === "oauth") {
      const scopes = String(authContext.scope || "").split(/\s+/).filter(Boolean);
      if (!scopes.includes("local.read") && !scopes.includes("local.control")) {
        throw new Error("OAuth read scope required.");
      }
    }
    if (
      authContext.kind === "anonymous" ||
      (config.state.quickTunnel &&
        authContext.kind !== "secret-key" &&
        authContext.kind !== "local" &&
        authContext.kind !== "peer")
    ) {
      throw new Error("Read authorization required.");
    }
  }

  function requireControlAuth(controlPin, authContext) {
    if (authContext?.kind === "external-bot") throw new Error("Bot control authorization is unavailable.");
    if (authContext?.kind === "secret-key" || authContext?.kind === "local") return;
    if (authContext?.kind === "peer") {
      const scopes = String(authContext.scope || "").split(/\s+/).filter(Boolean);
      if (authContext.permission === "full" || (authContext.permission !== "readonly" && scopes.includes("local.control"))) {
        return;
      }
      throw new Error("Peer connection is restricted to readonly permissions on this device.");
    }
    if (authContext.kind === "oauth" && String(authContext.scope || "").split(/\s+/).includes("local.control")) {
      return;
    }
    if (config.hasConfiguredControlPin() && controlPin && safeEqual(controlPin, config.state.controlPin)) {
      return;
    }
    throw new Error("Control authorization required (valid secret-key, OAuth local.control token, or control_pin).");
  }

  function requireCapability(flagName, enabled, controlPin, authContext) {
    if (!enabled) {
      throw new Error(`${flagName} is disabled in LocalMCP settings.`);
    }
    requireControlAuth(controlPin, authContext);
  }

  function publicOrigin(req) {
    const configuredOrigin = normalizeHttpOrigin(config.state.publicMcpUrl);
    if (configuredOrigin) return configuredOrigin;
    return extractRequestOrigin(req, config.state.port, config);
  }

  function protectedResourceMetadata(req) {
    const origin = publicOrigin(req);
    return {
      resource: `${origin}${config.state.mcpPath}`,
      authorization_servers: [origin],
      scopes_supported: ["local.read", "local.control"],
      bearer_methods_supported: ["header"],
    };
  }

  function oauthMetadata(req) {
    const origin = publicOrigin(req);
    return {
      issuer: origin,
      authorization_response_iss_parameter_supported: true,
      authorization_endpoint: `${origin}/oauth/authorize`,
      token_endpoint: `${origin}/oauth/token`,
      registration_endpoint: `${origin}/oauth/register`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      scopes_supported: ["local.read", "local.control"],
    };
  }

  async function handleRegister(req, res) {
    const nowMs = now();
    if (nowMs < registerWindowStart || nowMs - registerWindowStart >= REGISTER_WINDOW_MS) {
      registerWindowStart = nowMs;
      registrationCount = 0;
    }
    if (registrationCount >= MAX_REGISTRATIONS_PER_WINDOW) {
      const retry = Math.max(1, Math.ceil((REGISTER_WINDOW_MS - (nowMs - registerWindowStart)) / 1000));
      sendJson(res, 429, { error: "temporarily_unavailable" }, { "Retry-After": String(retry) });
      return;
    }
    registrationCount += 1;
    try {
      const body = JSON.parse((await readRequestBody(req)) || "{}");
      const rawRedirectUris = Array.isArray(body.redirect_uris) ? body.redirect_uris : [];
      if (rawRedirectUris.length === 0 || rawRedirectUris.some((uri) => typeof uri !== "string" || !uri || uri.trim() !== uri)) {
        sendJson(res, 400, {
          error: rawRedirectUris.length === 0 ? "invalid_client_metadata" : "invalid_redirect_uri",
          error_description: "redirect_uris is required.",
        });
        return;
      }
      const redirectUris = Array.from(new Set(rawRedirectUris));
      if (redirectUris.some(uri => {
        try {
          const url = new URL(uri);
          return url.hash || url.username || url.password || !(url.protocol === "https:" ||
            (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)));
        } catch { return true; }
      })) {
        sendJson(res, 400, { error: "invalid_redirect_uri" });
        return;
      }
      loadPersistedClients();
      if (oauthClients.size >= MAX_OAUTH_CLIENTS) {
        sendJson(res, 503, { error: "temporarily_unavailable", error_description: "OAuth client capacity reached." });
        return;
      }
      const clientId = `lmcp_${randomToken(12)}`;
      oauthClients.set(clientId, {
        clientId,
        clientName: String(body.client_name || "MCP Client"),
        redirectUris,
        pendingExpiresAt: now() + PENDING_CLIENT_TTL_MS,
      });
      if (!savePersistedClients(clientId)) {
        oauthClients.delete(clientId);
        sendJson(res, 503, { error: "temporarily_unavailable" });
        return;
      }
      sendJson(res, 201, {
        client_id: clientId,
        client_name: String(body.client_name || "MCP Client"),
        redirect_uris: redirectUris,
        token_endpoint_auth_method: "none",
      });
    } catch (error) {
      sendJson(res, 400, { error: "invalid_request", error_description: error.message });
    }
  }

  async function handleAuthorize(req, res, url) {
    const submitted = req.method === "POST" ? new URLSearchParams(await readRequestBody(req)) : url.searchParams;
    const clientId = String(submitted.get("client_id") || "");
    const redirectUri = String(submitted.get("redirect_uri") || "");
    const state = String(submitted.get("state") || "");
    const codeChallenge = String(submitted.get("code_challenge") || "");
    const codeChallengeMethod = String(submitted.get("code_challenge_method") || "S256");
    const scope = normalizeOAuthScope(submitted.get("scope"));
    const scopes = parseOAuthScopes(scope);
    const approveParam = req.method === "POST" ? String(submitted.get("approve") ?? "") : "";
    const isDeny = req.method === "POST" && approveParam === "0";
    const approve = req.method === "POST" && approveParam === "1";
    const providedPin = extractCredentialFromInput(submitted.get("pin") || "");
    const providedCsrf = String(submitted.get("csrf_token") || "").trim();
    const explicitLang = submitted.get("lang") || url?.searchParams?.get("lang") || "";

    loadPersistedClients();
    let client = clientId ? oauthClients.get(clientId) : null;
    if (!client || !redirectUri || !client.redirectUris.includes(redirectUri)) {
      loadPersistedClients();
      client = clientId ? oauthClients.get(clientId) : null;
    }
    if (!client || !redirectUri || !client.redirectUris.includes(redirectUri)) {
      sendJson(res, 400, { error: "invalid_client", error_description: "Unknown client_id or redirect_uri." });
      return;
    }

    if (!/^[A-Za-z0-9_-]{43}$/.test(codeChallenge) || codeChallengeMethod !== "S256") {
      sendJson(res, 400, { error: "invalid_request" });
      return;
    }

    const usePin = config.hasConfiguredControlPin();
    const ownerSession = extractOwnerUiSession(req);
    const hasSession = Boolean(ownerSession);
    const { lang, hasExplicit } = detectAuthPageLanguage(req, explicitLang, config.state.uiLanguage);
    let hostDisplay = "";
    try {
      hostDisplay = new URL(publicOrigin(req)).host;
    } catch {}
    let redirectHost = "";
    try {
      redirectHost = new URL(redirectUri).host || redirectUri;
    } catch {
      redirectHost = redirectUri;
    }
    const csrfToken = hasSession
      ? signOAuthCsrfToken({
          sessionToken: ownerSession.token,
          clientId,
          redirectUri,
          state,
          codeChallenge,
          scope,
        })
      : "";
    const hiddenFields = {
      client_id: clientId,
      redirect_uri: redirectUri,
      state,
      code_challenge: codeChallenge,
      code_challenge_method: codeChallengeMethod,
      scope,
      ...(hasSession ? { csrf_token: csrfToken } : { approve: "1" }),
    };
    const htmlHeaders = {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      pragma: "no-cache",
      "x-frame-options": "DENY",
      "referrer-policy": "same-origin",
    };

    const renderAuthorizeError = (errorKind) => {
      const accept = String(req?.headers?.accept || "");
      if (accept.includes("application/json") && !accept.includes("text/html")) {
        sendJson(res, 403, { error: errorKind === "csrf" ? "invalid_request" : "access_denied", error_description: errorKind === "csrf" ? "CSRF validation failed." : "Invalid authorization credential." });
        return;
      }
      const errHtml = renderAuthPageHtml({
        mode: "oauth",
        lang,
        hasExplicitLang: hasExplicit,
        usePin,
        hasSession,
        scopes,
        redirectHost,
        hasError: true,
        errorKind,
        clientName: client.clientName,
        serverName: config.state.serverName || "LocalMCP",
        hostDisplay,
        deviceId: config.state.deviceId || "",
        hiddenFields,
      });
      res.writeHead(403, htmlHeaders).end(errHtml);
    };

    if (isDeny) {
      if (hasSession) {
        const csrfOk =
          isSameOriginAuthorizePost(req) &&
          verifyOAuthCsrfToken(providedCsrf, {
            sessionToken: ownerSession.token,
            clientId,
            redirectUri,
            state,
            codeChallenge,
            scope,
          });
        if (!csrfOk) {
          renderAuthorizeError("csrf");
          return;
        }
      }
      const dest = new URL(redirectUri);
      dest.searchParams.set("error", "access_denied");
      dest.searchParams.set("iss", publicOrigin(req));
      if (state) dest.searchParams.set("state", state);
      res.writeHead(302, { Location: dest.toString(), "cache-control": "no-store", "referrer-policy": "no-referrer" }).end();
      return;
    }

    if (approve) {
      const approvalKey = usePin ? config.state.controlPin : config.state.secretKey;
      const hasValidApprovalKey = Boolean(providedPin && approvalKey && safeEqual(providedPin, approvalKey));
      let authMethod = "";
      if (hasSession && !hasValidApprovalKey) {
        const csrfOk =
          isSameOriginAuthorizePost(req) &&
          verifyOAuthCsrfToken(providedCsrf, {
            sessionToken: ownerSession.token,
            clientId,
            redirectUri,
            state,
            codeChallenge,
            scope,
          });
        if (!csrfOk) {
          renderAuthorizeError("csrf");
          return;
        }
        authMethod = "session";
      } else if (hasValidApprovalKey) {
        authMethod = usePin ? "pin" : "key";
      } else {
        renderAuthorizeError("key");
        return;
      }
      if (Number.isFinite(client.pendingExpiresAt)) {
        const approvedClient = { ...client };
        delete approvedClient.pendingExpiresAt;
        oauthClients.set(clientId, approvedClient);
        if (!savePersistedClients(clientId)) {
          oauthClients.set(clientId, client);
          sendJson(res, 503, { error: "temporarily_unavailable" });
          return;
        }
        client = approvedClient;
      }
      const ttl = Math.max(60, Number(config.state.oauthTokenTtlSeconds) || 2592000);
      const refreshTtl = Math.max(ttl, 90 * 86400);
      const grant = createOAuthGrant({
        clientId,
        clientName: client.clientName,
        redirectUri,
        scope,
        authMethod,
        expiresAt: now() + refreshTtl * 1000,
      });
      const expiresAt = Date.now() + 5 * 60 * 1000;
      const statelessCode = signStatelessOAuthCode({
        clientId,
        redirectUri,
        codeChallenge,
        codeChallengeMethod,
        scope,
        grantId: grant.grantId,
        expiresAt,
      });
      const code = statelessCode || randomToken(24);
      if (!statelessCode) {
        pruneBoundedExpiryMap(oauthCodes, MAX_OAUTH_CODES);
        oauthCodes.set(code, {
          clientId,
          redirectUri,
          codeChallenge,
          codeChallengeMethod,
          scope,
          grantId: grant.grantId,
          expiresAt,
          authFingerprint: getAuthFingerprint(),
        });
      }
      const dest = new URL(redirectUri);
      dest.searchParams.set("code", code);
      dest.searchParams.set("iss", publicOrigin(req));
      if (state) dest.searchParams.set("state", state);
      res.writeHead(302, { Location: dest.toString(), "cache-control": "no-store", "referrer-policy": "no-referrer" }).end();
      return;
    }

    const html = renderAuthPageHtml({
      mode: "oauth",
      lang,
      hasExplicitLang: hasExplicit,
      usePin,
      hasSession,
      scopes,
      redirectHost,
      hasError: false,
      clientName: client.clientName,
      serverName: config.state.serverName || "LocalMCP",
      hostDisplay,
      deviceId: config.state.deviceId || "",
      hiddenFields,
    });
    res.writeHead(200, htmlHeaders).end(html);
  }

  async function handleToken(req, res) {
    try {
      const raw = await readRequestBody(req);
      const contentType = String(req.headers["content-type"] || "");
      const params = contentType.includes("application/json")
        ? new URLSearchParams(Object.entries(JSON.parse(raw || "{}")))
        : new URLSearchParams(raw);

      const grantType = params.get("grant_type");
      const clientId = String(params.get("client_id") || "");
      const ttl = Math.max(60, Number(config.state.oauthTokenTtlSeconds) || 2592000);
      const refreshTtl = Math.max(ttl, 90 * 86400);

      if (grantType === "refresh_token") {
        const refreshToken = String(params.get("refresh_token") || "");
        const verified = verifyStatelessOAuthToken(refreshToken, "refresh");
        if (!verified || (clientId && verified.clientId && verified.clientId !== clientId)) {
          sendJson(res, 400, { error: "invalid_grant", error_description: "Invalid or expired refresh_token." });
          return;
        }
        const expiresAt = Date.now() + ttl * 1000;
        const refreshExpiresAt = Date.now() + refreshTtl * 1000;
        const nextAccess = signStatelessOAuthToken("access", {
          clientId: verified.clientId,
          scope: verified.scope,
          grantId: verified.grantId || "",
          expiresAt,
        });
        const nextRefresh = signStatelessOAuthToken("refresh", {
          clientId: verified.clientId,
          scope: verified.scope,
          grantId: verified.grantId || "",
          expiresAt: refreshExpiresAt,
        });
        if (verified.grantId) {
          touchOAuthGrant(verified.grantId, refreshExpiresAt);
        }
        pruneBoundedExpiryMap(oauthTokens, MAX_OAUTH_TOKENS);
        oauthTokens.set(nextAccess, {
          clientId: verified.clientId,
          scope: verified.scope,
          grantId: verified.grantId || "",
          expiresAt,
          authFingerprint: getAuthFingerprint(),
        });
        sendJson(res, 200, {
          access_token: nextAccess,
          refresh_token: nextRefresh,
          token_type: "Bearer",
          expires_in: ttl,
          scope: verified.scope,
        });
        return;
      }

      if (grantType !== "authorization_code") {
        sendJson(res, 400, { error: "unsupported_grant_type" });
        return;
      }

      const code = String(params.get("code") || "");
      const redirectUri = String(params.get("redirect_uri") || "");
      const codeVerifier = String(params.get("code_verifier") || "");

      let record = oauthCodes.get(code) || null;
      if (record) {
        oauthCodes.delete(code);
      } else if (code.startsWith("lmcp_ac_")) {
        const verifiedCode = verifyStatelessOAuthCode(code);
        if (verifiedCode) {
          const codeHash = createHash("sha256").update(code).digest("hex").slice(0, 24);
          if (!isCodeConsumed(codeHash)) {
            markCodeConsumed(codeHash, verifiedCode.expiresAt);
            record = verifiedCode;
          }
        }
      }
      if (
        !record ||
        record.expiresAt <= Date.now() ||
        record.authFingerprint !== getAuthFingerprint() ||
        (record.grantId && isGrantRevoked(record.grantId))
      ) {
        sendJson(res, 400, { error: "invalid_grant", error_description: "Code expired or invalid." });
        return;
      }
      if (record.clientId !== clientId || record.redirectUri !== redirectUri) {
        sendJson(res, 400, { error: "invalid_grant", error_description: "Client or redirect_uri mismatch." });
        return;
      }
      if (record.codeChallenge && pkceChallenge(codeVerifier) !== record.codeChallenge) {
        sendJson(res, 400, { error: "invalid_grant", error_description: "PKCE verification failed." });
        return;
      }

      const expiresAt = Date.now() + ttl * 1000;
      const refreshExpiresAt = Date.now() + refreshTtl * 1000;
      const accessToken = signStatelessOAuthToken("access", {
        clientId,
        scope: record.scope,
        grantId: record.grantId || "",
        expiresAt,
      });
      const refreshToken = signStatelessOAuthToken("refresh", {
        clientId,
        scope: record.scope,
        grantId: record.grantId || "",
        expiresAt: refreshExpiresAt,
      });
      if (record.grantId) {
        touchOAuthGrant(record.grantId, refreshExpiresAt);
      }
      pruneBoundedExpiryMap(oauthTokens, MAX_OAUTH_TOKENS);
      oauthTokens.set(accessToken, {
        clientId,
        scope: record.scope,
        grantId: record.grantId || "",
        expiresAt,
        authFingerprint: getAuthFingerprint(),
      });

      sendJson(res, 200, {
        access_token: accessToken,
        refresh_token: refreshToken,
        token_type: "Bearer",
        expires_in: ttl,
        scope: record.scope,
      });
    } catch (error) {
      sendJson(res, 400, { error: "invalid_request", error_description: error.message });
    }
  }

  return {
    isDirectLoopback,
    isLoopbackHostHeader,
    hasCrossSiteWebOrigin,
    isTrustedDirectLoopback,
    extractSecretKey,
    extractBearerToken,
    hasValidSecretKey,
    extractPeerToken,
    authenticatePeer,
    hasValidPeerToken,
    setPeerStore,
    isTrustedMobileOrigin,
    signUiSessionToken: (opts = {}) =>
      signUiSessionToken({
        secretKey: config.state.secretKey,
        nowMs: now(),
        ...opts,
      }),
    verifyUiSessionToken: (rawToken, opts = {}) =>
      verifyUiSessionToken(rawToken, {
        secretKey: config.state.secretKey,
        nowMs: now(),
        ...opts,
      }),
    registerMcpSession,
    lookupMcpSession,
    resolveCaller,
    authenticateRequest,
    requireReadAuth,
    requireControlAuth,
    requireCapability,
    publicOrigin,
    protectedResourceMetadata,
    oauthMetadata,
    handleRegister,
    handleAuthorize,
    handleToken,
    listOAuthGrants,
    revokeOAuthGrant,
    revokeOAuthClient,
    revokeAllOAuthGrants,
    normalizeOAuthScope,
    parseOAuthScopes,
  };
}
