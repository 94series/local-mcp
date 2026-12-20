import { isSecureBotTransport } from "./auth.js";

export function createExternalBotHttpHandler({ adapter, readJsonBody, sendJson, allowLegacyEvents = true }) {
  const buckets = new Map();
  function rateAllowed(req, bucket, byIdentity = false) {
    const now = Date.now();
    const address = String(req.socket?.remoteAddress || "unknown");
    const key = byIdentity ? `identity:${bucket}` : `${address}:${bucket}`;
    const item = buckets.get(key);
    if (!item || now - item.start >= 60_000) {
      if (buckets.size >= 4096) buckets.delete(buckets.keys().next().value);
      buckets.set(key, { start: now, count: 1 });
      return true;
    }
    item.count += 1;
    return item.count <= (bucket === "invalid-enroll" ? 20 : 120);
  }
  async function handleExternal(req, res, url) {
    const pathname = url.pathname;
    if (!pathname.startsWith("/api/external-bots/")) return false;
    res.setHeader("cache-control", "no-store");
    if (!adapter.isAuthorityReady()) { sendJson(res, 503, { ok: false, code: "EXTERNAL_BOT_AUTHORITY_UNAVAILABLE", error: "External bot private authority is unavailable" }); return true; }
    const signal = pathname.match(/^\/api\/external-bots\/signal\/([A-Za-z0-9_-]{43})$/);
    if (signal && req.method === "GET" && !req.headers.origin && isSecureBotTransport(req)) {
      if (!rateAllowed(req, "signal")) { sendJson(res, 429, { ok: false, error: "Rate limit exceeded" }); return true; }
      const count = adapter.signalCount(signal[1]);
      if (count === null) sendJson(res, 404, { ok: false, error: "Not found" });
      else sendJson(res, 200, { count });
      return true;
    }
    if (req.method !== "POST" || req.headers.origin || !isSecureBotTransport(req)) {
      sendJson(res, 403, { ok: false, error: "External bot request rejected" });
      return true;
    }
    const isEnroll = pathname === "/api/external-bots/enroll";
    const match = pathname.match(/^\/api\/external-bots\/([a-zA-Z0-9_-]{1,100})\/events$/);
    if (match && !allowLegacyEvents) { sendJson(res, 404, { ok: false, error: "Not found" }); return true; }
    if (!isEnroll && !match) { sendJson(res, 404, { ok: false, error: "Not found" }); return true; }
    try {
      const body = await readJsonBody(req, 128 * 1024);
      if (isEnroll) {
        if (!allowLegacyEvents && (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some((key) => !["botId", "enrollToken"].includes(key)))) throw new Error("Invalid enrollment");
        if (!(await adapter.authenticatesEnrollment(body))) {
          if (!rateAllowed(req, "invalid-enroll")) { sendJson(res, 429, { ok: false, error: "Rate limit exceeded" }); return true; }
          throw new Error("Invalid credentials");
        }
        sendJson(res, 200, await adapter.enroll(body));
      } else {
        const header = String(req.headers.authorization || "");
        const matchToken = header.match(/^Bearer ([A-Za-z0-9_-]{40,100})$/);
        if (!matchToken || !(await adapter.authenticatesEvent(match[1], matchToken[1]))) {
          if (!rateAllowed(req, "invalid-events")) { sendJson(res, 429, { ok: false, error: "Rate limit exceeded" }); return true; }
          throw new Error("Invalid credentials");
        }
        if (!rateAllowed(req, `events:${match[1]}`, true)) {
          sendJson(res, 429, { ok: false, error: "Rate limit exceeded" }); return true;
        }
        sendJson(res, 200, await adapter.acceptEvent(match[1], matchToken[1], body));
      }
    } catch (error) {
      if (error?.code === "EXTERNAL_BOT_RATE_LIMITED" && Number.isFinite(error.retryAt)) {
        sendJson(res, 429, { ok: false, code: error.code, retryAt: error.retryAt, error: "External bot message rate limit reached" });
      } else {
        sendJson(res, isEnroll ? 400 : 403, { ok: false, error: "External bot request rejected" });
      }
    }
    return true;
  }
  async function handleOwner(req, res, url, isOwner) {
    const pathname = url.pathname;
    const enrollment = pathname === "/api/ui/bots/external/enrollments";
    const capabilities = pathname === "/api/ui/bots/external/capabilities";
    const grants = pathname === "/api/ui/bots/external/agent-grants";
    const policy = pathname === "/api/ui/bots/external/rate-policy";
    const match = pathname.match(/^\/api\/ui\/bots\/([a-zA-Z0-9_-]{1,100})\/external(?:\/(revoke|reset|challenge))?$/);
    if (!enrollment && !capabilities && !grants && !policy && !match) return false;
    res.setHeader("cache-control", "no-store");
    if (!isOwner) { sendJson(res, 403, { ok: false, error: "Owner authorization required" }); return true; }
    if (!adapter.isAuthorityReady()) { sendJson(res, 503, { ok: false, code: "EXTERNAL_BOT_AUTHORITY_UNAVAILABLE", error: "External bot private authority is unavailable" }); return true; }
    if (!allowLegacyEvents && (grants || policy || match?.[2] === "challenge")) { sendJson(res, 404, { ok: false, error: "Not found" }); return true; }
    try {
      if (capabilities && req.method === "GET") {
        sendJson(res, 200, adapter.capabilities());
      } else if (enrollment && req.method === "POST") {
        const body = await readJsonBody(req, 32768);
        if (typeof body?.requestId !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(body.requestId)) throw new Error("A valid request id is required");
        sendJson(res, 201, await (allowLegacyEvents && !body?.transports ? adapter.createEnrollment(body?.name, body.requestId) : adapter.createReferenceEnrollment(body)));
      } else if (grants && req.method === "GET") {
        sendJson(res, 200, await adapter.listGrants());
      } else if (grants && req.method === "POST") {
        const body = await readJsonBody(req, 8192);
        sendJson(res, 200, await adapter.setGrant(body?.clientId, body?.enabled));
      } else if (policy && req.method === "GET") {
        sendJson(res, 200, adapter.getRatePolicy());
      } else if (policy && req.method === "PUT") {
        sendJson(res, 200, adapter.setRatePolicy(await readJsonBody(req, 8192)));
      } else if (match && !match[2] && req.method === "GET") {
        sendJson(res, 200, await adapter.status(match[1]));
      } else if (match && match[2] === "revoke" && req.method === "POST") {
        sendJson(res, 200, await adapter.revoke(match[1]));
      } else if (match && match[2] === "reset" && req.method === "POST") {
        sendJson(res, 200, await (allowLegacyEvents ? adapter.reset(match[1]) : adapter.resetReference(match[1])));
      } else if (match && match[2] === "challenge" && req.method === "POST") {
        sendJson(res, 200, { ok: true, bot: await adapter.challenge(match[1]) });
      } else {
        sendJson(res, 405, { ok: false, error: "Method not allowed" });
      }
    } catch (error) {
      sendJson(res, 400, { ok: false, ...(error?.code === "EXTERNAL_BOT_HTTPS_REQUIRED" ? { code: error.code } : {}), error: String(error?.message || "External bot operation failed") });
    }
    return true;
  }
  return { handleExternal, handleOwner };
}
