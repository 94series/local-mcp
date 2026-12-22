import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { validateSignatureHeader, validateWebhookUrl } from "./external-transport.js";
import { parseMessageMentions } from "../rooms/triggers.js";
import { normalizeRoomAlias } from "../rooms/db.js";
import { BOT_ALLOWED_SCOPES, BOT_LIFECYCLE_TOOLS } from "./scopes.js";
import { DIRECT_MEMBER_ID, directRoomId, isDirectInboxTarget, isDirectRoomId } from "./direct-inbox.js";

// Private external-bot authority shared by enrollment and reference delivery.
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
    CREATE TABLE IF NOT EXISTS ext_bot_create_fingerprints (
      bot_id TEXT PRIMARY KEY, config_hash TEXT NOT NULL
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
    CREATE TABLE IF NOT EXISTS ext_bot_inbox (
      bot_id TEXT NOT NULL, delivery_id TEXT NOT NULL, room_id TEXT NOT NULL, member_id TEXT NOT NULL,
      content_hash TEXT NOT NULL, content_sealed TEXT NOT NULL, state TEXT NOT NULL,
      identity_revision INTEGER NOT NULL, member_revision INTEGER NOT NULL, callback_hash TEXT NOT NULL,
      claim_key_hash TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      PRIMARY KEY(bot_id, delivery_id)
    );
    CREATE TABLE IF NOT EXISTS ext_bot_wake_attempts (
      id INTEGER PRIMARY KEY AUTOINCREMENT, bot_id TEXT NOT NULL, delivery_id TEXT NOT NULL,
      transport TEXT NOT NULL, status TEXT NOT NULL, error TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS ext_bot_wake_settings (
      bot_id TEXT PRIMARY KEY, settings_sealed TEXT NOT NULL, signal_hash TEXT NOT NULL DEFAULT '', updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS ext_bot_permissions (
      bot_id TEXT PRIMARY KEY, scopes_json TEXT NOT NULL, heartbeat_at INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS ext_bot_inbox_replies (
      bot_id TEXT NOT NULL, delivery_id TEXT NOT NULL, content_hash TEXT NOT NULL,
      content_sealed TEXT NOT NULL, final_state TEXT NOT NULL, projected INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(bot_id,delivery_id)
    );
    CREATE TABLE IF NOT EXISTS ext_bot_rate_policy (
      id INTEGER PRIMARY KEY CHECK (id=1), bot_messages INTEGER NOT NULL DEFAULT 60,
      room_messages INTEGER NOT NULL DEFAULT 240, bot_chains INTEGER NOT NULL DEFAULT 20,
      room_chains INTEGER NOT NULL DEFAULT 120
    );
    INSERT OR IGNORE INTO ext_bot_rate_policy (id) VALUES (1);
  `);
  if (!db.prepare("PRAGMA table_info(ext_bot_inbox)").all().some((column) => column.name === "claim_key_hash")) db.exec("ALTER TABLE ext_bot_inbox ADD COLUMN claim_key_hash TEXT NOT NULL DEFAULT ''");
  if (!db.prepare("PRAGMA table_info(ext_bot_binding)").all().some((column) => column.name === "wake_secret_sealed")) db.exec("ALTER TABLE ext_bot_binding ADD COLUMN wake_secret_sealed TEXT NOT NULL DEFAULT ''");
  if (!db.prepare("PRAGMA table_info(ext_bot_wake_attempts)").all().some((column) => column.name === "error")) db.exec("ALTER TABLE ext_bot_wake_attempts ADD COLUMN error TEXT NOT NULL DEFAULT ''");
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_ext_bot_claim_key ON ext_bot_inbox(bot_id,claim_key_hash) WHERE claim_key_hash != ''");
  verify();
  let boundUiDb = null;
  function bindRoomDb(uiDb) {
    if (!uiDb) return false;
    boundUiDb = uiDb;
    if (uiDb.dbPath && uiDb.dbPath !== ":memory:" && typeof privateStore.attachRoomDb === "function") {
      return privateStore.attachRoomDb(uiDb.dbPath);
    }
    return false;
  }
  function transaction(fn) {
    verify();
    db.exec("BEGIN IMMEDIATE");
    try { verify(); const result = fn(); verify(); db.exec("COMMIT"); return result; }
    catch (error) { try { db.exec("ROLLBACK"); } catch {} throw error; }
  }
  function readTransaction(fn) {
    verify();
    db.exec("BEGIN");
    try { verify(); const result = fn(); verify(); db.exec("COMMIT"); return result; }
    catch (error) { try { db.exec("ROLLBACK"); } catch {} throw error; }
  }
  const digest = (value) => createHash("sha256").update(value, "utf8").digest("hex");
  const sameDigest = (a, b) => /^[a-f0-9]{64}$/.test(String(a)) && /^[a-f0-9]{64}$/.test(String(b)) && timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
  const validBotId = (value) => typeof value === "string" && /^[a-zA-Z0-9_-]{1,100}$/.test(value);
  const replyClientMsgId = (botId, deliveryId) => `external_${digest(JSON.stringify([botId, deliveryId])).slice(0, 48)}`;
  function attachedRowToMessage(row) {
    if (!row) return null;
    let meta = {};
    try { meta = JSON.parse(row.meta_json || "{}"); } catch {}
    let mentions = [];
    try { mentions = JSON.parse(row.mentions_json || "[]"); } catch {}
    let telemetry = {};
    try { telemetry = JSON.parse(row.telemetry_json || "{}"); } catch {}
    return {
      roomId: row.room_id, seq: Number(row.seq), msgId: row.msg_id, parentSeq: Number(row.parent_seq) || 0,
      anchorUri: row.anchor_uri, senderKind: row.sender_kind || "human", senderId: row.sender_id || "",
      senderAlias: row.sender_alias || "", senderDeviceId: row.sender_device_id || "",
      senderEngine: row.sender_engine || "", senderSessionKey: row.sender_session_key || "",
      role: row.role || "user", kind: row.kind || "chat", content: row.content || "",
      summary: row.summary || "", mentions, chainId: row.chain_id || "", chainStep: Number(row.chain_step) || 0,
      taskId: row.task_id || "", status: row.status || "ok", telemetry, meta,
      ...(row.client_msg_id ? { clientMsgId: row.client_msg_id } : {}), createdAt: row.created_at,
    };
  }
  function roomMemberExists({ botId, roomId, memberId }, isCurrentMember = null) {
    if (isDirectInboxTarget({ botId, roomId, memberId })) {
      return Boolean(db.prepare("SELECT 1 FROM ext_bot_room_members WHERE room_id=? AND bot_id=? AND member_id=? AND enabled=1").get(roomId, botId, memberId));
    }
    if (privateStore.isRoomDbAttached?.()) {
      const room = db.prepare("SELECT id FROM ui_db.collab_rooms WHERE id=?").get(roomId);
      if (!room) return false;
      return Boolean(db.prepare("SELECT id FROM ui_db.collab_room_members WHERE id=? AND room_id=? AND bot_id=? AND engine='external'").get(memberId, roomId, botId));
    }
    if (typeof isCurrentMember === "function") return Boolean(isCurrentMember({ botId, roomId, memberId }));
    if (boundUiDb?.rooms) {
      return Boolean(boundUiDb.rooms.getRoom(roomId) && boundUiDb.rooms.listMembers(roomId).some((item) => item.id === memberId && item.botId === botId && item.engine === "external"));
    }
    return true;
  }
  function createIdentity({ botId, name, ownerId, homeDeviceId, type = "external_webhook" }) {
    if (!validBotId(botId) || !String(name || "").trim() || String(name).length > 100 || !ownerId || !homeDeviceId || !["external_bot", "external_webhook"].includes(type)) throw new Error("Invalid external bot identity");
    const profile = JSON.stringify({ botId, type, name: String(name).trim(), ownerId: String(ownerId), homeDeviceId: String(homeDeviceId) });
    return transaction(() => db.prepare("INSERT INTO ext_bot_identity (bot_id,profile_json,enabled) VALUES (?,?,1)").run(botId, profile).changes === 1);
  }
  function setEnabled(botId, enabled) {
    if (!validBotId(botId) || typeof enabled !== "boolean") throw new Error("Invalid external bot identity");
    return transaction(() => db.prepare("UPDATE ext_bot_identity SET revision=revision+CASE WHEN enabled!=? THEN 1 ELSE 0 END,enabled=? WHERE bot_id=?").run(enabled ? 1 : 0, enabled ? 1 : 0, botId).changes === 1);
  }
  function publicStatus(botId) {
    verify();
    const row = db.prepare("SELECT i.profile_json,i.enabled,b.state,b.callback_hash,p.heartbeat_at FROM ext_bot_identity i LEFT JOIN ext_bot_binding b ON b.bot_id=i.bot_id LEFT JOIN ext_bot_permissions p ON p.bot_id=i.bot_id WHERE i.bot_id=?").get(botId);
    if (!row) return null;
    const status = !row.enabled ? "disabled" : row.state === "active" && !sameDigest(row.callback_hash, row.callback_hash) ? "unknown" : (row.state || "pending_enroll");
    const online = status === "active" && Boolean(row.heartbeat_at) && now() - row.heartbeat_at <= 120000 && now() >= row.heartbeat_at;
    return { ...JSON.parse(row.profile_json), enabled: Boolean(row.enabled), status, online };
  }
  function listIdentities() {
    verify();
    return db.prepare("SELECT i.profile_json,i.enabled,b.state,b.callback_hash,p.heartbeat_at FROM ext_bot_identity i LEFT JOIN ext_bot_binding b ON b.bot_id=i.bot_id LEFT JOIN ext_bot_permissions p ON p.bot_id=i.bot_id ORDER BY i.bot_id").all().map((row) => {
      const status = !row.enabled ? "disabled" : row.state === "active" && !sameDigest(row.callback_hash, row.callback_hash) ? "unknown" : (row.state || "pending_enroll");
      const online = status === "active" && Boolean(row.heartbeat_at) && now() - row.heartbeat_at <= 120000 && now() >= row.heartbeat_at;
      return { ...JSON.parse(row.profile_json), enabled: Boolean(row.enabled), status, online };
    });
  }
  function latestInboxStates() {
    verify();
    const map = new Map();
    for (const row of db.prepare("SELECT bot_id,state,updated_at FROM ext_bot_inbox ORDER BY updated_at DESC,rowid DESC").all()) {
      if (!map.has(row.bot_id)) map.set(row.bot_id, { state: row.state, updatedAt: row.updated_at });
    }
    return map;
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
  function reserveCreationFingerprint(botId, configHash) {
    if (!validBotId(botId) || !/^[a-f0-9]{64}$/.test(String(configHash || ""))) throw new Error("Invalid external bot configuration");
    return transaction(() => {
      const previous = db.prepare("SELECT config_hash FROM ext_bot_create_fingerprints WHERE bot_id=?").get(botId);
      if (previous && !sameDigest(previous.config_hash, configHash)) throw new Error("External request id conflict");
      if (!previous) db.prepare("INSERT INTO ext_bot_create_fingerprints (bot_id,config_hash) VALUES (?,?)").run(botId, configHash);
      return true;
    });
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
        ON CONFLICT(bot_id) DO UPDATE SET state='pending_enroll',agent_id='',url_sealed='',url_hash='',secret_sealed='',signature_header='',wake_secret_sealed='',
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
    const callbackToken = `lmb_${randomBytes(32).toString("base64url")}`;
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
  function enrollmentPhase(botId) {
    verify();
    const row = db.prepare("SELECT state FROM ext_bot_binding WHERE bot_id=?").get(botId);
    return row?.state || "";
  }
  function bindSimpleEnrollment(botId, token) {
    if (!validBotId(botId) || typeof token !== "string" || !/^[A-Za-z0-9_-]{40,100}$/.test(token)) throw new Error("Invalid external registration");
    const callbackToken = `lmb_${randomBytes(32).toString("base64url")}`;
    return transaction(() => {
      const row = db.prepare("SELECT i.enabled,i.profile_json,b.state,b.enroll_hash,b.enroll_expires FROM ext_bot_identity i JOIN ext_bot_binding b ON b.bot_id=i.bot_id WHERE i.bot_id=?").get(botId);
      let profile;
      try { profile = JSON.parse(row?.profile_json || "{}"); } catch { profile = null; }
      if (!row?.enabled || profile?.type !== "external_bot" || row.state !== "pending_enroll" || row.enroll_expires <= now() || !sameDigest(row.enroll_hash, digest(token))) throw new Error("Enrollment is invalid or expired");
      db.prepare("UPDATE ext_bot_binding SET state='active',enroll_hash='',enroll_expires=0,callback_hash=?,updated_at=? WHERE bot_id=?").run(digest(callbackToken), now(), botId);
      return { callbackToken };
    });
  }
  function authenticate(botId, credential) {
    verify();
    if (!validBotId(botId) || typeof credential !== "string" || !/^[A-Za-z0-9_-]{40,100}$/.test(credential)) return false;
    const row = db.prepare("SELECT i.enabled,b.state,b.callback_hash FROM ext_bot_identity i JOIN ext_bot_binding b ON b.bot_id=i.bot_id WHERE i.bot_id=?").get(botId);
    return Boolean(row?.enabled && row.state === "active" && sameDigest(row.callback_hash, digest(credential)));
  }
  const availableBotScopes = BOT_ALLOWED_SCOPES;
  function botScopes(botId) {
    const row = db.prepare("SELECT scopes_json FROM ext_bot_permissions WHERE bot_id=?").get(botId);
    if (!row) return [...BOT_LIFECYCLE_TOOLS];
    const scopes = JSON.parse(row.scopes_json);
    if (!Array.isArray(scopes) || scopes.some((scope) => !availableBotScopes.includes(scope))) throw new Error("Invalid bot scopes");
    return scopes;
  }
  function setBotScopes(botId, scopes) {
    if (!validBotId(botId) || !Array.isArray(scopes) || scopes.length > availableBotScopes.length || new Set(scopes).size !== scopes.length || scopes.some((scope) => !availableBotScopes.includes(scope))) throw new Error("Invalid bot scopes");
    return transaction(() => {
      if (!db.prepare("SELECT enabled FROM ext_bot_identity WHERE bot_id=?").get(botId)?.enabled) throw new Error("External bot is unavailable");
      db.prepare("INSERT INTO ext_bot_permissions (bot_id,scopes_json) VALUES (?,?) ON CONFLICT(bot_id) DO UPDATE SET scopes_json=excluded.scopes_json").run(botId, JSON.stringify(scopes));
      return true;
    });
  }
  function getBotScopes(botId) {
    verify();
    if (!db.prepare("SELECT bot_id FROM ext_bot_identity WHERE bot_id=?").get(botId)) throw new Error("External bot is unavailable");
    return botScopes(botId);
  }
  function resolveBotToken(token) {
    verify();
    if (typeof token !== "string" || !/^lmb_[A-Za-z0-9_-]{43}$/.test(token)) return null;
    const tokenHash = digest(token);
    const row = db.prepare("SELECT i.bot_id,i.profile_json,b.callback_hash FROM ext_bot_identity i JOIN ext_bot_binding b ON b.bot_id=i.bot_id WHERE i.enabled=1 AND b.state='active' AND b.callback_hash=?").get(tokenHash);
    let profile;
    try { profile = JSON.parse(row?.profile_json || "{}"); } catch { profile = null; }
    if (!row || profile?.type !== "external_bot" || !sameDigest(row.callback_hash, tokenHash)) return null;
    return { botId: row.bot_id, credentialHash: tokenHash, scopes: botScopes(row.bot_id) };
  }
  function authorizedHash(botId, credentialHash, scope) {
    const row = db.prepare("SELECT i.enabled,i.profile_json,b.state,b.callback_hash FROM ext_bot_identity i JOIN ext_bot_binding b ON b.bot_id=i.bot_id WHERE i.bot_id=?").get(botId);
    let profile;
    try { profile = JSON.parse(row?.profile_json || "{}"); } catch { profile = null; }
    return Boolean(row?.enabled && profile?.type === "external_bot" && row.state === "active" && sameDigest(row.callback_hash, credentialHash) && botScopes(botId).includes(scope));
  }
  function isScopeAuthorized(botId, credentialHash, scope) {
    verify();
    return authorizedHash(botId, credentialHash, scope);
  }
  function heartbeatBot(botId, credentialHash, deliveryId = "", isCurrentMember = null) {
    return transaction(() => {
      if (!authorizedHash(botId, credentialHash, "bot_heartbeat")) throw new Error("Bot heartbeat is not authorized");
      if (deliveryId) {
        const row = db.prepare("SELECT * FROM ext_bot_inbox WHERE bot_id=? AND delivery_id=?").get(botId, deliveryId);
        if (!row || !inboxAuthority(row) || !authorizedHash(botId, credentialHash, "bot_inbox_claim") || !roomMemberExists({ botId, roomId: row.room_id, memberId: row.member_id }, isCurrentMember) || !["claimed", "running"].includes(row.state)) throw new Error("Inbox heartbeat is not authorized");
        db.prepare("UPDATE ext_bot_inbox SET state='running',updated_at=? WHERE bot_id=? AND delivery_id=? AND state='claimed'").run(now(), botId, deliveryId);
      }
      const time = now();
      db.prepare("INSERT INTO ext_bot_permissions (bot_id,scopes_json,heartbeat_at) VALUES (?,?,?) ON CONFLICT(bot_id) DO UPDATE SET heartbeat_at=excluded.heartbeat_at").run(botId, JSON.stringify(BOT_LIFECYCLE_TOOLS), time);
      return { ok: true, heartbeatAt: time };
    });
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
      const changed = db.prepare(`UPDATE ext_bot_binding SET state='revoked',url_sealed='',url_hash='',secret_sealed='',signature_header='',wake_secret_sealed='',
        enroll_hash='',enroll_expires=0,callback_hash='',challenge_hash='',challenge_delivery='',challenge_expires=0,updated_at=? WHERE bot_id=?`).run(now(), botId).changes;
      db.prepare("UPDATE ext_bot_room_members SET revision=revision+CASE WHEN enabled=1 THEN 1 ELSE 0 END,enabled=0,updated_at=? WHERE bot_id=?").run(now(), botId);
      db.prepare("UPDATE ext_bot_wake_settings SET signal_hash='',updated_at=? WHERE bot_id=?").run(now(), botId);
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
  function ensureDirectMember(botId) {
    if (!validBotId(botId)) throw new Error("Invalid external bot identity");
    const roomId = directRoomId(botId);
    const existing = member(roomId, botId);
    if (existing?.member_id === DIRECT_MEMBER_ID) return { roomId, memberId: DIRECT_MEMBER_ID };
    setMember({ roomId, botId, memberId: DIRECT_MEMBER_ID, alias: "direct", enabled: true });
    return { roomId, memberId: DIRECT_MEMBER_ID };
  }
  function ensureSigningSecret(botId) {
    if (!validBotId(botId)) throw new Error("Invalid external bot identity");
    return transaction(() => {
      const row = db.prepare("SELECT wake_secret_sealed FROM ext_bot_binding WHERE bot_id=?").get(botId);
      if (!row) throw new Error("External bot not found");
      if (row.wake_secret_sealed) {
        const existing = privateStore.unseal(row.wake_secret_sealed);
        if (typeof existing === "string" && existing.length >= 32) return existing;
      }
      const secret = randomBytes(32).toString("base64url");
      const sealed = privateStore.seal(secret);
      if (!sealed || sealed === secret) throw new Error("Private signing secret sealing failed");
      db.prepare("UPDATE ext_bot_binding SET wake_secret_sealed=?, updated_at=? WHERE bot_id=?").run(sealed, now(), botId);
      return secret;
    });
  }
  function wakeSigningSecret(botId) {
    verify();
    const row = db.prepare("SELECT wake_secret_sealed FROM ext_bot_binding WHERE bot_id=?").get(botId);
    if (!row?.wake_secret_sealed) return null;
    const secret = privateStore.unseal(row.wake_secret_sealed);
    if (typeof secret !== "string" || secret.length < 32) return null;
    return { secret, signatureHeader: "x-localmcp-signature-256" };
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
  function inboxAuthority(row) {
    const current = db.prepare(`SELECT i.enabled,i.revision,i.profile_json,b.state,b.callback_hash,m.enabled AS member_enabled,
      m.member_id,m.revision AS member_revision FROM ext_bot_identity i
      JOIN ext_bot_binding b ON b.bot_id=i.bot_id
      JOIN ext_bot_room_members m ON m.bot_id=i.bot_id AND m.room_id=? WHERE i.bot_id=?`).get(row.room_id, row.bot_id);
    let profile;
    try { profile = JSON.parse(current?.profile_json || "{}"); } catch { profile = null; }
    return Boolean(current?.enabled && profile?.type === "external_bot" && current.state === "active" && current.member_enabled &&
      current.member_id === row.member_id && current.revision === row.identity_revision &&
      current.member_revision === row.member_revision && sameDigest(current.callback_hash, row.callback_hash));
  }
  function validateWakeSettings(transports) {
    if (!Array.isArray(transports) || transports.length < 1 || transports.length > 3) throw new Error("Invalid wake settings");
    const seen = new Set();
    const clean = transports.map((item) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("Invalid wake transport");
      const type = String(item?.type || "");
      if (!["webhook", "email", "signal_poll"].includes(type) || seen.has(type)) throw new Error("Invalid wake transport");
      const allowed = type === "webhook" ? ["type", "url", "bearer"] : type === "email" ? ["type", "address", "format"] : ["type"];
      if (Object.keys(item).some((key) => !allowed.includes(key))) throw new Error("Invalid wake transport");
      seen.add(type);
      if (type === "webhook") {
        const url = validateWebhookUrl(item.url).toString();
        if (item.bearer === undefined || item.bearer === null || item.bearer === "") return { type, url, bearer: "" };
        if (typeof item.bearer !== "string" || item.bearer.length > 4096 || /[\x00-\x1f\x7f]/.test(item.bearer)) throw new Error("Invalid webhook credential");
        const bearer = item.bearer.trim().replace(/^(?:authorization:\s*)?bearer\s+/i, "").trim();
        if (!bearer) return { type, url, bearer: "" };
        if (!/^[\x21-\x7e]+$/.test(bearer)) throw new Error("Invalid webhook credential");
        return { type, url, bearer };
      }
      if (type === "email") {
        const address = String(item.address || "").trim();
        if (address.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) throw new Error("Invalid wake email");
        if (item.format !== undefined && item.format !== "id" && item.format !== "json") throw new Error("Invalid wake email format");
        return item.format === "json" ? { type, address, format: "json" } : { type, address };
      }
      return { type };
    });
    return clean;
  }
  function setWakeSettings(botId, transports) {
    if (!validBotId(botId)) throw new Error("Invalid wake settings");
    const clean = validateWakeSettings(transports);
    const seen = new Set(clean.map((item) => item.type));
    const plaintext = JSON.stringify(clean);
    const sealed = privateStore.seal(plaintext);
    if (!sealed || sealed === plaintext) throw new Error("Private wake settings sealing failed");
    const signal = seen.has("signal_poll") ? randomBytes(32).toString("base64url") : "";
    return transaction(() => {
      if (!db.prepare("SELECT enabled FROM ext_bot_identity WHERE bot_id=?").get(botId)?.enabled) throw new Error("External bot is unavailable");
      db.prepare(`INSERT INTO ext_bot_wake_settings (bot_id,settings_sealed,signal_hash,updated_at) VALUES (?,?,?,?)
        ON CONFLICT(bot_id) DO UPDATE SET settings_sealed=excluded.settings_sealed,signal_hash=excluded.signal_hash,updated_at=excluded.updated_at`)
        .run(botId, sealed, signal ? digest(signal) : "", now());
      return { signal };
    });
  }
  function wakeSettings(botId) {
    verify();
    const row = db.prepare("SELECT s.settings_sealed FROM ext_bot_wake_settings s JOIN ext_bot_identity i ON i.bot_id=s.bot_id WHERE s.bot_id=? AND i.enabled=1").get(botId);
    if (!row) return [];
    const settings = JSON.parse(privateStore.unseal(row.settings_sealed));
    if (!Array.isArray(settings)) throw new Error("Invalid private wake settings");
    return settings;
  }
  function countSignal(token, isCurrentMember = null) {
    if (typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token)) { verify(); return null; }
    return readTransaction(() => {
      const row = db.prepare("SELECT s.bot_id,s.signal_hash FROM ext_bot_wake_settings s JOIN ext_bot_identity i ON i.bot_id=s.bot_id WHERE s.signal_hash=? AND i.enabled=1").get(digest(token));
      if (!row || !sameDigest(row.signal_hash, digest(token))) return null;
      return db.prepare("SELECT * FROM ext_bot_inbox WHERE bot_id=? AND state IN ('queued','waking')").all(row.bot_id)
        .filter((item) => inboxAuthority(item) && roomMemberExists({ botId: row.bot_id, roomId: item.room_id, memberId: item.member_id }, isCurrentMember)).length;
    });
  }
  function queueInbox({ botId, deliveryId, roomId, memberId, content }) {
    if (!validBotId(botId) || !/^[a-zA-Z0-9_-]{1,128}$/.test(String(deliveryId || "")) ||
        !/^[a-zA-Z0-9_-]{1,128}$/.test(String(roomId || "")) || !/^[a-zA-Z0-9_-]{1,128}$/.test(String(memberId || "")) ||
        typeof content !== "string" || !content.trim() || content.length > 64000) throw new Error("Invalid inbox delivery");
    const contentHash = digest(content);
    const sealed = privateStore.seal(content);
    if (!sealed || sealed === content) throw new Error("Private delivery sealing failed");
    return transaction(() => {
      const existing = db.prepare("SELECT * FROM ext_bot_inbox WHERE bot_id=? AND delivery_id=?").get(botId, deliveryId);
      if (existing) {
        if (existing.room_id !== roomId || existing.member_id !== memberId || existing.content_hash !== contentHash) throw new Error("Inbox delivery id conflict");
        if (!inboxAuthority(existing)) throw new Error("Inbox delivery is not authorized");
        return { inserted: false, state: existing.state, deliveryId };
      }
      const current = db.prepare(`SELECT i.enabled,i.revision,i.profile_json,b.state,b.callback_hash,m.member_id,m.revision AS member_revision
        FROM ext_bot_identity i JOIN ext_bot_binding b ON b.bot_id=i.bot_id
        JOIN ext_bot_room_members m ON m.bot_id=i.bot_id AND m.room_id=? AND m.enabled=1 WHERE i.bot_id=?`).get(roomId, botId);
      let profile;
      try { profile = JSON.parse(current?.profile_json || "{}"); } catch { profile = null; }
      if (!current?.enabled || profile?.type !== "external_bot" || current.state !== "active" || current.member_id !== memberId || !sameDigest(current.callback_hash, current.callback_hash)) throw new Error("Inbox delivery is not authorized");
      const time = now();
      db.prepare(`INSERT INTO ext_bot_inbox (bot_id,delivery_id,room_id,member_id,content_hash,content_sealed,state,identity_revision,member_revision,callback_hash,created_at,updated_at)
        VALUES (?,?,?,?,?,?,'queued',?,?,?,?,?)`).run(botId, deliveryId, roomId, memberId, contentHash, sealed, current.revision, current.member_revision, current.callback_hash, time, time);
      return { inserted: true, state: "queued", deliveryId };
    });
  }
  function beginInboxWake(botId, deliveryId, transport) {
    if (!["webhook", "email", "signal_poll"].includes(transport)) throw new Error("Invalid wake transport");
    return transaction(() => {
      const row = db.prepare("SELECT * FROM ext_bot_inbox WHERE bot_id=? AND delivery_id=?").get(botId, deliveryId);
      if (!row || !inboxAuthority(row)) throw new Error("Inbox delivery is not authorized");
      if (!["queued", "waking"].includes(row.state)) return null;
      const time = now();
      db.prepare("UPDATE ext_bot_inbox SET state='waking',updated_at=? WHERE bot_id=? AND delivery_id=?").run(time, botId, deliveryId);
      const result = db.prepare("INSERT INTO ext_bot_wake_attempts (bot_id,delivery_id,transport,status,created_at,updated_at) VALUES (?,?,?,'started',?,?)").run(botId, deliveryId, transport, time, time);
      return Number(result.lastInsertRowid);
    });
  }
  function finishInboxWake(botId, deliveryId, attemptId, ok, errorMessage = "") {
    if (!Number.isSafeInteger(attemptId) || attemptId < 1 || typeof ok !== "boolean") throw new Error("Invalid wake result");
    const sanitizedError = ok ? "" : String(errorMessage || "")
      .replace(/authorization\s*:\s*[^\r\n]+/gi, "authorization: [redacted]")
      .replace(/\bbearer\s+[^\s,;]+/gi, "bearer [redacted]")
      .replace(/\bt=\d+,v1=[a-f0-9]+/gi, "t=[redacted],v1=[redacted]")
      .replace(/[\x00-\x1f\x7f]+/g, " ")
      .trim()
      .slice(0, 500);
    return transaction(() => {
      const row = db.prepare("SELECT * FROM ext_bot_inbox WHERE bot_id=? AND delivery_id=?").get(botId, deliveryId);
      if (!row) throw new Error("Inbox delivery is not available");
      const attempt = db.prepare("SELECT transport FROM ext_bot_wake_attempts WHERE id=? AND bot_id=? AND delivery_id=? AND status='started'").get(attemptId, botId, deliveryId);
      if (!attempt) return false;
      const status = !ok ? "failed" : attempt.transport === "signal_poll" ? "available" : "delivered";
      return db.prepare("UPDATE ext_bot_wake_attempts SET status=?,error=?,updated_at=? WHERE id=? AND bot_id=? AND delivery_id=? AND status='started'")
        .run(status, sanitizedError, now(), attemptId, botId, deliveryId).changes === 1;
    });
  }
  function requeueInboxWake(botId, deliveryId) {
    return transaction(() => {
      const row = db.prepare("SELECT * FROM ext_bot_inbox WHERE bot_id=? AND delivery_id=?").get(botId, deliveryId);
      if (!row || !inboxAuthority(row)) throw new Error("Inbox delivery is not authorized");
      if (row.state === "waking") {
        db.prepare("UPDATE ext_bot_inbox SET state='queued',updated_at=? WHERE bot_id=? AND delivery_id=? AND state='waking'").run(now(), botId, deliveryId);
        return "queued";
      }
      return row.state;
    });
  }
  function dueInboxWakes(isCurrentMember = null, retryAfterMs = 60000) {
    return readTransaction(() => {
      const cutoff = now() - Math.max(30000, Number(retryAfterMs) || 60000);
      const rows = db.prepare(`SELECT i.* FROM ext_bot_inbox i
        WHERE i.updated_at<=? AND (i.state='queued' OR (i.state='waking' AND
          COALESCE((SELECT a.status FROM ext_bot_wake_attempts a WHERE a.bot_id=i.bot_id AND a.delivery_id=i.delivery_id ORDER BY a.id DESC LIMIT 1),'started') IN ('started','failed')))
        ORDER BY i.updated_at`).iterate(cutoff);
      const deliveries = [];
      for (const row of rows) {
        if (!inboxAuthority(row) || !roomMemberExists({ botId: row.bot_id, roomId: row.room_id, memberId: row.member_id }, isCurrentMember)) continue;
        const content = privateStore.unseal(row.content_sealed);
        if (digest(content) !== row.content_hash) throw new Error("Inbox delivery integrity failure");
        deliveries.push({ botId: row.bot_id, deliveryId: row.delivery_id, roomId: row.room_id, memberId: row.member_id, content });
        if (deliveries.length >= 20) break;
      }
      return deliveries;
    });
  }
  function claimInboxHash(botId, credentialHash, deliveryId = "", isCurrentMember = null, claimId = "") {
    if (claimId && !/^[a-zA-Z0-9_-]{1,128}$/.test(claimId)) throw new Error("Invalid claim id");
    return transaction(() => {
      if (!authorizedHash(botId, credentialHash, "bot_inbox_claim")) throw new Error("Inbox claim is not authorized");
      const valid = (candidate) => inboxAuthority(candidate) && roomMemberExists({ botId, roomId: candidate.room_id, memberId: candidate.member_id }, isCurrentMember);
      const claimHash = claimId ? digest(claimId) : "";
      const prior = claimHash ? db.prepare("SELECT * FROM ext_bot_inbox WHERE bot_id=? AND claim_key_hash=?").get(botId, claimHash) : null;
      if (prior) {
        if (deliveryId && prior.delivery_id !== deliveryId) throw new Error("Claim id conflict");
        if (!valid(prior)) throw new Error("Inbox claim is not authorized");
        if (!["claimed", "running"].includes(prior.state)) return null;
        const content = privateStore.unseal(prior.content_sealed);
        if (digest(content) !== prior.content_hash) throw new Error("Inbox delivery integrity failure");
        return { deliveryId: prior.delivery_id, roomId: prior.room_id, content, deduplicated: true };
      }
      const row = deliveryId ? db.prepare("SELECT * FROM ext_bot_inbox WHERE bot_id=? AND delivery_id=?").get(botId, deliveryId) :
        db.prepare("SELECT * FROM ext_bot_inbox WHERE bot_id=? AND state IN ('queued','waking') ORDER BY created_at,delivery_id").all(botId).find(valid);
      if (!row && !deliveryId) return null;
      if (!row || !valid(row)) throw new Error("Inbox claim is not authorized");
      if (!["queued", "waking"].includes(row.state)) return null;
      const content = privateStore.unseal(row.content_sealed);
      if (digest(content) !== row.content_hash) throw new Error("Inbox delivery integrity failure");
      const changed = db.prepare("UPDATE ext_bot_inbox SET state='claimed',claim_key_hash=?,updated_at=? WHERE bot_id=? AND delivery_id=? AND state IN ('queued','waking')").run(claimHash, now(), botId, row.delivery_id).changes;
      return changed ? { deliveryId: row.delivery_id, roomId: row.room_id, content } : null;
    });
  }
  function claimInbox(botId, credential, deliveryId) { return claimInboxHash(botId, digest(String(credential || "")), deliveryId); }
  function advanceInboxHash(botId, credentialHash, deliveryId, from, to) {
    const transitions = { claimed: ["running", "failed"], running: ["done", "failed"] };
    if (!transitions[from]?.includes(to)) throw new Error("Invalid inbox transition");
    return transaction(() => {
      const row = db.prepare("SELECT * FROM ext_bot_inbox WHERE bot_id=? AND delivery_id=?").get(botId, deliveryId);
      if (!row || !inboxAuthority(row) || !authorizedHash(botId, credentialHash, "bot_reply")) throw new Error("Inbox transition is not authorized");
      return db.prepare("UPDATE ext_bot_inbox SET state=?,updated_at=? WHERE bot_id=? AND delivery_id=? AND state=?").run(to, now(), botId, deliveryId, from).changes === 1;
    });
  }
  function advanceInbox(botId, credential, deliveryId, from, to) { return advanceInboxHash(botId, digest(String(credential || "")), deliveryId, from, to); }
  function prepareInboxReply(botId, credentialHash, deliveryId, content, finalState, isCurrentMember = null) {
    if (typeof content !== "string" || !content.trim() || content.length > 64000 || !["done", "failed"].includes(finalState)) throw new Error("Invalid inbox reply");
    const hash = digest(content);
    const sealed = privateStore.seal(content);
    if (!sealed || sealed === content) throw new Error("Private reply sealing failed");
    return transaction(() => {
      const row = db.prepare("SELECT * FROM ext_bot_inbox WHERE bot_id=? AND delivery_id=?").get(botId, deliveryId);
      if (!row || !inboxAuthority(row) || !authorizedHash(botId, credentialHash, "bot_reply") || !roomMemberExists({ botId, roomId: row.room_id, memberId: row.member_id }, isCurrentMember)) throw new Error("Inbox reply is not authorized");
      const previous = db.prepare("SELECT * FROM ext_bot_inbox_replies WHERE bot_id=? AND delivery_id=?").get(botId, deliveryId);
      if (previous) {
        if (previous.content_hash !== hash || previous.final_state !== finalState) throw new Error("Inbox reply conflict");
        let alreadyProjected = Boolean(previous.projected);
        if (!alreadyProjected && privateStore.isRoomDbAttached?.() && !isDirectRoomId(row.room_id, botId)) {
          const clientMsgId = replyClientMsgId(botId, deliveryId);
          alreadyProjected = Boolean(
            db.prepare("SELECT 1 FROM ui_db.collab_room_messages WHERE room_id=? AND client_msg_id=?").get(row.room_id, clientMsgId) ||
            db.prepare("SELECT 1 FROM ui_db.collab_room_message_tombstones WHERE room_id=? AND client_msg_id=?").get(row.room_id, clientMsgId)
          );
        }
        return { roomId: row.room_id, memberId: row.member_id, content: privateStore.unseal(previous.content_sealed), projected: alreadyProjected };
      }
      if (!["claimed", "running"].includes(row.state)) throw new Error("Inbox delivery is not running");
      db.prepare("UPDATE ext_bot_inbox SET state='running',updated_at=? WHERE bot_id=? AND delivery_id=? AND state='claimed'").run(now(), botId, deliveryId);
      db.prepare("INSERT INTO ext_bot_inbox_replies (bot_id,delivery_id,content_hash,content_sealed,final_state) VALUES (?,?,?,?,?)").run(botId, deliveryId, hash, sealed, finalState);
      return { roomId: row.room_id, memberId: row.member_id, content, projected: false };
    });
  }
  function projectInboxReply({ botId, credentialHash, deliveryId, clientMsgId, isCurrentMember = null, projectInMemory = null }) {
    return transaction(() => {
      const row = db.prepare("SELECT * FROM ext_bot_inbox WHERE bot_id=? AND delivery_id=?").get(botId, deliveryId);
      const reply = db.prepare("SELECT * FROM ext_bot_inbox_replies WHERE bot_id=? AND delivery_id=?").get(botId, deliveryId);
      if (!row || !reply || !inboxAuthority(row) || !authorizedHash(botId, credentialHash, "bot_reply")) throw new Error("Inbox reply is not authorized");
      if (clientMsgId !== replyClientMsgId(botId, deliveryId)) throw new Error("External bot reply projection conflict.");
      const replyContent = privateStore.unseal(reply.content_sealed);
      if (digest(replyContent) !== reply.content_hash) throw new Error("Inbox reply integrity failure");
      if (!["running", "done", "failed"].includes(row.state)) throw new Error("Inbox delivery is not running");
      if (isDirectRoomId(row.room_id, botId)) {
        if (!roomMemberExists({ botId, roomId: row.room_id, memberId: row.member_id }, isCurrentMember)) throw new Error("Inbox reply is not authorized");
        return { message: null, inserted: !reply.projected, direct: true };
      }
      if (!privateStore.isRoomDbAttached?.()) {
        if (!roomMemberExists({ botId, roomId: row.room_id, memberId: row.member_id }, isCurrentMember)) throw new Error("Inbox reply is not authorized");
        if (typeof projectInMemory !== "function") throw new Error("Bot reply projection is unavailable.");
        return projectInMemory();
      }
      const room = db.prepare("SELECT id FROM ui_db.collab_rooms WHERE id=?").get(row.room_id);
      const member = room ? db.prepare("SELECT id, alias FROM ui_db.collab_room_members WHERE id=? AND room_id=? AND bot_id=? AND engine='external'").get(row.member_id, row.room_id, botId) : null;
      if (!member) throw new Error("Inbox reply is not authorized");
      const existing = db.prepare("SELECT * FROM ui_db.collab_room_messages WHERE room_id=? AND client_msg_id=?").get(row.room_id, clientMsgId);
      if (existing) {
        let meta = {};
        try { meta = JSON.parse(existing.meta_json || "{}"); } catch {}
        if (existing.sender_id !== row.member_id || existing.content !== replyContent || meta?.originBotId !== botId || meta?.deliveryId !== deliveryId) throw new Error("External bot reply projection conflict.");
        return { message: attachedRowToMessage(existing), inserted: false };
      }
      if (db.prepare("SELECT 1 FROM ui_db.collab_room_message_tombstones WHERE room_id=? AND client_msg_id=?").get(row.room_id, clientMsgId)) {
        return { message: null, inserted: false, cleared: true };
      }
      const nextSeq = Number(db.prepare("SELECT COALESCE(MAX(seq), 0) + 1 AS next_seq FROM ui_db.collab_room_messages WHERE room_id=?").get(row.room_id)?.next_seq || 1);
      const msgId = `msg_${randomBytes(6).toString("hex")}`;
      const anchorUri = `room://${row.room_id}#seq=${nextSeq}`;
      const createdAt = new Date().toISOString();
      const summary = replyContent.replace(/\s+/g, " ").trim().slice(0, 140);
      const metaJson = JSON.stringify({ origin: "external_bot", originBotId: botId, deliveryId });
      db.prepare(`INSERT INTO ui_db.collab_room_messages (
        room_id, seq, msg_id, parent_seq, anchor_uri,
        sender_kind, sender_id, sender_alias, sender_device_id, sender_engine, sender_session_key,
        role, kind, content, summary, mentions_json,
        chain_id, chain_step, task_id, status, telemetry_json, meta_json, client_msg_id, created_at
      ) VALUES (?,?,?,0,?,'agent',?,?, '', '', '', 'assistant', 'result', ?, ?, '[]', '', 0, '', ?, '{}', ?, ?, ?)`)
        .run(row.room_id, nextSeq, msgId, anchorUri, row.member_id, member.alias, replyContent, summary, reply.final_state === "done" ? "ok" : "failed", metaJson, clientMsgId, createdAt);
      db.prepare("UPDATE ui_db.collab_rooms SET updated_at=? WHERE id=?").run(createdAt, row.room_id);
      const insertedRow = db.prepare("SELECT * FROM ui_db.collab_room_messages WHERE room_id=? AND seq=?").get(row.room_id, nextSeq);
      return { message: attachedRowToMessage(insertedRow), inserted: true };
    });
  }
  function finishInboxReply(botId, credentialHash, deliveryId, isCurrentMember = null) {
    return transaction(() => {
      const row = db.prepare("SELECT * FROM ext_bot_inbox WHERE bot_id=? AND delivery_id=?").get(botId, deliveryId);
      const reply = db.prepare("SELECT * FROM ext_bot_inbox_replies WHERE bot_id=? AND delivery_id=?").get(botId, deliveryId);
      if (!row || !reply || !inboxAuthority(row) || !authorizedHash(botId, credentialHash, "bot_reply") || !roomMemberExists({ botId, roomId: row.room_id, memberId: row.member_id }, isCurrentMember)) throw new Error("Inbox reply is not authorized");
      if (reply.projected) return true;
      if (row.state !== "running") throw new Error("Inbox delivery is not running");
      if (privateStore.isRoomDbAttached?.() && !isDirectRoomId(row.room_id, botId)) {
        const clientMsgId = replyClientMsgId(botId, deliveryId);
        const present = db.prepare("SELECT 1 FROM ui_db.collab_room_messages WHERE room_id=? AND client_msg_id=?").get(row.room_id, clientMsgId) ||
          db.prepare("SELECT 1 FROM ui_db.collab_room_message_tombstones WHERE room_id=? AND client_msg_id=?").get(row.room_id, clientMsgId);
        if (!present) throw new Error("External bot reply has not been projected");
      }
      db.prepare("UPDATE ext_bot_inbox_replies SET projected=1 WHERE bot_id=? AND delivery_id=?").run(botId, deliveryId);
      db.prepare("UPDATE ext_bot_inbox SET state=?,updated_at=? WHERE bot_id=? AND delivery_id=?").run(reply.final_state, now(), botId, deliveryId);
      return true;
    });
  }
  function pendingInboxCount(botId, isCurrentMember = null) {
    return readTransaction(() => {
      return db.prepare("SELECT * FROM ext_bot_inbox WHERE bot_id=? AND state IN ('queued','waking')").all(botId)
        .filter((row) => inboxAuthority(row) && roomMemberExists({ botId, roomId: row.room_id, memberId: row.member_id }, isCurrentMember)).length;
    });
  }
  function inboxStatus(botId, deliveryId) {
    verify();
    const row = db.prepare("SELECT room_id,member_id,state,content_sealed,content_hash,created_at,updated_at FROM ext_bot_inbox WHERE bot_id=? AND delivery_id=?").get(botId, deliveryId);
    if (!row) return null;
    const attempts = db.prepare("SELECT transport,status,error,created_at,updated_at FROM ext_bot_wake_attempts WHERE bot_id=? AND delivery_id=? ORDER BY id").all(botId, deliveryId)
      .map((item) => ({ transport: item.transport, status: item.status, created_at: item.created_at, updated_at: item.updated_at, ...(item.error ? { error: item.error } : {}) }));
    const reply = db.prepare("SELECT content_sealed,content_hash,final_state FROM ext_bot_inbox_replies WHERE bot_id=? AND delivery_id=?").get(botId, deliveryId);
    let content = "";
    try { content = privateStore.unseal(row.content_sealed); } catch { content = ""; }
    if (content && digest(content) !== row.content_hash) throw new Error("Inbox delivery integrity failure");
    let replyContent = "";
    if (reply) {
      replyContent = privateStore.unseal(reply.content_sealed);
      if (digest(replyContent) !== reply.content_hash) throw new Error("Inbox reply integrity failure");
    }
    return {
      deliveryId,
      status: row.state,
      roomId: row.room_id,
      memberId: row.member_id,
      channel: isDirectRoomId(row.room_id, botId) ? "direct" : "room",
      content,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      attempts,
      ...(reply ? { reply: replyContent, replyStatus: reply.final_state } : {}),
    };
  }
  function findInboxDelivery(deliveryId) {
    verify();
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(String(deliveryId || ""))) return null;
    const rows = db.prepare("SELECT bot_id,delivery_id,room_id,state FROM ext_bot_inbox WHERE delivery_id=? ORDER BY updated_at DESC").all(deliveryId);
    if (!rows.length) return null;
    const direct = rows.find((row) => isDirectRoomId(row.room_id, row.bot_id)) || rows[0];
    return { botId: direct.bot_id, deliveryId: direct.delivery_id, roomId: direct.room_id, status: direct.state };
  }
  function listDirectInbox(botId, { limit = 50 } = {}) {
    verify();
    if (!validBotId(botId)) throw new Error("Invalid external bot identity");
    const cap = Math.max(1, Math.min(100, Number(limit) || 50));
    const roomId = directRoomId(botId);
    return db.prepare("SELECT delivery_id,state,content_sealed,content_hash,created_at,updated_at FROM ext_bot_inbox WHERE bot_id=? AND room_id=? ORDER BY created_at,delivery_id LIMIT ?").all(botId, roomId, cap).map((row) => {
      const content = privateStore.unseal(row.content_sealed);
      if (digest(content) !== row.content_hash) throw new Error("Inbox delivery integrity failure");
      const reply = db.prepare("SELECT content_sealed,content_hash,final_state FROM ext_bot_inbox_replies WHERE bot_id=? AND delivery_id=?").get(botId, row.delivery_id);
      let replyContent = "";
      if (reply) {
        replyContent = privateStore.unseal(reply.content_sealed);
        if (digest(replyContent) !== reply.content_hash) throw new Error("Inbox reply integrity failure");
      }
      return {
        deliveryId: row.delivery_id,
        status: row.state,
        content,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        ...(reply ? { reply: replyContent, replyStatus: reply.final_state } : {}),
      };
    });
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
  return { verify, bindRoomDb, transaction, createIdentity, setEnabled, publicStatus, listIdentities, latestInboxStates, setAgentGrant, reserveRequest, reserveCreationFingerprint, findRequest, findOwnerRequestByBot, issueEnrollment, bindEnrollment, bindSimpleEnrollment, canEnroll, enrollmentPhase, authenticate, resolveBotToken, setBotScopes, getBotScopes, isScopeAuthorized, heartbeatBot, startChallenge, completeChallenge, dueChallenges, privateBinding, revoke, setMember, member, ensureDirectMember, ensureSigningSecret, wakeSigningSecret, startHumanChain, reserveDelivery, transitionDelivery, getDelivery, validateWakeSettings, setWakeSettings, wakeSettings, countSignal, queueInbox, beginInboxWake, finishInboxWake, requeueInboxWake, dueInboxWakes, claimInbox, claimInboxHash, advanceInbox, advanceInboxHash, prepareInboxReply, projectInboxReply, finishInboxReply, pendingInboxCount, inboxStatus, findInboxDelivery, listDirectInbox, getRatePolicy, setRatePolicy, recordEvent, eventStatus, pendingEvents, pendingRoutes, claimRoute, routeAuthorityState, finishRoute, eventsForReconcile, projectEvent };
}
