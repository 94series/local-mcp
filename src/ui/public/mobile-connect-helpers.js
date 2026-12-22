import { isLanPrivateHostname, isLoopbackHostname, normalizeDeepLinkEngine } from "./mobile-nav-helpers.js";

function isPrivateOrLoopbackHost(hostname) {
  return isLoopbackHostname(hostname) || isLanPrivateHostname(hostname);
}

function decodeBase64UrlJson(segment) {
  try {
    const clean = String(segment || "").replace(/-/g, "+").replace(/_/g, "/");
    if (!clean) return null;
    const padded = clean + "===".slice((clean.length + 3) % 4);
    const bin = atob(padded);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
    const text = new TextDecoder().decode(bytes);
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function stripEnginePrefix(engine, sessionId) {
  const normEng = normalizeDeepLinkEngine(engine);
  const sid = String(sessionId || "").trim();
  const idx = sid.indexOf(":");
  if (normEng && idx > 0) {
    if (normalizeDeepLinkEngine(sid.slice(0, idx)) === normEng) {
      return sid.slice(idx + 1).trim();
    }
  }
  return sid;
}

function splitCompositeSession(rawSession, rawEngine = "") {
  const cleanEng = normalizeDeepLinkEngine(rawEngine);
  const cleanSid = String(rawSession || "").trim();
  if (!cleanSid) return { engine: cleanEng, sessionId: "" };
  const idx = cleanSid.indexOf(":");
  if (idx > 0) {
    const prefix = cleanSid.slice(0, idx).trim().toLowerCase();
    const rest = cleanSid.slice(idx + 1).trim();
    if (rest && /^[a-z0-9][a-z0-9_-]{0,31}$/i.test(prefix)) {
      const normPrefix = normalizeDeepLinkEngine(prefix);
      if (!cleanEng || normPrefix === cleanEng) {
        return { engine: cleanEng || normPrefix, sessionId: rest };
      }
    }
  }
  return { engine: cleanEng, sessionId: stripEnginePrefix(cleanEng, cleanSid) };
}

function parseRemoteChatPathname(rawPathname, searchParams = null) {
  const clean = String(rawPathname || "").replace(/\/+$/, "");
  const mDevEng = clean.match(/^\/remote\/chat\/([^/]+)\/([^/]+)\/session\/([^/]+)$/i);
  if (mDevEng) {
    const sp = splitCompositeSession(decodeURIComponent(mDevEng[3]), decodeURIComponent(mDevEng[2]));
    return {
      deviceId: decodeURIComponent(mDevEng[1]).trim(),
      engine: sp.engine,
      sessionId: sp.sessionId,
    };
  }
  const mEng = clean.match(/^\/remote\/chat\/([^/]+)\/session\/?([^/]+)$/i);
  if (mEng) {
    const sp = splitCompositeSession(decodeURIComponent(mEng[2]), decodeURIComponent(mEng[1]));
    return {
      deviceId: searchParams ? String(searchParams.get("deviceId") || searchParams.get("device_id") || "").trim() : "",
      engine: sp.engine,
      sessionId: sp.sessionId,
    };
  }
  const mDev = clean.match(/^\/remote\/chat\/([^/]+)$/i);
  if (mDev) {
    const qSid = searchParams
      ? String(searchParams.get("session") || searchParams.get("sessionId") || searchParams.get("session_id") || "").trim()
      : "";
    const qEng = searchParams ? String(searchParams.get("engine") || "").trim() : "";
    const sp = splitCompositeSession(qSid, qEng);
    return {
      deviceId: decodeURIComponent(mDev[1]).trim(),
      engine: sp.engine,
      sessionId: sp.sessionId,
    };
  }
  const qDev = searchParams ? String(searchParams.get("deviceId") || searchParams.get("device_id") || "").trim() : "";
  const qSid = searchParams
    ? String(searchParams.get("session") || searchParams.get("sessionId") || searchParams.get("session_id") || "").trim()
    : "";
  const qEng = searchParams ? String(searchParams.get("engine") || "").trim() : "";
  const sp = splitCompositeSession(qSid, qEng);
  return { deviceId: qDev, engine: sp.engine, sessionId: sp.sessionId };
}

export function parseMobileConnectInput(rawText, manualKey = "", copy = {}) {
  const c = copy || {};
  const errInvalid = c.connectInvalidInput || "Enter a valid pairing code or URL";
  const errHttps = c.connectPublicHttpBlocked || "HTTPS required for public hosts";
  const raw = String(rawText || "").trim();
  const keyOverride = String(manualKey || "").trim();
  if (!raw) return { error: errInvalid };

  if (/^localmcp:\/\//i.test(raw)) {
    try {
      const pu = new URL(raw);
      const hostAction = String(pu.hostname || "").toLowerCase();
      if (hostAction === "open" || hostAction === "session" || hostAction === "chat") {
        const wrappedUrl = String(pu.searchParams.get("url") || "").trim();
        if (wrappedUrl) {
          const nested = parseMobileConnectInput(wrappedUrl, keyOverride, c);
          if (nested && !nested.error) {
            const extraTok = String(pu.searchParams.get("token") || "").trim();
            const extraDev = String(pu.searchParams.get("deviceId") || pu.searchParams.get("device_id") || "").trim();
            const extraSplit = splitCompositeSession(
              String(pu.searchParams.get("sessionId") || pu.searchParams.get("session_id") || pu.searchParams.get("session") || "").trim(),
              String(pu.searchParams.get("engine") || nested.engine || "").trim()
            );
            nested.token = nested.token || extraTok;
            if (extraDev) nested.deviceId = extraDev;
            if (extraSplit.engine) nested.engine = extraSplit.engine;
            if (extraSplit.sessionId) nested.sessionId = extraSplit.sessionId;
            return nested;
          }
        }
        const directOriginRaw = String(pu.searchParams.get("origin") || "").trim();
        if (directOriginRaw) {
          const directBase = parseMobileConnectInput(directOriginRaw, keyOverride, c);
          if (directBase && !directBase.error) {
            const directSplit = splitCompositeSession(
              String(pu.searchParams.get("sessionId") || pu.searchParams.get("session_id") || pu.searchParams.get("session") || "").trim(),
              String(pu.searchParams.get("engine") || "").trim()
            );
            directBase.deviceId = String(pu.searchParams.get("deviceId") || pu.searchParams.get("device_id") || "").trim();
            directBase.engine = directSplit.engine;
            directBase.sessionId = directSplit.sessionId;
            directBase.token = String(pu.searchParams.get("token") || "").trim();
            return directBase;
          }
        }
      }

      const payload = {};
      const seg = pu.pathname.replace(/^\/+/, "");
      if (seg) {
        const decoded = decodeBase64UrlJson(decodeURIComponent(seg));
        if (decoded) Object.assign(payload, decoded);
        else payload.code = decodeURIComponent(seg);
      }
      pu.searchParams.forEach((v, k) => {
        if (k === "p" || k === "payload") {
          const d = decodeBase64UrlJson(v);
          if (d) Object.assign(payload, d);
        } else {
          payload[k] = v;
        }
      });

      let candidate =
        payload.origin ||
        payload.url ||
        payload.publicHttpUrl ||
        payload.endpoint ||
        (payload.publicWsUrl ? String(payload.publicWsUrl).replace(/^wss:/i, "https:").replace(/^ws:/i, "http:") : "") ||
        (payload.host ? `${isPrivateOrLoopbackHost(String(payload.host).split(":")[0]) ? "http://" : "https://"}${payload.host}` : "");

      const lanRaw = payload.lanAddresses || (payload.lan ? String(payload.lan).split(",") : []);
      const lanCandidates = Array.isArray(lanRaw)
        ? lanRaw
            .map((item) => {
              const s = String(item || "").trim();
              if (!s) return "";
              return /^https?:\/\//i.test(s) ? s : `http://${s}`;
            })
            .filter(Boolean)
        : [];
      if (!candidate && lanCandidates.length > 0) candidate = lanCandidates[0];
      if (!candidate) return { error: errInvalid };

      const u = new URL(candidate);
      if (u.protocol === "http:" && !isPrivateOrLoopbackHost(u.hostname)) return { error: errHttps };
      const rawBackup =
        payload.backupOrigins ||
        payload.altOrigins ||
        payload.fallbackOrigins ||
        payload.fallback ||
        "";
      const backupItems = Array.isArray(rawBackup) ? rawBackup : String(rawBackup || "").split(/[\s,]+/);
      const backupOrigins = [];
      for (const item of backupItems) {
        const s = String(item || "").trim();
        if (!s) continue;
        try {
          const bu = new URL(/^https?:\/\//i.test(s) ? s : `${isPrivateOrLoopbackHost(s.split(":")[0]) ? "http://" : "https://"}${s}`);
          if (bu.protocol !== "https:" && bu.protocol !== "http:") continue;
          if (bu.protocol === "http:" && !isPrivateOrLoopbackHost(bu.hostname)) continue;
          if (bu.username || bu.password) continue;
          if (bu.origin !== u.origin && !backupOrigins.includes(bu.origin)) backupOrigins.push(bu.origin);
        } catch {}
        if (backupOrigins.length >= 8) break;
      }
      const chatSegs = parseRemoteChatPathname(u.pathname, u.searchParams);
      return {
        origin: u.origin,
        publicUrl: u.protocol === "https:" ? u.origin : "",
        lanCandidates,
        backupOrigins,
        secretKey: keyOverride || String(payload.key || payload.secret || ""),
        token: String(payload.token || ""),
        inviteToken: String(payload.inviteToken || payload.code || ""),
        deviceId: String(payload.deviceId || payload.hubId || chatSegs.deviceId || ""),
        engine: normalizeDeepLinkEngine(payload.engine || chatSegs.engine || ""),
        sessionId: stripEnginePrefix(
          String(payload.engine || chatSegs.engine || ""),
          String(payload.sessionId || chatSegs.sessionId || "")
        ),
        alias: String(payload.name || payload.displayName || payload.serverName || u.host),
      };
    } catch {
      return { error: errInvalid };
    }
  }

  let normalized = raw;
  if (!/^https?:\/\//i.test(normalized)) {
    const hostOnly = normalized.split(/[/?#]/, 1)[0].split(":")[0];
    normalized = `${isPrivateOrLoopbackHost(hostOnly) ? "http://" : "https://"}${normalized}`;
  }
  try {
    const parsed = new URL(normalized);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return { error: errInvalid };
    if (parsed.protocol === "http:" && !isPrivateOrLoopbackHost(parsed.hostname)) return { error: errHttps };
    let extractedKey =
      keyOverride ||
      parsed.searchParams.get("secret-key") ||
      parsed.searchParams.get("secret_key") ||
      parsed.searchParams.get("key") ||
      "";
    if (!extractedKey && parsed.hash) {
      const hm = parsed.hash.match(/(?:^|[#&])k=([^&]+)/);
      if (hm) extractedKey = decodeURIComponent(hm[1]);
    }
    const extractedToken = String(parsed.searchParams.get("token") || "").trim();
    const pathSegs = parseRemoteChatPathname(parsed.pathname, parsed.searchParams);
    const backupRaw =
      parsed.searchParams.get("backup") ||
      parsed.searchParams.get("alt") ||
      parsed.searchParams.get("fallback") ||
      "";
    const backupOrigins = [];
    for (const item of String(backupRaw || "").split(/[\s,]+/)) {
      const s = item.trim();
      if (!s) continue;
      try {
        const bu = new URL(/^https?:\/\//i.test(s) ? s : `${isPrivateOrLoopbackHost(s.split(":")[0]) ? "http://" : "https://"}${s}`);
        if (bu.protocol !== "https:" && bu.protocol !== "http:") continue;
        if (bu.protocol === "http:" && !isPrivateOrLoopbackHost(bu.hostname)) continue;
        if (bu.username || bu.password) continue;
        if (bu.origin !== parsed.origin && !backupOrigins.includes(bu.origin)) backupOrigins.push(bu.origin);
      } catch {}
      if (backupOrigins.length >= 8) break;
    }
    return {
      origin: parsed.origin,
      publicUrl: parsed.protocol === "https:" ? parsed.origin : "",
      lanCandidates: parsed.protocol === "http:" ? [parsed.origin] : [],
      backupOrigins,
      secretKey: extractedKey,
      token: extractedToken,
      inviteToken: "",
      deviceId: pathSegs.deviceId || "",
      engine: pathSegs.engine || "",
      sessionId: pathSegs.sessionId || "",
      alias: parsed.host,
    };
  } catch {
    return { error: errInvalid };
  }
}

export async function probeBestMobileOrigin(candidates, fallbackOrigin = "", fetchImpl = globalThis.fetch) {
  const list = [];
  for (const item of Array.isArray(candidates) ? candidates : []) {
    const clean = String(item || "").trim().replace(/\/+$/, "");
    if (clean && /^https?:\/\//i.test(clean) && !list.includes(clean)) list.push(clean);
  }
  if (list.length === 0 || typeof fetchImpl !== "function") return String(fallbackOrigin || "").replace(/\/+$/, "");

  const controllers = [];
  const timers = [];
  const abortOthers = (keepIdx) => {
    for (let i = 0; i < controllers.length; i += 1) {
      if (i !== keepIdx) {
        try {
          controllers[i]?.abort();
        } catch {}
      }
    }
    for (const tm of timers) clearTimeout(tm);
  };

  return await new Promise((resolve) => {
    let settled = false;
    let remaining = list.length;
    list.forEach((origin, idx) => {
      const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
      controllers[idx] = ctrl;
      timers[idx] = setTimeout(() => {
        try {
          ctrl?.abort();
        } catch {}
      }, 1100);
      Promise.resolve(
        fetchImpl(`${origin}/health`, {
          method: "GET",
          credentials: "omit",
          ...(ctrl ? { signal: ctrl.signal } : {}),
        })
      )
        .then((res) => {
          clearTimeout(timers[idx]);
          if (!settled && res && res.ok) {
            settled = true;
            abortOthers(idx);
            resolve(origin);
            return;
          }
          remaining -= 1;
          if (!settled && remaining <= 0) {
            settled = true;
            resolve(String(fallbackOrigin || list[0] || "").replace(/\/+$/, ""));
          }
        })
        .catch(() => {
          clearTimeout(timers[idx]);
          remaining -= 1;
          if (!settled && remaining <= 0) {
            settled = true;
            resolve(String(fallbackOrigin || list[0] || "").replace(/\/+$/, ""));
          }
        });
    });
  });
}

export async function probeMatchingMobileOrigin(candidates, fallbackOrigin, expectedDeviceId, fetchImpl = globalThis.fetch) {
  const expected = String(expectedDeviceId || "").trim();
  if (!expected || typeof fetchImpl !== "function") return "";
  const origins = [];
  for (const value of [...(Array.isArray(candidates) ? candidates : []), fallbackOrigin]) {
    try {
      const url = new URL(String(value || "").trim());
      if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) continue;
      if (!origins.includes(url.origin)) origins.push(url.origin);
    } catch {}
  }
  const controllers = origins.map(() => new AbortController());
  try {
    return await Promise.any(origins.map(async (origin, index) => {
      const timer = setTimeout(() => controllers[index].abort(), 1500);
      try {
        const response = await fetchImpl(`${origin}/health`, {
          method: "GET", credentials: "omit", cache: "no-store", redirect: "error", signal: controllers[index].signal,
        });
        if (!response.ok) throw new Error("health unavailable");
        const body = await response.json();
        if (String(body?.deviceId || "").trim() !== expected) throw new Error("device mismatch");
        return origin;
      } finally {
        clearTimeout(timer);
      }
    }));
  } catch {
    return "";
  } finally {
    controllers.forEach((controller) => controller.abort());
  }
}

export function collectEndpointOriginCandidates({
  primaryOrigin = "",
  publicUrl = "",
  lanCandidates = [],
  backupOrigins = [],
} = {}) {
  const out = [];
  const push = (raw) => {
    const clean = String(raw || "").trim();
    if (!clean) return;
    try {
      const u = new URL(clean);
      if ((u.protocol !== "http:" && u.protocol !== "https:") || u.username || u.password) return;
      const origin = u.origin.replace(/\/+$/, "");
      if (origin && !out.includes(origin)) out.push(origin);
    } catch {}
  };
  for (const lan of Array.isArray(lanCandidates) ? lanCandidates : []) push(lan);
  push(primaryOrigin);
  push(publicUrl);
  for (const backup of Array.isArray(backupOrigins) ? backupOrigins : []) push(backup);
  return out;
}

const FAILOVER_HTTP_STATUSES = new Set([502, 503, 504]);

export async function fetchWithOriginFallback(
  originCandidates,
  requestPath = "/",
  fetchInit = {},
  {
    fetchImpl = globalThis.fetch,
    perOriginTimeoutMs = 8000,
    shouldFailover = (res) => Boolean(res && FAILOVER_HTTP_STATUSES.has(Number(res.status))),
  } = {}
) {
  const candidates = [];
  for (const raw of Array.isArray(originCandidates) ? originCandidates : []) {
    const clean = String(raw || "").trim().replace(/\/+$/, "");
    if (!clean || !/^https?:\/\//i.test(clean) || candidates.includes(clean)) continue;
    candidates.push(clean);
  }
  if (candidates.length === 0) {
    throw new Error("No valid endpoint origins available");
  }
  if (typeof fetchImpl !== "function") {
    throw new Error("Fetch API unavailable");
  }
  const suffix = String(requestPath || "/").startsWith("/") ? String(requestPath || "/") : `/${requestPath}`;
  const timeoutMs = Math.max(200, Number(perOriginTimeoutMs) || 8000);
  const attempts = [];
  let lastError = null;
  let lastResponse = null;
  let lastOrigin = candidates[0];

  for (let i = 0; i < candidates.length; i += 1) {
    const origin = candidates[i];
    const hasMore = i < candidates.length - 1;
    const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = ctrl
      ? setTimeout(() => {
          try {
            ctrl.abort(new Error(`Origin timeout after ${timeoutMs}ms`));
          } catch {}
        }, timeoutMs)
      : null;
    try {
      const res = await fetchImpl(`${origin}${suffix}`, {
        ...fetchInit,
        ...(ctrl && !fetchInit?.signal ? { signal: ctrl.signal } : {}),
      });
      if (timer) clearTimeout(timer);
      const failover = hasMore && typeof shouldFailover === "function" && shouldFailover(res);
      attempts.push({ origin, ok: Boolean(res?.ok), status: Number(res?.status || 0), failover });
      if (!failover) {
        return { response: res, origin, attempts };
      }
      lastResponse = res;
      lastOrigin = origin;
      try {
        await res?.body?.cancel?.();
      } catch {}
    } catch (err) {
      if (timer) clearTimeout(timer);
      lastError = err;
      lastOrigin = origin;
      attempts.push({
        origin,
        ok: false,
        status: 0,
        failover: hasMore,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (lastResponse) {
    return { response: lastResponse, origin: lastOrigin, attempts };
  }
  throw lastError || new Error("All endpoint origins failed");
}
