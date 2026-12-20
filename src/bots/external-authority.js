import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { validateSignatureHeader, validateWebhookUrl } from "./external-transport.js";
import { parseMessageMentions } from "../rooms/triggers.js";
import { normalizeRoomAlias } from "../rooms/db.js";

// Private external-bot authority. This module is not wired to production yet.
// Public room messages are projections and must never authorize callbacks.
export function createExternalBotAuthority(privateStore, { now = () => Date.now() } = {}) {
  if (!privateStore?.db || typeof privateStore.verify !== "function" || typeof privateStore.seal !== "function" || typeof privateStore.unseal !== "function") {
    throw new Error("Verified private bot storage is required");
  }
  const { db } = privateStore;
  const verify = () => privateStore.verify();
  verify();
  db.exec(`
    CREATE TABLE IF NOT EXISTS ext_bot_identity (
      bot_id TEXT PRIMARY KEY, profile_json TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, revision INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS ext_bot_binding (
      bot_id TEXT PRIMARY KEY, state TEXT NOT NULL, agent_id TEXT NOT NULL DEFAULT '',
      url_sealed TEXT NOT NULL DEFAULT '', url_hash TEXT NOT NULL DEFAULT '', secret_sealed TEXT NOT NULL DEFAULT '', signature_header TEXT NOT NULL DEFAULT '',
      enroll_hash TEXT NOT NULL DEFAULT '', enroll_expires INTEGER NOT NULL DEFAULT 0, enrollment_principal TEXT NOT NULL DEFAULT '',
      callback_hash TEXT NOT NULL DEFAULT '', challenge_hash TEXT NOT NULL DEFAULT '', challenge_delivery TEXT NOT NULL DEFAULT '',
      challenge_expires INTEGER NOT NULL DEFAULT 0, challenge_attempts INTEGER NOT NULL DEFAULT 0,
      next_challenge_at INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_ext_agent ON ext_bot_binding(agent_id) WHERE agent_id != '' AND state NOT IN ('revoked','disabled');
    CREATE UNIQUE INDEX IF NOT EXISTS idx_ext_url ON ext_bot_binding(url_hash) WHERE url_hash != '' AND state NOT IN ('revoked','disabled');
    CREATE TABLE IF NOT EXISTS ext_bot_grants (client_id TEXT PRIMARY KEY, enabled INTEGER NOT NULL, updated_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS ext_bot_requests (
      principal TEXT NOT NULL, request_id TEXT NOT NULL, bot_id TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY(principal, request_id)
    );
    CREATE TABLE IF NOT EXISTS ext_bot_deliveries (
      bot_id TEXT NOT NULL, delivery_id TEXT NOT NULL, room_id TEXT NOT NULL,
      state TEXT NOT NULL, binding_json TEXT NOT NULL, created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL, PRIMARY KEY(bot_id, delivery_id)
    );
    CREATE TABLE IF NOT EXISTS ext_bot_room_members (
      room_id TEXT NOT NULL, bot_id TEXT NOT NULL, member_id TEXT NOT NULL,
      alias TEXT NOT NULL DEFAULT '', enabled INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 1, updated_at INTEGER NOT NULL, PRIMARY KEY(room_id, bot_id)
    );
    CREATE TABLE IF NOT EXISTS ext_bot_events (
      bot_id TEXT NOT NULL, event_id TEXT NOT NULL, room_id TEXT NOT NULL,
      delivery_id TEXT NOT NULL, kind TEXT NOT NULL, content_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL, PRIMARY KEY(bot_id, event_id)
    );
    CREATE TABLE IF NOT EXISTS ext_bot_terminals (
      bot_id TEXT NOT NULL, delivery_id TEXT NOT NULL, event_id TEXT NOT NULL,
      PRIMARY KEY(bot_id, delivery_id)
    );
    CREATE TABLE IF NOT EXISTS ext_bot_outbox (
      bot_id TEXT NOT NULL, event_id TEXT NOT NULL, room_id TEXT NOT NULL,
      payload_json TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'pending',
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      PRIMARY KEY(bot_id, event_id)
    );
    CREATE TABLE IF NOT EXISTS ext_bot_chains (
      chain_id TEXT PRIMARY KEY, room_id TEXT NOT NULL, steps INTEGER NOT NULL DEFAULT 0,
      hard_limit INTEGER NOT NULL, state TEXT NOT NULL DEFAULT 'active', created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS ext_bot_chain_hashes (
      chain_id TEXT NOT NULL, content_hash TEXT NOT NULL, PRIMARY KEY(chain_id,content_hash)
    );
    CREATE TABLE IF NOT EXISTS ext_bot_routes (
      bot_id TEXT NOT NULL, event_id TEXT NOT NULL, target_bot_id TEXT NOT NULL,
      room_id TEXT NOT NULL, member_id TEXT NOT NULL, delivery_id TEXT NOT NULL UNIQUE,
      chain_id TEXT NOT NULL, chain_step INTEGER NOT NULL, state TEXT NOT NULL DEFAULT 'waiting_projection',
      source_member_revision INTEGER NOT NULL, target_member_revision INTEGER NOT NULL,
      source_identity_revision INTEGER NOT NULL, target_identity_revision INTEGER NOT NULL,
      source_callback_hash TEXT NOT NULL, target_callback_hash TEXT NOT NULL,
      PRIMARY KEY(bot_id,event_id,target_bot_id)
    );
    CREATE TABLE IF NOT EXISTS ext_bot_rate_windows (
      room_id TEXT NOT NULL, bot_id TEXT NOT NULL, kind TEXT NOT NULL,
      window_start INTEGER NOT NULL, count INTEGER NOT NULL,
      PRIMARY KEY(room_id, bot_id, kind, window_start)
    );
    CREATE TABLE IF NOT EXISTS ext_bot_rate_policy (
      id INTEGER PRIMARY KEY CHECK (id=1), bot_messages INTEGER NOT NULL DEFAULT 60,
      room_messages INTEGER NOT NULL DEFAULT 240, bot_chains INTEGER NOT NULL DEFAULT 20,
      room_chains INTEGER NOT NULL DEFAULT 120
    );
    INSERT OR IGNORE INTO ext_bot_rate_policy (id) VALUES (1);
  `);
  verify();
  function transaction(fn) {
    verify();
    db.exec("BEGIN IMMEDIATE");
    try { verify(); const result = fn(); verify(); db.exec("COMMIT"); return result; }
    catch (error) { try { db.exec("ROLLBACK"); } catch {} throw error; }
  }
  const digest = (value) => createHash("sha256").update(value, "utf8").digest("hex");
  const sameDigest = (a, b) => /^[a-f0-9]{64}$/.test(String(a)) && /^[a-f0-9]{64}$/.test(String(b)) && timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
  const validBotId = (value) => typeof value === "string" && /^[a-zA-Z0-9_-]{1,100}$/.test(value);
  function createIdentity({ botId, name, ownerId, homeDeviceId }) {
    if (!validBotId(botId) || !String(name || "").trim() || String(name).length > 100 || !ownerId || !homeDeviceId) throw new Error("Invalid external bot identity");
    const profile = JSON.stringify({ botId, type: "external_webhook", name: String(name).trim(), ownerId: String(ownerId), homeDeviceId: String(homeDeviceId) });
    return transaction(() => db.prepare("INSERT INTO ext_bot_identity (bot_id,profile_json,enabled) VALUES (?,?,1)").run(botId, profile).changes === 1);
  }
  function setEnabled(botId, enabled) {
    if (!validBotId(botId) || typeof enabled !== "boolean") throw new Error("Invalid external bot identity");
    return transaction(() => db.prepare("UPDATE ext_bot_identity SET revision=revision+CASE WHEN enabled!=? THEN 1 ELSE 0 END,enabled=? WHERE bot_id=?").run(enabled ? 1 : 0, enabled ? 1 : 0, botId).changes === 1);
  }
  function publicStatus(botId) {
    verify();
    const row = db.prepare("SELECT i.profile_json,i.enabled,b.state,b.callback_hash FROM ext_bot_identity i LEFT JOIN ext_bot_binding b ON b.bot_id=i.bot_id WHERE i.bot_id=?").get(botId);
    if (!row) return null;
    const status = !row.enabled ? "disabled" : row.state === "active" && !sameDigest(row.callback_hash, row.callback_hash) ? "unknown" : (row.state || "pending_enroll");
    return { ...JSON.parse(row.profile_json), enabled: Boolean(row.enabled), status };
  }
  function listIdentities() {
    verify();
    return db.prepare("SELECT i.profile_json,i.enabled,b.state,b.callback_hash FROM ext_bot_identity i LEFT JOIN ext_bot_binding b ON b.bot_id=i.bot_id ORDER BY i.bot_id").all().map((row) => {
      const status = !row.enabled ? "disabled" : row.state === "active" && !sameDigest(row.callback_hash, row.callback_hash) ? "unknown" : (row.state || "pending_enroll");
      return { ...JSON.parse(row.profile_json), enabled: Boolean(row.enabled), status };
    });
  }
  function setAgentGrant(clientId, enabled) {
    if (typeof clientId !== "string" || !clientId || clientId.length > 256 || typeof enabled !== "boolean") throw new Error("Invalid external agent grant");
    return transaction(() => {
      db.prepare("INSERT INTO ext_bot_grants (client_id,enabled,updated_at) VALUES (?,?,?) ON CONFLICT(client_id) DO UPDATE SET enabled=excluded.enabled,updated_at=excluded.updated_at").run(clientId, enabled ? 1 : 0, now());
      if (!enabled) db.prepare(`UPDATE ext_bot_binding SET state='revoked',enroll_hash='',enroll_expires=0,callback_hash='',url_sealed='',url_hash='',secret_sealed='',signature_header='',challenge_hash='',challenge_delivery='',challenge_expires=0,updated_at=?
        WHERE state IN ('pending_enroll','pending_challenge') AND enrollment_principal=?`).run(now(), `oauth:${clientId}`);
      return true;
    });
  }
  function reserveRequest({ actor, requestId, name, agentClientId = "" }) {
    if (!["owner", "agent"].includes(actor) || (actor === "agent" && !agentClientId) || (actor === "owner" && agentClientId) || typeof requestId !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(requestId) || typeof name !== "string" || !name.trim() || name.trim().length > 100 || typeof agentClientId !== "string" || agentClientId.length > 256) throw new Error("Invalid external bot request");
    const principal = actor === "agent" ? `oauth:${agentClientId}` : "owner";
    return transaction(() => {
      if (agentClientId && !db.prepare("SELECT enabled FROM ext_bot_grants WHERE client_id=?").get(agentClientId)?.enabled) throw new Error("Owner authorization is required");
      const previous = db.prepare("SELECT bot_id,name FROM ext_bot_requests WHERE principal=? AND request_id=?").get(principal, requestId);
      if (previous) {
        if (previous.name !== name.trim()) throw new Error("External request id conflict");
        return { inserted: false, botId: previous.bot_id };
      }
      const botId = randomUUID();
      db.prepare("INSERT INTO ext_bot_requests (principal,request_id,bot_id,name,created_at) VALUES (?,?,?,?,?)").run(principal, requestId, botId, name.trim(), now());
      return { inserted: true, botId };
    });
  }
  function findRequest({ actor, requestId, agentClientId = "" }) {
    verify();
    if (!["owner", "agent"].includes(actor) || (actor === "agent" && !agentClientId) || (actor === "owner" && agentClientId) || typeof requestId !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(requestId) || typeof agentClientId !== "string" || agentClientId.length > 256) throw new Error("Invalid external bot request");
    const principal = actor === "agent" ? `oauth:${agentClientId}` : "owner";
    if (agentClientId && !db.prepare("SELECT enabled FROM ext_bot_grants WHERE client_id=?").get(agentClientId)?.enabled) throw new Error("Owner authorization is required");
    const row = db.prepare("SELECT bot_id,name FROM ext_bot_requests WHERE principal=? AND request_id=?").get(principal, requestId);
    return row ? { botId: row.bot_id, name: row.name } : null;
  }
  function findOwnerRequestByBot(botId) {
    verify();
    const row = db.prepare("SELECT request_id,name FROM ext_bot_requests WHERE principal='owner' AND bot_id=?").get(botId);
    return row ? { requestId: row.request_id, name: row.name } : null;
  }
  // Caller must authenticate the owner, or pass a verified OAuth client and request.
  function issueEnrollment(botId, { actor = "", agentClientId = "", agentRequestId = "" } = {}) {
    if (!validBotId(botId) || !["owner", "agent"].includes(actor) || (actor === "agent" && (!agentClientId || !agentRequestId)) || (actor === "owner" && (agentClientId || agentRequestId))) throw new Error("Invalid external enrollment actor");
    const token = randomBytes(32).toString("base64url");
    const expiresAt = now() + 15 * 60000;
    return transaction(() => {
      const identity = db.prepare("SELECT enabled FROM ext_bot_identity WHERE bot_id=?").get(botId);
      const old = db.prepare("SELECT state,enrollment_principal FROM ext_bot_binding WHERE bot_id=?").get(botId);
      if (!identity?.enabled) throw new Error("External enrollment cannot be reset");
      if (actor === "agent") {
        const grant = db.prepare("SELECT enabled FROM ext_bot_grants WHERE client_id=?").get(agentClientId);
        const request = db.prepare("SELECT bot_id FROM ext_bot_requests WHERE principal=? AND request_id=?").get(`oauth:${agentClientId}`, agentRequestId);
        if (!grant?.enabled || request?.bot_id !== botId || (old && (old.state !== "pending_enroll" || old.enrollment_principal !== `oauth:${agentClientId}`))) throw new Error("External enrollment cannot be reset");
      }
      db.prepare(`INSERT INTO ext_bot_binding (bot_id,state,enroll_hash,enroll_expires,enrollment_principal,updated_at) VALUES (?,'pending_enroll',?,?,?,?)
        ON CONFLICT(bot_id) DO UPDATE SET state='pending_enroll',agent_id='',url_sealed='',url_hash='',secret_sealed='',signature_header='',
        enroll_hash=excluded.enroll_hash,enroll_expires=excluded.enroll_expires,enrollment_principal=excluded.enrollment_principal,callback_hash='',challenge_hash='',challenge_delivery='',challenge_expires=0,challenge_attempts=0,next_challenge_at=0,updated_at=excluded.updated_at`)
        .run(botId, digest(token), expiresAt, actor === "agent" ? `oauth:${agentClientId}` : "owner", now());
      return { token, expiresAt };
    });
  }
  function bindEnrollment({ botId, token, agentId, webhookUrl, signatureHeader, signingSecret }) {
    if (!validBotId(botId) || typeof token !== "string" || !/^[A-Za-z0-9_-]{40,100}$/.test(token) ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(String(agentId || "").toLowerCase()) ||
        typeof signingSecret !== "string" || signingSecret.length < 32 || signingSecret.length > 1024) throw new Error("Invalid external registration");
    const url = validateWebhookUrl(webhookUrl).toString();
    const header = validateSignatureHeader(signatureHeader);
    verify();
    const pending = db.prepare("SELECT state,enroll_hash,enroll_expires FROM ext_bot_binding WHERE bot_id=?").get(botId);
    if (pending?.state !== "pending_enroll" || pending.enroll_expires <= now() || !sameDigest(pending.enroll_hash, digest(token))) throw new Error("Enrollment is invalid or expired");
    const urlSealed = privateStore.seal(url);
    const secretSealed = privateStore.seal(signingSecret);
    if (typeof urlSealed !== "string" || !urlSealed || typeof secretSealed !== "string" || !secretSealed || urlSealed === url || secretSealed === signingSecret) throw new Error("Private binding sealing failed");
    const callbackToken = randomBytes(32).toString("base64url");
    return transaction(() => {
      const row = db.prepare("SELECT state,enroll_hash,enroll_expires FROM ext_bot_binding WHERE bot_id=?").get(botId);
      const identity = db.prepare("SELECT enabled FROM ext_bot_identity WHERE bot_id=?").get(botId);
      if (!identity?.enabled || row?.state !== "pending_enroll" || row.enroll_expires <= now() || !sameDigest(row.enroll_hash, digest(token))) throw new Error("Enrollment is invalid or expired");
      db.prepare(`UPDATE ext_bot_binding SET state='pending_challenge',agent_id=?,url_sealed=?,url_hash=?,secret_sealed=?,signature_header=?,
        enroll_hash='',enroll_expires=0,callback_hash=?,updated_at=? WHERE bot_id=?`)
        .run(String(agentId).toLowerCase(), urlSealed, digest(url), secretSealed, header, digest(callbackToken), now(), botId);
      return { callbackToken };
    });
  }
  function canEnroll(botId, token) {
    verify();
    if (!validBotId(botId) || typeof token !== "string" || !/^[A-Za-z0-9_-]{40,100}$/.test(token)) return false;
    const row = db.prepare("SELECT i.enabled,b.state,b.enroll_hash,b.enroll_expires FROM ext_bot_identity i JOIN ext_bot_binding b ON b.bot_id=i.bot_id WHERE i.bot_id=?").get(botId);
    return Boolean(row?.enabled && row.state === "pending_enroll" && row.enroll_expires > now() && sameDigest(row.enroll_hash, digest(token)));
  }
  function authenticate(botId, credential) {
    verify();
    if (!validBotId(botId) || typeof credential !== "string" || !/^[A-Za-z0-9_-]{40,100}$/.test(credential)) return false;
    const row = db.prepare("SELECT i.enabled,b.state,b.callback_hash FROM ext_bot_identity i JOIN ext_bot_binding b ON b.bot_id=i.bot_id WHERE i.bot_id=?").get(botId);
    return Boolean(row?.enabled && row.state === "active" && sameDigest(row.callback_hash, digest(credential)));
  }
  function startChallenge(botId) {
    if (!validBotId(botId)) throw new Error("Invalid external bot identity");
    const challenge = randomBytes(32).toString("base64url");
    const deliveryId = randomBytes(24).toString("base64url");
    return transaction(() => {
      const row = db.prepare("SELECT b.state,b.challenge_attempts,b.challenge_hash,b.next_challenge_at,i.enabled FROM ext_bot_binding b JOIN ext_bot_identity i ON i.bot_id=b.bot_id WHERE b.bot_id=?").get(botId);
      if (!row?.enabled || row.state !== "pending_challenge") throw new Error("External bot is not awaiting verification");
      if (row.challenge_hash && row.next_challenge_at > now()) return null;
      const attempts = Number(row.challenge_attempts || 0) + 1;
      const retryDelay = Math.min(30 * 60000, 60000 * 2 ** Math.min(attempts - 1, 12));
      db.prepare("UPDATE ext_bot_binding SET challenge_hash=?,challenge_delivery=?,challenge_expires=?,challenge_attempts=?,next_challenge_at=?,updated_at=? WHERE bot_id=?")
        .run(digest(challenge), deliveryId, now() + 5 * 60000, attempts, now() + retryDelay, now(), botId);
      return { challenge, deliveryId };
    });
  }
  function dueChallenges(limit = 20) {
    verify();
    const cap = Math.max(1, Math.min(100, Number(limit) || 20));
    return db.prepare("SELECT b.bot_id FROM ext_bot_binding b JOIN ext_bot_identity i ON i.bot_id=b.bot_id WHERE b.state='pending_challenge' AND b.next_challenge_at<=? AND i.enabled=1 ORDER BY b.next_challenge_at LIMIT ?").all(now(), cap).map((row) => row.bot_id);
  }
  function completeChallenge(botId, challenge, deliveryId) {
    return transaction(() => {
      const row = db.prepare("SELECT b.state,b.challenge_hash,b.challenge_delivery,b.challenge_expires,i.enabled FROM ext_bot_binding b JOIN ext_bot_identity i ON i.bot_id=b.bot_id WHERE b.bot_id=?").get(botId);
      if (!row?.enabled || row.state !== "pending_challenge" || row.challenge_expires <= now() || row.challenge_delivery !== deliveryId || typeof challenge !== "string" || !sameDigest(row.challenge_hash, digest(challenge))) return false;
      return db.prepare("UPDATE ext_bot_binding SET state='active',challenge_hash='',challenge_delivery='',challenge_expires=0,updated_at=? WHERE bot_id=? AND state='pending_challenge'").run(now(), botId).changes === 1;
    });
  }
  function privateBinding(botId) {
    verify();
    const row = db.prepare("SELECT b.*,i.enabled FROM ext_bot_binding b JOIN ext_bot_identity i ON i.bot_id=b.bot_id WHERE b.bot_id=?").get(botId);
    if (!row?.enabled || !["active", "pending_challenge"].includes(row.state)) throw new Error("External bot binding is unavailable");
    const webhookUrl = privateStore.unseal(row.url_sealed);
    const signingSecret = privateStore.unseal(row.secret_sealed);
    verify();
    const current = db.prepare("SELECT b.state,b.url_sealed,b.secret_sealed,b.signature_header,i.enabled FROM ext_bot_binding b JOIN ext_bot_identity i ON i.bot_id=b.bot_id WHERE b.bot_id=?").get(botId);
    if (!current?.enabled || current.state !== row.state || current.url_sealed !== row.url_sealed || current.secret_sealed !== row.secret_sealed || current.signature_header !== row.signature_header) throw new Error("External bot binding changed");
    return { botId, state: row.state, agentId: row.agent_id, webhookUrl, signingSecret, signatureHeader: row.signature_header };
  }
  function revoke(botId) {
    if (!validBotId(botId)) throw new Error("Invalid external bot identity");
    return transaction(() => {
      const changed = db.prepare(`UPDATE ext_bot_binding SET state='revoked',url_sealed='',url_hash='',secret_sealed='',signature_header='',
        enroll_hash='',enroll_expires=0,callback_hash='',challenge_hash='',challenge_delivery='',challenge_expires=0,updated_at=? WHERE bot_id=?`).run(now(), botId).changes;
      db.prepare("UPDATE ext_bot_room_members SET revision=revision+CASE WHEN enabled=1 THEN 1 ELSE 0 END,enabled=0,updated_at=? WHERE bot_id=?").run(now(), botId);
      return changed === 1;
    });
  }
  function setMember({ roomId, botId, memberId, alias = botId, enabled }) {
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(String(roomId || "")) || !validBotId(botId) || !/^[a-zA-Z0-9_-]{1,128}$/.test(String(memberId || "")) || typeof alias !== "string" || !alias.trim() || alias.length > 100 || typeof enabled !== "boolean") throw new Error("Invalid external bot membership");
    const cleanAlias = normalizeRoomAlias(alias, "bot");
    if (["all", "master", "所有人", "全体", "主控"].includes(cleanAlias.toLowerCase())) throw new Error("External bot alias is reserved");
    return transaction(() => {
      if (enabled) {
        const active = db.prepare("SELECT i.enabled,b.state,b.callback_hash FROM ext_bot_identity i JOIN ext_bot_binding b ON b.bot_id=i.bot_id WHERE i.bot_id=?").get(botId);
        if (!active?.enabled || active.state !== "active" || !sameDigest(active.callback_hash, active.callback_hash)) throw new Error("External bot is not active");
        const members = db.prepare("SELECT bot_id,member_id,alias FROM ext_bot_room_members WHERE room_id=? AND enabled=1").all(roomId);
        if (members.some((member) => member.bot_id !== botId && (member.member_id === memberId || String(member.alias).toLowerCase() === cleanAlias.toLowerCase()))) throw new Error("External bot membership conflicts with another bot");
      }
      return db.prepare(`INSERT INTO ext_bot_room_members (room_id,bot_id,member_id,alias,enabled,updated_at)
        VALUES (?,?,?,?,?,?) ON CONFLICT(room_id,bot_id) DO UPDATE SET revision=revision+CASE WHEN member_id!=excluded.member_id OR enabled!=excluded.enabled THEN 1 ELSE 0 END,member_id=excluded.member_id,alias=excluded.alias,enabled=excluded.enabled,updated_at=excluded.updated_at`)
        .run(roomId, botId, memberId, cleanAlias, enabled ? 1 : 0, now()).changes === 1;
    });
  }
  function member(roomId, botId) {
    verify();
    return db.prepare("SELECT member_id FROM ext_bot_room_members WHERE room_id=? AND bot_id=? AND enabled=1").get(roomId, botId) || null;
  }
  function routeIsAuthorized(route) {
    const current = db.prepare(`SELECT m.revision AS member_revision,i.revision AS identity_revision,b.callback_hash FROM ext_bot_room_members m
      JOIN ext_bot_identity i ON i.bot_id=m.bot_id JOIN ext_bot_binding b ON b.bot_id=m.bot_id
      WHERE m.room_id=? AND m.bot_id=? AND m.enabled=1 AND i.enabled=1 AND b.state='active'`);
    const source = current.get(route.room_id, route.bot_id);
    const target = current.get(route.room_id, route.target_bot_id);
    return Boolean(source && target && source.member_revision === route.source_member_revision && target.member_revision === route.target_member_revision &&
      source.identity_revision === route.source_identity_revision && target.identity_revision === route.target_identity_revision &&
      sameDigest(source.callback_hash, route.source_callback_hash) && sameDigest(target.callback_hash, route.target_callback_hash));
  }
  // Caller must authenticate the human initiating the request before creating a chain.
  function startHumanChain(roomId, { hardLimit = 50 } = {}) {
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(String(roomId || "")) || !Number.isSafeInteger(hardLimit) || hardLimit < 2 || hardLimit > 50) throw new Error("Invalid external chain");
    const chainId = randomUUID();
    transaction(() => db.prepare("INSERT INTO ext_bot_chains (chain_id,room_id,hard_limit,created_at) VALUES (?,?,?,?)").run(chainId, roomId, hardLimit, now()));
    return chainId;
  }
  function reserveDelivery({ botId, deliveryId, roomId, contentHash, memberId, chainId = "", chainStep = 0 }) {
    if (!validBotId(botId) || !/^[a-zA-Z0-9_-]{1,128}$/.test(String(deliveryId || "")) || !/^[a-zA-Z0-9_-]{1,128}$/.test(String(roomId || "")) ||
        !/^[a-f0-9]{64}$/.test(String(contentHash || "")) || !/^[a-zA-Z0-9_-]{1,128}$/.test(String(memberId || "")) || (chainId && !/^[a-zA-Z0-9_-]{1,128}$/.test(String(chainId))) || !Number.isSafeInteger(chainStep) || chainStep < 0) throw new Error("Invalid external delivery");
    return transaction(() => {
      const bot = db.prepare("SELECT i.enabled,i.revision,b.state,b.callback_hash FROM ext_bot_identity i JOIN ext_bot_binding b ON b.bot_id=i.bot_id WHERE i.bot_id=?").get(botId);
      const participant = db.prepare("SELECT member_id,alias,revision FROM ext_bot_room_members WHERE room_id=? AND bot_id=? AND enabled=1").get(roomId, botId);
      if (!bot?.enabled || bot.state !== "active" || !sameDigest(bot.callback_hash, bot.callback_hash) || participant?.member_id !== memberId) throw new Error("External delivery is not authorized");
      const binding = JSON.stringify({ contentHash, memberId: String(memberId), memberRevision: participant.revision, identityRevision: bot.revision, chainId: String(chainId), chainStep, callbackHash: bot.callback_hash });
      const existing = db.prepare("SELECT room_id,state,binding_json FROM ext_bot_deliveries WHERE bot_id=? AND delivery_id=?").get(botId, deliveryId);
      if (existing) {
        if (existing.room_id !== roomId || existing.binding_json !== binding) throw new Error("External delivery id conflict");
        return { inserted: false, state: existing.state === "sending" ? "uncertain" : existing.state };
      }
      if (chainId) {
        const chain = db.prepare("SELECT state,steps FROM ext_bot_chains WHERE chain_id=? AND room_id=?").get(chainId, roomId);
        const route = db.prepare(`SELECT r.*,o.payload_json FROM ext_bot_routes r
          JOIN ext_bot_outbox o ON o.bot_id=r.bot_id AND o.event_id=r.event_id WHERE r.delivery_id=?`).get(deliveryId);
        if (!chain || chain.state !== "active" || (route ? route.target_bot_id !== botId || route.room_id !== roomId || route.member_id !== memberId || route.chain_id !== chainId || route.chain_step !== chainStep || route.state !== "sending" || !routeIsAuthorized(route) : chainStep !== 0 || chain.steps !== 0)) throw new Error("External chain is not authorized");
        if (route) {
          let source;
          try { source = JSON.parse(route.payload_json); } catch { source = null; }
          const expected = { type: "message", botId, roomId, memberId, deliveryId, chainId, chainStep, origin: "localmcp", originBotId: route.bot_id, content: source?.content };
          if (!source || source.roomId !== roomId || digest(JSON.stringify(expected)) !== contentHash) throw new Error("External route payload does not match its source");
        }
      }
      const time = now();
      db.prepare("INSERT INTO ext_bot_deliveries (bot_id,delivery_id,room_id,state,binding_json,created_at,updated_at) VALUES (?,?,?,'queued',?,?,?)").run(botId, deliveryId, roomId, binding, time, time);
      return { inserted: true, state: "queued" };
    });
  }
  function transitionDelivery(botId, deliveryId, from, to) {
    const transitions = { queued: ["sending"], sending: ["accepted", "uncertain", "failed"], uncertain: [], accepted: [] };
    if (!transitions[from]?.includes(to)) throw new Error("Invalid external delivery transition");
    return transaction(() => {
      if (to === "sending") {
        const active = db.prepare(`SELECT m.member_id,m.revision,i.revision AS identity_revision,d.binding_json,b.callback_hash FROM ext_bot_deliveries d JOIN ext_bot_identity i ON i.bot_id=d.bot_id
          JOIN ext_bot_binding b ON b.bot_id=d.bot_id JOIN ext_bot_room_members m ON m.bot_id=d.bot_id AND m.room_id=d.room_id
          WHERE d.bot_id=? AND d.delivery_id=? AND i.enabled=1 AND b.state='active' AND m.enabled=1`).get(botId, deliveryId);
        let binding;
        try { binding = JSON.parse(active?.binding_json || "{}"); } catch { binding = null; }
        if (!active || binding?.memberId !== active.member_id || binding?.memberRevision !== active.revision || binding?.identityRevision !== active.identity_revision || !sameDigest(binding?.callbackHash, active.callback_hash)) throw new Error("External delivery is not authorized");
      }
      return db.prepare("UPDATE ext_bot_deliveries SET state=?,updated_at=? WHERE bot_id=? AND delivery_id=? AND state=?").run(to, now(), botId, deliveryId, from).changes === 1;
    });
  }
  function getDelivery(botId, deliveryId) {
    verify();
    const row = db.prepare("SELECT room_id,state,binding_json FROM ext_bot_deliveries WHERE bot_id=? AND delivery_id=?").get(botId, deliveryId);
    if (!row) return null;
    const { callbackHash: _callbackHash, ...binding } = JSON.parse(row.binding_json);
    return { roomId: row.room_id, state: row.state === "sending" ? "uncertain" : row.state, binding };
  }
  function pendingEvents(limit = 100) {
    verify();
    const cap = Math.max(1, Math.min(100, Number(limit) || 100));
    return db.prepare("SELECT bot_id,event_id,room_id,payload_json FROM ext_bot_outbox WHERE state='pending' ORDER BY created_at LIMIT ?").all(cap);
  }
  function eventStatus(botId, eventId) {
    verify();
    const row = db.prepare("SELECT payload_json,state FROM ext_bot_outbox WHERE bot_id=? AND event_id=?").get(botId, eventId);
    if (!row) return null;
    const payload = JSON.parse(row.payload_json);
    const routes = db.prepare("SELECT target_bot_id,delivery_id,state FROM ext_bot_routes WHERE bot_id=? AND event_id=? ORDER BY rowid").all(botId, eventId)
      .map((route) => ({ ...route, state: route.state === "sending" ? "uncertain" : route.state }));
    return { state: row.state, routingRateLimitedUntil: Number(payload.routingRateLimitedUntil || 0), routingChainStopped: Boolean(payload.routingChainStopped), routingBroadcastUnavailable: Boolean(payload.routingBroadcastUnavailable), routes };
  }
  function pendingRoutes(limit = 100) {
    verify();
    const cap = Math.max(1, Math.min(100, Number(limit) || 100));
    return db.prepare(`SELECT r.bot_id,r.event_id,r.target_bot_id,r.room_id,r.member_id,r.delivery_id,r.chain_id,r.chain_step,o.payload_json FROM ext_bot_routes r JOIN ext_bot_outbox o ON o.bot_id=r.bot_id AND o.event_id=r.event_id
      WHERE r.state='ready' AND o.state='projected' ORDER BY r.rowid LIMIT ?`).all(cap);
  }
  function claimRoute(deliveryId) {
    return transaction(() => {
      const route = db.prepare(`SELECT r.*,c.state AS chain_state FROM ext_bot_routes r JOIN ext_bot_chains c ON c.chain_id=r.chain_id WHERE r.delivery_id=?`).get(deliveryId);
      if (!route || route.state !== "ready") return false;
      if (route.chain_state !== "active" || !routeIsAuthorized(route)) {
        db.prepare("UPDATE ext_bot_routes SET state='failed' WHERE delivery_id=? AND state='ready'").run(deliveryId);
        return false;
      }
      return db.prepare("UPDATE ext_bot_routes SET state='sending' WHERE delivery_id=? AND state='ready'").run(deliveryId).changes === 1;
    });
  }
  function routeAuthorityState(deliveryId) {
    verify();
    const route = db.prepare(`SELECT r.*,c.state AS chain_state FROM ext_bot_routes r JOIN ext_bot_chains c ON c.chain_id=r.chain_id WHERE r.delivery_id=?`).get(deliveryId);
    const allowed = route ? Boolean(route.state === "sending" && route.chain_state === "active" && routeIsAuthorized(route)) : null;
    verify();
    return allowed;
  }
  function finishRoute(deliveryId, state) {
    if (!["accepted", "uncertain", "failed", "completed"].includes(state)) throw new Error("Invalid external route status");
    return transaction(() => db.prepare("UPDATE ext_bot_routes SET state=? WHERE delivery_id=? AND state='sending'").run(state, deliveryId).changes === 1);
  }
  function eventsForReconcile({ afterRowId = 0, limit = 100 } = {}) {
    // The cursor is only for one scan and must restart at zero after a restart.
    verify();
    const cursor = Math.max(0, Number(afterRowId) || 0);
    const cap = Math.max(1, Math.min(100, Number(limit) || 100));
    return db.prepare("SELECT rowid AS cursor,bot_id,event_id,room_id,state FROM ext_bot_outbox WHERE rowid>? ORDER BY rowid LIMIT ?").all(cursor, cap);
  }
  function getRatePolicy() {
    verify();
    const row = db.prepare("SELECT * FROM ext_bot_rate_policy WHERE id=1").get();
    return { botMessagesPerMinute: row.bot_messages, roomMessagesPerMinute: row.room_messages, botChainsPer10Minutes: row.bot_chains, roomChainsPer10Minutes: row.room_chains };
  }
  function setRatePolicy(policy) {
    if (!policy || typeof policy !== "object" || Array.isArray(policy)) throw new Error("Invalid external bot rate policy");
    return transaction(() => {
      const next = { ...getRatePolicy(), ...policy };
      const keys = ["botMessagesPerMinute", "roomMessagesPerMinute", "botChainsPer10Minutes", "roomChainsPer10Minutes"];
      if (Object.keys(next).some((key) => !keys.includes(key)) || keys.some((key) => !Number.isSafeInteger(next[key]) || next[key] < 1 || next[key] > 10000)) throw new Error("Invalid external bot rate policy");
      db.prepare("UPDATE ext_bot_rate_policy SET bot_messages=?,room_messages=?,bot_chains=?,room_chains=? WHERE id=1").run(next.botMessagesPerMinute, next.roomMessagesPerMinute, next.botChainsPer10Minutes, next.roomChainsPer10Minutes);
      return next;
    });
  }
  function recordEvent({ botId, credential, eventId, roomId, deliveryId = "", kind, content }) {
    const safeId = (value) => typeof value === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
    if (!safeId(botId) || typeof credential !== "string" || !/^[A-Za-z0-9_-]{40,100}$/.test(credential) || !safeId(eventId) || !safeId(roomId) || (deliveryId && !safeId(deliveryId)) ||
        !["message", "result"].includes(kind) || (kind === "result" && !deliveryId) ||
        typeof content !== "string" || !content.trim() || content.length > 64000) throw new Error("Invalid external event");
    const eventDigest = createHash("sha256").update(JSON.stringify([botId, eventId, roomId, deliveryId, kind, content])).digest("hex");
    return transaction(() => {
      const identity = db.prepare("SELECT enabled,revision FROM ext_bot_identity WHERE bot_id=?").get(botId);
      const binding = db.prepare("SELECT state,callback_hash FROM ext_bot_binding WHERE bot_id=?").get(botId);
      const participant = db.prepare("SELECT member_id,alias,revision FROM ext_bot_room_members WHERE room_id=? AND bot_id=? AND enabled=1").get(roomId, botId);
      if (!identity?.enabled || binding?.state !== "active" || !sameDigest(binding.callback_hash, digest(credential)) || !participant) throw new Error("External bot is not authorized for this room");
      let delivery = null;
      let deliveryBinding = null;
      if (deliveryId) {
        delivery = db.prepare("SELECT state,binding_json FROM ext_bot_deliveries WHERE bot_id=? AND delivery_id=? AND room_id=?").get(botId, deliveryId, roomId);
        try { deliveryBinding = JSON.parse(delivery?.binding_json || "{}"); } catch { deliveryBinding = null; }
        if (!delivery || !["sending", "accepted", "uncertain", "completed"].includes(delivery.state) || deliveryBinding?.memberId !== participant.member_id || deliveryBinding?.memberRevision !== participant.revision || deliveryBinding?.identityRevision !== identity.revision || !sameDigest(deliveryBinding?.callbackHash, binding.callback_hash)) throw new Error("External delivery is not authorized");
      }
      const old = db.prepare("SELECT content_hash FROM ext_bot_events WHERE bot_id=? AND event_id=?").get(botId, eventId);
      if (old) {
        if (old.content_hash !== eventDigest) throw new Error("External event id conflict");
        return { deduplicated: true };
      }
      if (delivery?.state === "completed") throw new Error("External delivery is already complete");
      if (kind === "result" && db.prepare("SELECT event_id FROM ext_bot_terminals WHERE bot_id=? AND delivery_id=?").get(botId, deliveryId)) throw new Error("External delivery already has a terminal result");
      const time = now();
      if (kind === "message") {
        db.prepare("DELETE FROM ext_bot_rate_windows WHERE window_start < ?").run(time - 24 * 60 * 60000);
        const policy = db.prepare("SELECT bot_messages,room_messages FROM ext_bot_rate_policy WHERE id=1").get();
        const start = Math.floor(time / 60000) * 60000;
        const count = db.prepare("SELECT count FROM ext_bot_rate_windows WHERE room_id=? AND bot_id=? AND kind='message' AND window_start=?");
        if (Number(count.get(roomId, botId, start)?.count || 0) >= policy.bot_messages || Number(count.get(roomId, "", start)?.count || 0) >= policy.room_messages) {
          const error = new Error("External bot rate limit reached"); error.code = "EXTERNAL_BOT_RATE_LIMITED"; error.retryAt = start + 60000; throw error;
        }
        const reserve = db.prepare("INSERT INTO ext_bot_rate_windows (room_id,bot_id,kind,window_start,count) VALUES (?,?,'message',?,1) ON CONFLICT(room_id,bot_id,kind,window_start) DO UPDATE SET count=count+1");
        reserve.run(roomId, botId, start); reserve.run(roomId, "", start);
      }
      db.prepare("INSERT INTO ext_bot_events (bot_id,event_id,room_id,delivery_id,kind,content_hash,created_at) VALUES (?,?,?,?,?,?,?)").run(botId, eventId, roomId, deliveryId, kind, eventDigest, time);
      if (kind === "result") db.prepare("INSERT INTO ext_bot_terminals (bot_id,delivery_id,event_id) VALUES (?,?,?)").run(botId, deliveryId, eventId);
      if (kind === "result") db.prepare("UPDATE ext_bot_deliveries SET state='completed',updated_at=? WHERE bot_id=? AND delivery_id=?").run(time, botId, deliveryId);
      const members = db.prepare(`SELECT m.bot_id,m.member_id,m.alias,m.revision AS member_revision,i.revision AS identity_revision,b.callback_hash FROM ext_bot_room_members m JOIN ext_bot_identity i ON i.bot_id=m.bot_id
        JOIN ext_bot_binding b ON b.bot_id=m.bot_id WHERE m.room_id=? AND m.enabled=1 AND i.enabled=1 AND b.state='active'`).all(roomId)
        .map((row) => ({ id: row.member_id, botId: row.bot_id, alias: row.alias, memberRevision: row.member_revision, identityRevision: row.identity_revision, callbackHash: row.callback_hash }));
      const mentions = parseMessageMentions(content, members);
      const targets = mentions.matchedMembers.filter((target) => target.botId !== botId);
      let routingRateLimitedUntil = 0;
      let routingChainStopped = false;
      let chain = null;
      if (targets.length && !deliveryId) {
        const policy = db.prepare("SELECT bot_chains,room_chains FROM ext_bot_rate_policy WHERE id=1").get();
        const start = Math.floor(time / 600000) * 600000;
        const count = db.prepare("SELECT count FROM ext_bot_rate_windows WHERE room_id=? AND bot_id=? AND kind='chain' AND window_start=?");
        if (Number(count.get(roomId, botId, start)?.count || 0) >= policy.bot_chains || Number(count.get(roomId, "", start)?.count || 0) >= policy.room_chains) routingRateLimitedUntil = start + 600000;
        else {
          const reserve = db.prepare("INSERT INTO ext_bot_rate_windows (room_id,bot_id,kind,window_start,count) VALUES (?,?,'chain',?,1) ON CONFLICT(room_id,bot_id,kind,window_start) DO UPDATE SET count=count+1");
          reserve.run(roomId, botId, start); reserve.run(roomId, "", start);
          const chainId = randomUUID();
          db.prepare("INSERT INTO ext_bot_chains (chain_id,room_id,hard_limit,created_at) VALUES (?,?,50,?)").run(chainId, roomId, time);
          chain = db.prepare("SELECT * FROM ext_bot_chains WHERE chain_id=?").get(chainId);
        }
      } else if (targets.length && deliveryId) {
        chain = deliveryBinding?.chainId ? db.prepare("SELECT * FROM ext_bot_chains WHERE chain_id=? AND room_id=?").get(deliveryBinding.chainId, roomId) : null;
        if (!chain || chain.state !== "active" || !Number.isSafeInteger(deliveryBinding.chainStep) || deliveryBinding.chainStep > chain.steps) { chain = null; routingChainStopped = true; }
      }
      for (const target of targets) {
        if (!chain) break;
        const dispatchHash = digest(JSON.stringify([botId, target.botId, content]));
        if (chain.steps >= chain.hard_limit || db.prepare("SELECT 1 FROM ext_bot_chain_hashes WHERE chain_id=? AND content_hash=?").get(chain.chain_id, dispatchHash)) {
          db.prepare("UPDATE ext_bot_chains SET state='stopped' WHERE chain_id=?").run(chain.chain_id);
          routingChainStopped = true;
          break;
        }
        const nextStep = chain.steps + 1;
        const nextDelivery = `route_${digest(JSON.stringify([botId, eventId, target.botId])).slice(0, 40)}`;
        db.prepare("INSERT INTO ext_bot_chain_hashes (chain_id,content_hash) VALUES (?,?)").run(chain.chain_id, dispatchHash);
        db.prepare("UPDATE ext_bot_chains SET steps=? WHERE chain_id=?").run(nextStep, chain.chain_id);
        db.prepare(`INSERT INTO ext_bot_routes (bot_id,event_id,target_bot_id,room_id,member_id,delivery_id,chain_id,chain_step,
          source_member_revision,target_member_revision,source_identity_revision,target_identity_revision,source_callback_hash,target_callback_hash) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
          .run(botId, eventId, target.botId, roomId, target.id, nextDelivery, chain.chain_id, nextStep,
            participant.revision, target.memberRevision, identity.revision, target.identityRevision, binding.callback_hash, target.callbackHash);
        chain = { ...chain, steps: nextStep };
      }
      const payload = JSON.stringify({ botId, eventId, roomId, deliveryId, kind, content, memberId: participant.member_id, alias: participant.alias,
        routingRateLimitedUntil, routingChainStopped, routingBroadcastUnavailable: mentions.mentionAll });
      db.prepare("INSERT INTO ext_bot_outbox (bot_id,event_id,room_id,payload_json,created_at,updated_at) VALUES (?,?,?,?,?,?)").run(botId, eventId, roomId, payload, time, time);
      return { deduplicated: false };
    });
  }
  function markProjected(botId, eventId) {
    return transaction(() => {
      const changed = db.prepare("UPDATE ext_bot_outbox SET state='projected',updated_at=? WHERE bot_id=? AND event_id=? AND state='pending'").run(now(), botId, eventId).changes;
      if (changed) db.prepare("UPDATE ext_bot_routes SET state='ready' WHERE bot_id=? AND event_id=? AND state='waiting_projection'").run(botId, eventId);
      return changed === 1;
    });
  }
  async function projectEvent(botId, eventId, project) {
    if (typeof project !== "function") throw new Error("External projection is unavailable");
    verify();
    const item = db.prepare("SELECT room_id,payload_json,state FROM ext_bot_outbox WHERE bot_id=? AND event_id=?").get(botId, eventId);
    if (!item) throw new Error("External event not found");
    const previouslyProjected = item.state === "projected";
    if (!previouslyProjected && item.state !== "pending") throw new Error("External event projection is unavailable");
    const payload = JSON.parse(item.payload_json);
    const clientMsgId = `external_${digest(JSON.stringify([botId, eventId])).slice(0, 48)}`;
    const input = { roomId: item.room_id, senderKind: "agent", senderId: payload.memberId, senderAlias: payload.alias,
      role: "assistant", kind: payload.kind === "result" ? "result" : "chat", content: payload.content,
      clientMsgId, meta: { origin: "external_webhook", originBotId: botId, eventId, deliveryId: payload.deliveryId,
        ...(payload.routingRateLimitedUntil ? { routingRateLimitedUntil: payload.routingRateLimitedUntil } : {}), ...(payload.routingChainStopped ? { routingChainStopped: true } : {}), ...(payload.routingBroadcastUnavailable ? { routingBroadcastUnavailable: true } : {}) } };
    const result = await project(input);
    if (!result || result.roomId !== input.roomId || result.senderKind !== input.senderKind || result.senderId !== input.senderId || result.senderAlias !== input.senderAlias || result.role !== input.role || result.kind !== input.kind || result.content !== input.content || result.clientMsgId !== clientMsgId || result.meta?.origin !== "external_webhook" || result.meta?.originBotId !== botId || result.meta?.eventId !== eventId || result.meta?.deliveryId !== payload.deliveryId || Number(result.meta?.routingRateLimitedUntil || 0) !== Number(payload.routingRateLimitedUntil || 0) || Boolean(result.meta?.routingChainStopped) !== Boolean(payload.routingChainStopped) || Boolean(result.meta?.routingBroadcastUnavailable) !== Boolean(payload.routingBroadcastUnavailable)) throw new Error("External event projection conflict");
    verify();
    if (!previouslyProjected) markProjected(botId, eventId);
    return { projected: true, deduplicated: previouslyProjected };
  }
  return { verify, transaction, createIdentity, setEnabled, publicStatus, listIdentities, setAgentGrant, reserveRequest, findRequest, findOwnerRequestByBot, issueEnrollment, bindEnrollment, canEnroll, authenticate, startChallenge, completeChallenge, dueChallenges, privateBinding, revoke, setMember, member, startHumanChain, reserveDelivery, transitionDelivery, getDelivery, getRatePolicy, setRatePolicy, recordEvent, eventStatus, pendingEvents, pendingRoutes, claimRoute, routeAuthorityState, finishRoute, eventsForReconcile, projectEvent };
}
