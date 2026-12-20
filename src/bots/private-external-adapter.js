import { createHash } from "node:crypto";
import { postExternalWebhook, validateWebhookUrl } from "./external-transport.js";

// Isolated adapter draft. It must not be wired to production before private
// group routing, trusted OAuth, recovery and interoperability are complete.
export function createPrivateExternalBotAdapter({ authority, config, getOwnerId, getDeviceId, projectMessage, post = postExternalWebhook }) {
  if (!authority || typeof projectMessage !== "function") throw new Error("Private bot authority and projection are required");
  const inFlight = new Map();
  const challenges = new Map();
  let closed = false;
  function origin() {
    let value;
    try { value = new URL(String(config?.state?.publicMcpUrl || "")); validateWebhookUrl(value.origin); }
    catch { const error = new Error("A public HTTPS LocalMCP address is required"); error.code = "EXTERNAL_BOT_HTTPS_REQUIRED"; throw error; }
    if (value.protocol !== "https:" || value.username || value.password) throw new Error("A public HTTPS LocalMCP address is required");
    return value.origin;
  }
  function identityContext() {
    const ownerId = String(getOwnerId?.() || "").trim();
    const homeDeviceId = String(getDeviceId?.() || "").trim();
    if (!ownerId || !homeDeviceId) throw new Error("Owner identity is unavailable");
    return { ownerId, homeDeviceId };
  }
  function enrollmentResult(bot, enrollment) {
    const registrationUrl = `${origin()}/api/external-bots/enroll`;
    const guide = [
      "Register this external bot over HTTPS. This token is private, expires in 15 minutes, and can be used once.",
      `POST ${registrationUrl}`,
      `botId: ${bot.botId}`,
      `enrollToken: ${enrollment.token}`,
      "Send JSON fields botId, enrollToken, agentId (permanent UUID), webhookUrl (public HTTPS), signatureHeader, and signingSecret (at least 32 characters).",
      "Keep signingSecret in your own secure file. The response contains a one-time callback credential; do not post it to a room.",
      "Respond to a signed ping with JSON {type: 'pong', deliveryId, challenge}, preserving both received values.",
      "Use the returned callbackUrl and callbackToken in Authorization: Bearer for room events. Signature and challenge interoperability require receiver verification.",
    ].join("\n");
    return { ok: true, bot, enrollToken: enrollment.token, expiresAt: enrollment.expiresAt, registrationUrl, guide };
  }
  function cancel(botId) {
    for (const controller of inFlight.get(botId) || []) controller.abort();
  }
  async function send(botId, payload, sourceBotId = "") {
    if (closed) throw new Error("Private bot adapter is closed");
    const binding = authority.privateBinding(botId);
    const controller = new AbortController();
    const keys = [...new Set([botId, sourceBotId].filter(Boolean))];
    for (const key of keys) { const active = inFlight.get(key) || new Set(); active.add(controller); inFlight.set(key, active); }
    try {
      if (sourceBotId && authority.routeAuthorityState(payload.deliveryId) !== true) throw new Error("External route authorization changed");
      return await post({ url: binding.webhookUrl, signatureHeader: binding.signatureHeader, secret: binding.signingSecret, payload, signal: controller.signal });
    } finally {
      for (const key of keys) { const active = inFlight.get(key); active?.delete(controller); if (active && !active.size) inFlight.delete(key); }
    }
  }
  async function createEnrollment(name, requestId) {
    origin();
    const context = identityContext();
    const reservation = authority.reserveRequest({ actor: "owner", requestId, name });
    if (!reservation.inserted) return { ok: true, recovered: true, bot: authority.publicStatus(reservation.botId) || { botId: reservation.botId, name, type: "external_webhook", status: "pending_enroll" } };
    authority.createIdentity({ botId: reservation.botId, name, ...context });
    return enrollmentResult(authority.publicStatus(reservation.botId), authority.issueEnrollment(reservation.botId, { actor: "owner" }));
  }
  async function reset(botId) {
    origin();
    if (!authority.publicStatus(botId)) {
      const request = authority.findOwnerRequestByBot(botId);
      if (!request) throw new Error("External bot not found");
      authority.createIdentity({ botId, name: request.name, ...identityContext() });
    }
    let enrollment;
    try { enrollment = authority.issueEnrollment(botId, { actor: "owner" }); }
    finally { cancel(botId); }
    return enrollmentResult(authority.publicStatus(botId), enrollment);
  }
  async function challenge(botId) {
    if (challenges.has(botId)) return challenges.get(botId);
    const task = (async () => {
      const nonce = authority.startChallenge(botId);
      if (!nonce) return authority.publicStatus(botId);
      try {
        const response = await send(botId, { type: "ping", botId, deliveryId: nonce.deliveryId, challenge: nonce.challenge });
        if (response.ok && response.json?.type === "pong" && response.json?.deliveryId === nonce.deliveryId && response.json?.challenge === nonce.challenge) authority.completeChallenge(botId, nonce.challenge, nonce.deliveryId);
      } catch { /* A failed challenge remains pending for a later retry. */ }
      return authority.publicStatus(botId);
    })().finally(() => challenges.delete(botId));
    challenges.set(botId, task);
    return task;
  }
  async function enroll(body) {
    const callbackOrigin = origin();
    const botId = String(body?.botId || "");
    const bound = authority.bindEnrollment({ botId, token: body?.enrollToken, agentId: body?.agentId, webhookUrl: body?.webhookUrl, signatureHeader: body?.signatureHeader, signingSecret: body?.signingSecret });
    const bot = await challenge(botId);
    if (!bot || !["pending_challenge", "active"].includes(bot.status)) throw new Error("Enrollment is no longer active");
    return { ok: true, bot, callbackToken: bound.callbackToken, callbackUrl: `${callbackOrigin}/api/external-bots/${encodeURIComponent(botId)}/events` };
  }
  async function revoke(botId) {
    let revoked = false;
    try { revoked = authority.revoke(botId); }
    finally { cancel(botId); }
    if (!revoked) throw new Error("External bot not found");
    return { ok: true, bot: authority.publicStatus(botId) };
  }
  async function getBot(botId) { return authority.publicStatus(botId); }
  async function status(botId) {
    const bot = authority.publicStatus(botId);
    if (!bot) throw new Error("External bot not found");
    return { ok: true, bot, external: { status: bot.status } };
  }
  async function listBots() { return authority.listIdentities(); }
  async function authenticatesEnrollment(body) { return authority.canEnroll(body?.botId, body?.enrollToken); }
  async function authenticatesEvent(botId, credential) { return authority.authenticate(botId, credential); }
  function getRatePolicy() { return { ok: true, policy: authority.getRatePolicy() }; }
  function setRatePolicy(policy) { return { ok: true, policy: authority.setRatePolicy(policy) }; }
  async function deliver({ botId, roomId, memberId, deliveryId, originBotId = "", chainId = "", chainStep = 0, content }) {
    if (typeof content !== "string" || !content.trim() || content.length > 64000 || originBotId === botId) throw new Error("Invalid external delivery");
    const payload = { type: "message", botId, roomId, memberId, deliveryId, chainId, chainStep, origin: "localmcp", originBotId, content };
    const contentHash = createHash("sha256").update(JSON.stringify(payload)).digest("hex");
    const reserved = authority.reserveDelivery({ botId, roomId, memberId, deliveryId, contentHash, chainId, chainStep });
    if (!reserved.inserted && reserved.state !== "queued") return { ok: reserved.state === "accepted" || reserved.state === "completed", status: reserved.state, deliveryId };
    if (!authority.transitionDelivery(botId, deliveryId, "queued", "sending")) return { ok: false, status: "uncertain", deliveryId };
    let status = "uncertain";
    try {
      const response = await send(botId, payload, originBotId);
      status = response.ok ? "accepted" : response.status >= 400 && response.status < 500 ? "failed" : "uncertain";
    } catch { /* The receiver may have received the request. */ }
    if (!authority.transitionDelivery(botId, deliveryId, "sending", status) && authority.getDelivery(botId, deliveryId)?.state === "completed") status = "completed";
    return { ok: status === "accepted" || status === "completed", status, deliveryId };
  }
  async function acceptEvent(botId, credential, body) {
    const { eventId, roomId, deliveryId = "", eventType, content } = body || {};
    if (!authority.authenticate(botId, credential)) throw new Error("Invalid bot credential");
    const saved = authority.recordEvent({ botId, credential, eventId, roomId, deliveryId, kind: eventType, content });
    try { await authority.projectEvent(botId, eventId, projectMessage); }
    catch { return { ok: false, status: "pending_projection", deduplicated: saved.deduplicated }; }
    try {
      await processRoutes();
      const status = authority.eventStatus(botId, eventId);
      const failedRoute = (status?.routes || []).some((route) => ["failed", "uncertain"].includes(route.state));
      const pendingRoute = (status?.routes || []).some((route) => ["waiting_projection", "ready"].includes(route.state));
      const code = status?.routingRateLimitedUntil ? "EXTERNAL_BOT_ROUTE_RATE_LIMITED" : status?.routingChainStopped ? "EXTERNAL_BOT_CHAIN_STOPPED" : status?.routingBroadcastUnavailable ? "EXTERNAL_BOT_BROADCAST_UNAVAILABLE" : failedRoute ? "EXTERNAL_BOT_DELIVERY_UNCONFIRMED" : pendingRoute ? "EXTERNAL_BOT_DELIVERY_PENDING" : "";
      return { ok: true, deduplicated: saved.deduplicated, routes: status?.routes || [],
        ...(code ? { code } : {}), ...(status?.routingRateLimitedUntil ? { retryAt: status.routingRateLimitedUntil } : {}),
        routingChainStopped: Boolean(status?.routingChainStopped), routingBroadcastUnavailable: Boolean(status?.routingBroadcastUnavailable) };
    } catch { return { ok: false, status: "routing_unconfirmed", deduplicated: saved.deduplicated }; }
  }
  let processingRoutes = false;
  async function processRoutes() {
    if (closed || processingRoutes) return;
    processingRoutes = true;
    try {
      for (const route of authority.pendingRoutes()) {
        if (closed) break;
        try { await authority.projectEvent(route.bot_id, route.event_id, projectMessage); }
        catch { continue; }
        if (!authority.claimRoute(route.delivery_id)) continue;
        let status = "uncertain";
        try {
          const payload = JSON.parse(route.payload_json);
          const result = await deliver({ botId: route.target_bot_id, roomId: route.room_id, memberId: route.member_id, deliveryId: route.delivery_id,
            originBotId: route.bot_id, chainId: route.chain_id, chainStep: route.chain_step, content: payload.content });
          status = ["accepted", "completed", "failed", "uncertain"].includes(result.status) ? result.status : "uncertain";
        } catch { /* The receiver may have received the request. */ }
        authority.finishRoute(route.delivery_id, status);
      }
    } finally { processingRoutes = false; }
  }
  async function reconcileEvents({ afterRowId = 0, limit = 20 } = {}) {
    const rows = authority.eventsForReconcile({ afterRowId, limit });
    let cursor = afterRowId;
    for (const row of rows) {
      try { await authority.projectEvent(row.bot_id, row.event_id, projectMessage); }
      catch { return { ok: false, status: "projection_conflict", cursor, botId: row.bot_id, eventId: row.event_id }; }
      cursor = row.cursor;
    }
    return { ok: true, cursor, done: rows.length < Math.max(1, Math.min(100, Number(limit) || 20)) };
  }
  let retrying = false;
  const retryTimer = setInterval(() => {
    if (closed || retrying) return;
    retrying = true;
    void (async () => {
      for (const id of authority.dueChallenges()) {
        if (closed) break;
        try { await challenge(id); } catch {}
      }
      for (const item of authority.pendingEvents()) {
        if (closed) break;
        try { await authority.projectEvent(item.bot_id, item.event_id, projectMessage); } catch {}
      }
      await processRoutes();
    })().catch(() => {}).finally(() => { retrying = false; });
  }, 15000);
  retryTimer.unref?.();
  function close() { closed = true; clearInterval(retryTimer); for (const id of inFlight.keys()) cancel(id); }
  const guard = (fn) => (...args) => { if (closed) throw new Error("Private bot adapter is closed"); return fn(...args); };
  return { createEnrollment: guard(createEnrollment), reset: guard(reset), challenge: guard(challenge), enroll: guard(enroll), revoke: guard(revoke), getBot: guard(getBot), status: guard(status), listBots: guard(listBots), authenticatesEnrollment: guard(authenticatesEnrollment), authenticatesEvent: guard(authenticatesEvent), getRatePolicy: guard(getRatePolicy), setRatePolicy: guard(setRatePolicy), deliver: guard(deliver), acceptEvent: guard(acceptEvent), reconcileEvents: guard(reconcileEvents), close };
}
