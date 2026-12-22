import { createHash } from "node:crypto";
import { postExternalWebhook, validateWebhookUrl } from "./external-transport.js";
import { DIRECT_MEMBER_ID, isDirectRoomId } from "./direct-inbox.js";
import { deliverOutboundWebhook } from "../rooms/triggers.js";
import { BOT_ALLOWED_SCOPES, BOT_LIFECYCLE_TOOLS } from "./scopes.js";
import { normalizeBotAvatar } from "./avatar.js";
import { normalizeContactSource, publicWakeTransports } from "./contact-profile.js";

// Reference-only inbox wake is used by production. Legacy message callbacks
// remain isolated and are not exposed by the production HTTP router.
export function createPrivateExternalBotAdapter({ authority, config, getOwnerId, getDeviceId, getBotStore = null, isCurrentMember = null, projectMessage, post = postExternalWebhook, sendMail = null, enableLegacy = false }) {
  if (!authority || typeof projectMessage !== "function") throw new Error("Private bot authority and projection are required");
  const inFlight = new Map();
  const challenges = new Map();
  const waking = new Map();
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
  function mcpUrl() {
    const pathname = String(config?.state?.mcpPath || "/mcp");
    if (!/^\/(?!\/)[^?#\s\\]*$/.test(pathname)) throw new Error("Invalid MCP path");
    return `${origin()}${pathname}`;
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
  function referenceEnrollmentResult(bot, enrollment, signal) {
    const base = origin();
    const registrationUrl = `${base}/api/external-bots/enroll`;
    const guide = [
      "This one-time enrollment token expires in 15 minutes and can be used once. Keep it private.",
      "No host master secret-key is included. Complete these steps to register as this external bot:",
      `1. POST ${registrationUrl} with Content-Type: application/json and body:`,
      JSON.stringify({ botId: bot.botId, enrollToken: enrollment.token }),
      `2. Read callbackToken (your exclusive bot Bearer token) and mcpUrl (${mcpUrl()}) from the response. Do not auto-recreate this bot if the response is lost; ask the owner to reset pairing.`,
      "3. Connect to mcpUrl with Authorization: Bearer <callbackToken>. On a wake, call bot_inbox_claim with deliveryId or without it for the next task; use a unique claimId and reuse it to retry. Call bot_heartbeat with deliveryId when starting, then call bot_reply. Send periodic heartbeats while online.",
      "Webhook wakes keep Authorization: Bearer <bearer>. When the enrollment response includes signingSecret, also verify X-LocalMCP-Signature-256 as t=<unix>,v1=<hex HMAC-SHA256 of `${t}.${rawBody}`>.",
      ...(signal ? [`4. Poll ${base}/api/external-bots/signal/${signal} for the pending count.`] : []),
    ].join("\n");
    return { ok: true, bot, guide, expiresAt: enrollment.expiresAt };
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
  async function createReferenceEnrollment(input = {}) {
    if (config?.state?.allowAgents === false) throw new Error("Agent capability is disabled");
    mcpUrl();
    if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).some((key) => !["requestId", "name", "avatar", "description", "permissions", "transports", "defaultCwd", "soul", "memory", "source"].includes(key)) ||
        ["name", "description", "defaultCwd", "soul", "memory", "source"].some((key) => input[key] !== undefined && typeof input[key] !== "string") ||
        (input.avatar !== undefined && typeof input.avatar !== "string" && (typeof input.avatar !== "object" || input.avatar === null || Array.isArray(input.avatar))) ||
        (input.permissions !== undefined && (!input.permissions || typeof input.permissions !== "object" || Array.isArray(input.permissions) || Object.keys(input.permissions).some((key) => key !== "tools")))) throw new Error("Invalid bot configuration");
    const name = String(input.name || "External Bot").trim();
    const description = String(input.description || "");
    const defaultCwd = String(input.defaultCwd || "").trim();
    const soul = String(input.soul || "");
    const memory = String(input.memory || "");
    const source = normalizeContactSource(input.source);
    if (!name || name.length > 100 || description.length > 1000 || defaultCwd.length > 1024 || soul.length > 64000 || memory.length > 8000) throw new Error("Invalid bot profile");
    let avatar = "";
    try { avatar = normalizeBotAvatar(input.avatar); } catch { throw new Error("Invalid bot avatar"); }
    const tools = input.permissions && Object.hasOwn(input.permissions, "tools") ? input.permissions.tools : [...BOT_LIFECYCLE_TOOLS];
    if (!Array.isArray(tools) || new Set(tools).size !== tools.length || tools.some((tool) => !BOT_ALLOWED_SCOPES.includes(tool))) throw new Error("Invalid bot permissions");
    const transports = authority.validateWakeSettings(input.transports);
    if (transports.some((item) => item.type === "email") && typeof sendMail !== "function") throw new Error("Email wake is unavailable");
    if (typeof getBotStore !== "function") throw new Error("Bot store is unavailable");
    const context = identityContext();
    const reservation = authority.reserveRequest({ actor: "owner", requestId: input.requestId, name });
    const configHash = createHash("sha256").update(JSON.stringify({ name, avatar, description, ...(defaultCwd ? { defaultCwd } : {}), ...(soul ? { soul } : {}), ...(memory ? { memory } : {}), ...(source ? { source } : {}), tools: [...tools].sort(), transports })).digest("hex");
    authority.reserveCreationFingerprint(reservation.botId, configHash);
    const store = await getBotStore();
    const identity = authority.publicStatus(reservation.botId);
    if (!identity) authority.createIdentity({ botId: reservation.botId, name, type: "external_bot", ...context });
    else if (identity.ownerId !== context.ownerId || identity.homeDeviceId !== context.homeDeviceId || identity.name !== name) throw new Error("External bot request conflict");
    let bot = store.get(reservation.botId);
    if (!bot) {
      bot = store.create({ botId: reservation.botId, ownerId: context.ownerId, homeDeviceId: context.homeDeviceId, name, avatar, description, defaultCwd, runtimeKind: "external", source });
      if (soul) store.writeDocument(bot.botId, "SOUL.md", soul);
      if (memory) store.writeDocument(bot.botId, "MEMORY.md", memory);
    } else if (bot.runtimeKind !== "external" || bot.ownerId !== context.ownerId || bot.homeDeviceId !== context.homeDeviceId || bot.name !== name) {
      throw new Error("External bot profile conflict");
    }
    if (!reservation.inserted && authority.enrollmentPhase(bot.botId)) return { ok: true, recovered: true, bot };
    authority.setBotScopes(bot.botId, tools);
    const { signal } = authority.setWakeSettings(bot.botId, transports);
    const enrollment = authority.issueEnrollment(bot.botId, { actor: "owner" });
    return referenceEnrollmentResult(bot, enrollment, signal);
  }
  async function resetReference(botId) {
    mcpUrl();
    const store = await getBotStore?.();
    const bot = store?.get(botId);
    if (!bot || bot.runtimeKind !== "external") throw new Error("External bot not found");
    const settings = authority.wakeSettings(botId);
    const { signal } = authority.setWakeSettings(botId, settings);
    let enrollment;
    try { enrollment = authority.issueEnrollment(botId, { actor: "owner" }); }
    finally { cancel(botId); }
    return referenceEnrollmentResult(bot, enrollment, signal);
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
    if (config?.state?.allowAgents === false) throw new Error("Agent capability is disabled");
    const callbackOrigin = origin();
    const botId = String(body?.botId || "");
    if (!body?.webhookUrl && !body?.signingSecret) {
      const address = mcpUrl();
      const bound = authority.bindSimpleEnrollment(botId, body?.enrollToken);
      const signingSecret = authority.ensureSigningSecret(botId);
      return { ok: true, bot: authority.publicStatus(botId), callbackToken: bound.callbackToken, mcpUrl: address, signingSecret, signatureHeader: "X-LocalMCP-Signature-256" };
    }
    if (!enableLegacy) throw new Error("Legacy external enrollment is disabled");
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
    const online = config?.state?.allowAgents !== false && bot.online;
    return { ok: true, bot: { ...bot, online }, external: { status: bot.status, online, tools: authority.getBotScopes(botId), transports: authority.wakeSettings(botId).map(({ type }) => type) } };
  }
  async function listBots() { return authority.listIdentities(); }
  function contactTransports(botId) {
    try { return publicWakeTransports(authority.wakeSettings(botId)); }
    catch { return []; }
  }
  function latestInboxStates() { return typeof authority.latestInboxStates === "function" ? authority.latestInboxStates() : new Map(); }
  function setMember(input) { return authority.setMember(input); }
  function capabilities() {
    let enabled = config?.state?.allowAgents !== false && typeof getBotStore === "function";
    try { mcpUrl(); identityContext(); } catch { enabled = false; }
    return { ok: true, enabled, transports: [{ type: "webhook", available: true }, { type: "email", available: typeof sendMail === "function" }, { type: "signal_poll", available: true }],
      tools: BOT_ALLOWED_SCOPES.map((name) => ({ name, defaultEnabled: BOT_LIFECYCLE_TOOLS.includes(name) })), avatar: { maxLength: 2048, schemes: ["https"] }, descriptionMaxLength: 1000 };
  }
  function signalCount(token) {
    if (config?.state?.allowAgents === false) throw new Error("Agent capability is disabled");
    return authority.countSignal(token, currentMember);
  }
  async function performInboxWake({ botId, roomId, memberId, deliveryId, content }) {
    const reservation = authority.queueInbox({ botId, roomId, memberId, deliveryId, content });
    if (!reservation.inserted && !["queued", "waking"].includes(reservation.state)) return { ok: true, deliveryId, status: reservation.state };
    const controller = new AbortController();
    const active = inFlight.get(botId) || new Set();
    active.add(controller);
    inFlight.set(botId, active);
    try {
      for (const transport of authority.wakeSettings(botId)) {
        if (controller.signal.aborted || closed || config?.state?.allowAgents === false) throw new Error("External wake cancelled");
        if (!currentMember({ botId, roomId, memberId })) throw new Error("External wake membership is unavailable");
        const attempt = authority.beginInboxWake(botId, deliveryId, transport.type);
        if (!attempt) return { ok: true, deliveryId, status: authority.inboxStatus(botId, deliveryId)?.status || "unknown" };
        let ok = false;
        let errorDetail = "";
        let wakeSecret = null;
        try {
          if (transport.type === "webhook") {
            const trigger = { enabled: true, triggerType: "webhook", config: { direction: "outbound", url: transport.url } };
            const signing = typeof authority.wakeSigningSecret === "function" ? authority.wakeSigningSecret(botId) : null;
            if (!signing && typeof authority.ensureSigningSecret === "function") authority.ensureSigningSecret(botId);
            wakeSecret = signing || (typeof authority.wakeSigningSecret === "function" ? authority.wakeSigningSecret(botId) : null);
            const result = await deliverOutboundWebhook(trigger, { deliveryId }, { fetchFn: async (url, request) => post({ url, bearer: transport.bearer || "", secret: wakeSecret?.secret || "", signatureHeader: wakeSecret?.signatureHeader || "x-localmcp-signature-256", payload: JSON.parse(request.body), signal: AbortSignal.any([request.signal, controller.signal]) }) });
            ok = result.ok;
            if (!ok) errorDetail = result.error || (result.status ? `HTTP ${result.status}` : "Webhook wake failed");
          } else if (transport.type === "email" && typeof sendMail === "function") {
            const isJson = transport.format === "json";
            const subject = isJson ? `[LocalMCP:wake] ${botId} ${deliveryId}` : "LocalMCP delivery";
            const text = isJson ? JSON.stringify({ botId, deliveryId, mcpUrl: mcpUrl() }) : deliveryId;
            ok = Boolean((await sendMail({ to: transport.address, subject, text, signal: controller.signal }))?.ok);
            if (!ok) errorDetail = "Email wake failed";
          } else if (transport.type === "signal_poll") {
            ok = true;
          } else {
            errorDetail = `Transport ${transport.type} is unavailable`;
          }
        } catch (error) {
          errorDetail = error instanceof Error ? error.message : String(error);
        }
        if (!ok) {
          for (const secretValue of [transport.bearer, wakeSecret?.secret]) {
            if (typeof secretValue === "string" && secretValue) {
              errorDetail = errorDetail.split(secretValue).join("[redacted]");
            }
          }
          errorDetail = String(errorDetail || "Wake failed")
            .replace(/authorization\s*:\s*[^\r\n]+/gi, "authorization: [redacted]")
            .replace(/\bbearer\s+[^\s,;]+/gi, "bearer [redacted]")
            .replace(/\bt=\d+,v1=[a-f0-9]+/gi, "t=[redacted],v1=[redacted]")
            .replace(/[\x00-\x1f\x7f]+/g, " ")
            .trim()
            .slice(0, 300);
          console.warn(`[external-bot] wake failed bot=${botId} delivery=${deliveryId} transport=${transport.type} reason=${errorDetail}`);
        }
        authority.finishInboxWake(botId, deliveryId, attempt, ok, errorDetail);
        if (controller.signal.aborted || closed) throw new Error("External wake cancelled");
        if (ok) return { ok: true, deliveryId, status: authority.inboxStatus(botId, deliveryId)?.status || "waking", transport: transport.type };
      }
      const status = authority.requeueInboxWake(botId, deliveryId);
      return { ok: ["claimed", "running", "done"].includes(status), deliveryId, status };
    } finally {
      active.delete(controller);
      if (!active.size) inFlight.delete(botId);
    }
  }
  function ensureDirectMember(botId) {
    return authority.ensureDirectMember(botId);
  }
  function findInboxDelivery(deliveryId) {
    return typeof authority.findInboxDelivery === "function" ? authority.findInboxDelivery(deliveryId) : null;
  }
  function listDirectInbox(botId, options) {
    return typeof authority.listDirectInbox === "function" ? authority.listDirectInbox(botId, options) : [];
  }
  function currentMember(input) {
    if (input && isDirectRoomId(input.roomId, input.botId)) {
      return Boolean(authority.member(input.roomId, input.botId)?.member_id === (input.memberId || DIRECT_MEMBER_ID));
    }
    if (typeof isCurrentMember === "function") return Boolean(isCurrentMember(input));
    return true;
  }
  function wakeInbox(input) {
    const key = JSON.stringify([input?.botId, input?.deliveryId]);
    const active = waking.get(key);
    if (active) {
      authority.queueInbox(input);
      return active;
    }
    const task = performInboxWake(input).finally(() => waking.delete(key));
    waking.set(key, task);
    return task;
  }
  async function recoverInboxWakes() {
    if (closed || config?.state?.allowAgents === false) return;
    for (const input of authority.dueInboxWakes(currentMember)) {
      if (closed || config?.state?.allowAgents === false) break;
      try { await wakeInbox(input); } catch { /* A later recovery may retry authorized deliveries. */ }
    }
  }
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
  const retryTimer = enableLegacy ? setInterval(() => {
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
  }, 15000) : null;
  retryTimer?.unref?.();
  let recovering = false;
  const inboxRetryTimer = setInterval(() => {
    if (closed || recovering) return;
    recovering = true;
    void recoverInboxWakes().catch(() => {}).finally(() => { recovering = false; });
  }, 30000);
  inboxRetryTimer.unref?.();
  function close() { closed = true; clearInterval(retryTimer); clearInterval(inboxRetryTimer); for (const id of inFlight.keys()) cancel(id); }
  const guard = (fn) => (...args) => { if (closed) throw new Error("Private bot adapter is closed"); return fn(...args); };
  const legacyGuard = (fn) => guard((...args) => { if (!enableLegacy) throw new Error("Legacy external delivery is disabled"); return fn(...args); });
  return { isAuthorityReady: () => !closed, capabilities: guard(capabilities), signalCount: guard(signalCount), createEnrollment: legacyGuard(createEnrollment), createReferenceEnrollment: guard(createReferenceEnrollment), reset: legacyGuard(reset), resetReference: guard(resetReference), challenge: legacyGuard(challenge), enroll: guard(enroll), revoke: guard(revoke), getBot: guard(getBot), status: guard(status), listBots: guard(listBots), contactTransports: guard(contactTransports), latestInboxStates: guard(latestInboxStates), setMember: guard(setMember), ensureDirectMember: guard(ensureDirectMember), wakeInbox: guard(wakeInbox), recoverInboxWakes: guard(recoverInboxWakes), inboxStatus: guard((botId, deliveryId) => authority.inboxStatus(botId, deliveryId)), findInboxDelivery: guard(findInboxDelivery), listDirectInbox: guard(listDirectInbox), authenticatesEnrollment: guard(authenticatesEnrollment), authenticatesEvent: legacyGuard(authenticatesEvent), getRatePolicy: legacyGuard(getRatePolicy), setRatePolicy: legacyGuard(setRatePolicy), deliver: legacyGuard(deliver), acceptEvent: legacyGuard(acceptEvent), reconcileEvents: legacyGuard(reconcileEvents), close };
}
