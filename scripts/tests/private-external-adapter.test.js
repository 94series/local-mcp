import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { createExternalBotAuthority } from "../../src/bots/external-authority.js";
import { createPrivateExternalBotAdapter } from "../../src/bots/private-external-adapter.js";

test("failed and interrupted wakes recover after restart only while membership is valid", async () => {
  const db = new DatabaseSync(":memory:");
  const store = { db, verify() {}, seal: (value) => `sealed:${Buffer.from(value).toString("base64")}`, unseal: (value) => Buffer.from(value.slice(7), "base64").toString() };
  let time = 100000;
  let member = true;
  let calls = 0;
  const authority = createExternalBotAuthority(store, { now: () => time });
  const makeAdapter = (success) => createPrivateExternalBotAdapter({ authority, config: { state: { publicMcpUrl: "https://localmcp.example/mcp" } }, getOwnerId: () => "owner", getDeviceId: () => "device", isCurrentMember: () => member, projectMessage: async () => {}, post: async () => { calls += 1; return { ok: success }; } });
  let adapter = makeAdapter(false);
  try {
    authority.createIdentity({ botId: "bot", name: "External", ownerId: "owner", homeDeviceId: "device", type: "external_bot" });
    const issued = authority.issueEnrollment("bot", { actor: "owner" });
    await adapter.enroll({ botId: "bot", enrollToken: issued.token });
    authority.setMember({ botId: "bot", roomId: "room", memberId: "member", enabled: true });
    authority.setWakeSettings("bot", [{ type: "webhook", url: "https://bot.example/wake", bearer: "bearer-value" }]);
    const item = { botId: "bot", roomId: "room", memberId: "member", deliveryId: "failed", content: "private task" };
    assert.equal((await adapter.wakeInbox(item)).status, "queued");
    authority.queueInbox({ ...item, deliveryId: "interrupted" });
    authority.beginInboxWake("bot", "interrupted", "webhook");
    adapter.close();
    adapter = makeAdapter(true);
    time += 61000;
    member = false;
    await adapter.recoverInboxWakes();
    assert.equal(calls, 1);
    member = true;
    await adapter.recoverInboxWakes();
    assert.equal(calls, 3);
    assert.deepEqual(authority.inboxStatus("bot", "failed").attempts.map((entry) => entry.status), ["failed", "delivered"]);
    assert.deepEqual(authority.inboxStatus("bot", "interrupted").attempts.map((entry) => entry.status), ["started", "delivered"]);
    time += 61000;
    await adapter.recoverInboxWakes();
    assert.equal(calls, 3);
  } finally { adapter.close(); db.close(); }
});

test("inbox wake sends only a delivery reference and falls back in configured order", async () => {
  const db = new DatabaseSync(":memory:");
  const store = { db, verify() {}, seal: (value) => `sealed:${Buffer.from(value).toString("base64")}`, unseal: (value) => Buffer.from(value.slice(7), "base64").toString() };
  const authority = createExternalBotAuthority(store);
  const calls = [];
  let emailOk = true;
  const adapter = createPrivateExternalBotAdapter({ authority, config: { state: { publicMcpUrl: "https://localmcp.example/mcp" } }, getOwnerId: () => "owner", getDeviceId: () => "device", projectMessage: async (input) => input,
    post: async (item) => {
      if (item.payload.type === "ping") return { ok: true, json: { type: "pong", deliveryId: item.payload.deliveryId, challenge: item.payload.challenge } };
      calls.push(item);
      return { ok: false, status: 503 };
    },
    sendMail: async (mail) => { calls.push(mail); return { ok: emailOk }; } });
  try {
    const botId = "bot";
    authority.createIdentity({ botId, name: "External", ownerId: "owner", homeDeviceId: "device", type: "external_bot" });
    const issued = authority.issueEnrollment(botId, { actor: "owner" });
    const enrolled = await adapter.enroll({ botId, enrollToken: issued.token });
    const botContext = authority.resolveBotToken(enrolled.callbackToken);
    assert.equal(botContext.botId, botId);
    assert.equal(JSON.stringify(botContext).includes(enrolled.callbackToken), false);
    assert.equal(authority.heartbeatBot(botId, botContext.credentialHash).ok, true);
    authority.setMember({ botId, roomId: "room", memberId: "member", enabled: true });
    const { signal } = authority.setWakeSettings(botId, [{ type: "webhook", url: "https://bot.example/wake", bearer: "bearer-value" }, { type: "email", address: "bot@example.com" }, { type: "signal_poll" }]);
    const sent = await adapter.wakeInbox({ botId, roomId: "room", memberId: "member", deliveryId: "reference", content: "private message" });
    assert.equal(sent.transport, "email");
    assert.deepEqual(calls[0].payload, { deliveryId: "reference" });
    assert.equal(calls[0].bearer, "bearer-value");
    assert.equal(calls[1].text, "reference");
    assert.equal(JSON.stringify(calls).includes("private message"), false);
    assert.equal(authority.countSignal(signal), 1);
    assert.equal(authority.claimInbox(botId, enrolled.callbackToken, "reference").content, "private message");
    assert.equal(authority.countSignal(signal), 0);
    authority.setBotScopes(botId, ["bot_inbox_claim", "bot_heartbeat"]);
    assert.throws(() => authority.prepareInboxReply(botId, botContext.credentialHash, "reference", "reply", "done"), /authorized/);
    authority.setBotScopes(botId, ["bot_inbox_claim", "bot_heartbeat", "bot_reply"]);
    assert.equal(authority.prepareInboxReply(botId, botContext.credentialHash, "reference", "reply", "done").projected, false);
    assert.equal(authority.finishInboxReply(botId, botContext.credentialHash, "reference"), true);
    assert.equal(authority.prepareInboxReply(botId, botContext.credentialHash, "reference", "reply", "done").projected, true);
    assert.throws(() => authority.prepareInboxReply(botId, botContext.credentialHash, "reference", "other", "done"), /conflict/);
    authority.setWakeSettings(botId, [{ type: "webhook", url: "https://bot.example/wake", bearer: "bearer-value" }]);
    const failedWake = await adapter.wakeInbox({ botId, roomId: "room", memberId: "member", deliveryId: "retry-reference", content: "retry task" });
    assert.equal(failedWake.ok, false);
    assert.equal(failedWake.status, "queued");
    assert.equal(authority.inboxStatus(botId, "retry-reference").attempts[0].status, "failed");
    emailOk = false;
    const fallbackSignal = authority.setWakeSettings(botId, [{ type: "webhook", url: "https://bot.example/wake", bearer: "bearer-value" }, { type: "email", address: "bot@example.com" }, { type: "signal_poll" }]).signal;
    const fallback = await adapter.wakeInbox({ botId, roomId: "room", memberId: "member", deliveryId: "fallback-reference", content: "fallback task" });
    assert.equal(fallback.transport, "signal_poll");
    assert.equal(authority.countSignal(fallbackSignal), 2);
    assert.deepEqual(authority.inboxStatus(botId, "fallback-reference").attempts.map((item) => [item.transport, item.status]), [["webhook", "failed"], ["email", "failed"], ["signal_poll", "available"]]);
    assert.deepEqual(db.prepare("SELECT transport,status FROM ext_bot_wake_attempts WHERE delivery_id='reference' ORDER BY id").all().map((row) => [row.transport, row.status]), [["webhook", "failed"], ["email", "delivered"]]);
  } finally { adapter.close(); db.close(); }
});

test("isolated private adapter reserves, registers, projects and revokes", async () => {
  const db = new DatabaseSync(":memory:");
  const store = { db, verify() {}, seal: (value) => `sealed:${Buffer.from(value).toString("base64")}`, unseal: (value) => Buffer.from(value.slice(7), "base64").toString() };
  const calls = [];
  const projected = new Map();
  const authority = createExternalBotAuthority(store);
  const adapter = createPrivateExternalBotAdapter({ enableLegacy: true, authority, config: { state: { publicMcpUrl: "https://localmcp.example/mcp" } }, getOwnerId: () => "owner", getDeviceId: () => "device",
    projectMessage: async (input) => { if (!projected.has(input.clientMsgId)) projected.set(input.clientMsgId, input); return projected.get(input.clientMsgId); },
    post: async (item) => { calls.push(item); return item.payload.type === "ping" ? { ok: true, json: { type: "pong", deliveryId: item.payload.deliveryId, challenge: item.payload.challenge } } : { ok: true, status: 200 }; } });
  try {
    const issued = await adapter.createEnrollment("External", "request");
    const repeated = await adapter.createEnrollment("External", "request");
    assert.equal(repeated.bot.botId, issued.bot.botId);
    assert.equal(repeated.enrollToken, undefined);
    const enrolled = await adapter.enroll({ botId: issued.bot.botId, enrollToken: issued.enrollToken, agentId: "11111111-1111-4111-8111-111111111111", webhookUrl: "https://bot.example/hook", signingSecret: "s".repeat(40) });
    assert.equal(enrolled.bot.status, "active");
    authority.setMember({ botId: issued.bot.botId, roomId: "room", memberId: "member", alias: "alpha", enabled: true });
    const sent = { botId: issued.bot.botId, roomId: "room", memberId: "member", deliveryId: "delivery", content: "hello" };
    assert.equal((await adapter.deliver(sent)).status, "accepted");
    assert.equal((await adapter.deliver(sent)).status, "accepted");
    assert.equal(calls.filter((item) => item.payload.type === "message").length, 1);
    await assert.rejects(adapter.deliver({ ...sent, content: "different" }), /conflict/);
    const event = { roomId: "room", eventId: "event", deliveryId: "delivery", eventType: "result", content: "done" };
    assert.equal((await adapter.acceptEvent(issued.bot.botId, enrolled.callbackToken, event)).ok, true);
    assert.equal((await adapter.acceptEvent(issued.bot.botId, enrolled.callbackToken, event)).deduplicated, true);
    assert.equal(projected.size, 1);
    const betaIssued = await adapter.createEnrollment("Beta", "beta-request");
    const beta = await adapter.enroll({ botId: betaIssued.bot.botId, enrollToken: betaIssued.enrollToken, agentId: "22222222-2222-4222-8222-222222222222", webhookUrl: "https://bot.example/other", signingSecret: "z".repeat(40) });
    authority.setMember({ botId: betaIssued.bot.botId, roomId: "room", memberId: "beta-member", alias: "beta", enabled: true });
    authority.setRatePolicy({ botChainsPer10Minutes: 1 });
    const relay = { roomId: "room", eventId: "relay", eventType: "message", content: "@beta hello" };
    const routed = await adapter.acceptEvent(issued.bot.botId, enrolled.callbackToken, relay);
    assert.equal(routed.routes.length, 1);
    assert.equal(routed.routes[0].state, "accepted");
    assert.equal(calls.filter((item) => item.payload.type === "message" && item.payload.botId === betaIssued.bot.botId).length, 1);
    assert.equal((await adapter.acceptEvent(issued.bot.botId, enrolled.callbackToken, relay)).deduplicated, true);
    assert.equal(calls.filter((item) => item.payload.type === "message" && item.payload.botId === betaIssued.bot.botId).length, 1);
    const betaDelivery = routed.routes[0].delivery_id;
    const returned = await adapter.acceptEvent(betaIssued.bot.botId, beta.callbackToken, { roomId: "room", eventId: "beta-result", eventType: "result", deliveryId: betaDelivery, content: "@alpha reply" });
    assert.equal(returned.routes[0].state, "accepted");
    const alphaDelivery = returned.routes[0].delivery_id;
    const stopped = await adapter.acceptEvent(issued.bot.botId, enrolled.callbackToken, { roomId: "room", eventId: "loop", eventType: "result", deliveryId: alphaDelivery, content: "@beta hello" });
    assert.equal(stopped.code, "EXTERNAL_BOT_CHAIN_STOPPED");
    const limited = await adapter.acceptEvent(issued.bot.botId, enrolled.callbackToken, { ...relay, eventId: "new-chain" });
    assert.equal(limited.code, "EXTERNAL_BOT_ROUTE_RATE_LIMITED");
    assert.ok(limited.retryAt > Date.now());
    assert.equal((await adapter.acceptEvent(issued.bot.botId, enrolled.callbackToken, { ...relay, eventId: "all", content: "@all hello" })).code, "EXTERNAL_BOT_BROADCAST_UNAVAILABLE");
    const self = await adapter.acceptEvent(issued.bot.botId, enrolled.callbackToken, { ...relay, eventId: "self", content: "@alpha hello" });
    assert.equal(self.routes.length, 0);
    await adapter.revoke(issued.bot.botId);
    await assert.rejects(adapter.acceptEvent(issued.bot.botId, enrolled.callbackToken, event), /credential/);
  } finally { adapter.close(); db.close(); }
});

test("revoking a source bot aborts its in-flight relay without claiming delivery", async () => {
  const db = new DatabaseSync(":memory:");
  const store = { db, verify() {}, seal: (value) => `sealed:${Buffer.from(value).toString("base64")}`, unseal: (value) => Buffer.from(value.slice(7), "base64").toString() };
  const authority = createExternalBotAuthority(store);
  let entered;
  let observedSignal;
  const started = new Promise((resolve) => { entered = resolve; });
  const adapter = createPrivateExternalBotAdapter({ enableLegacy: true, authority, config: { state: { publicMcpUrl: "https://localmcp.example/mcp" } }, getOwnerId: () => "owner", getDeviceId: () => "device", projectMessage: async (input) => input,
    post: async ({ payload, signal }) => {
      if (payload.type === "ping") return { ok: true, json: { type: "pong", deliveryId: payload.deliveryId, challenge: payload.challenge } };
      observedSignal = signal; entered();
      return new Promise((resolve, reject) => signal.addEventListener("abort", () => reject(new Error("cancelled")), { once: true }));
    } });
  try {
    const alpha = await adapter.createEnrollment("Alpha", "alpha");
    const alphaBound = await adapter.enroll({ botId: alpha.bot.botId, enrollToken: alpha.enrollToken, agentId: "33333333-3333-4333-8333-333333333333", webhookUrl: "https://bot.example/alpha", signingSecret: "s".repeat(40) });
    const beta = await adapter.createEnrollment("Beta", "beta");
    await adapter.enroll({ botId: beta.bot.botId, enrollToken: beta.enrollToken, agentId: "44444444-4444-4444-8444-444444444444", webhookUrl: "https://bot.example/beta", signingSecret: "z".repeat(40) });
    authority.setMember({ botId: alpha.bot.botId, roomId: "room", memberId: "alpha", alias: "alpha", enabled: true });
    authority.setMember({ botId: beta.bot.botId, roomId: "room", memberId: "beta", alias: "beta", enabled: true });
    const sending = adapter.acceptEvent(alpha.bot.botId, alphaBound.callbackToken, { roomId: "room", eventId: "event", eventType: "message", content: "@beta hello" });
    await started;
    await adapter.revoke(alpha.bot.botId);
    assert.equal(observedSignal.aborted, true);
    const result = await sending;
    assert.equal(result.code, "EXTERNAL_BOT_DELIVERY_UNCONFIRMED");
    assert.equal(result.routes[0].state, "uncertain");
  } finally { adapter.close(); db.close(); }
});

test("email wake format validates, preserves default id compatibility, and sends minimal json pointer without secrets", async () => {
  const db = new DatabaseSync(":memory:");
  const store = { db, verify() {}, seal: (value) => `sealed:${Buffer.from(value).toString("base64")}`, unseal: (value) => Buffer.from(value.slice(7), "base64").toString() };
  const authority = createExternalBotAuthority(store);
  const mails = [];
  const adapter = createPrivateExternalBotAdapter({
    authority,
    config: { state: { publicMcpUrl: "https://localmcp.example/mcp" } },
    getOwnerId: () => "owner",
    getDeviceId: () => "device",
    projectMessage: async (input) => input,
    sendMail: async (mail) => { mails.push(mail); return { ok: true }; },
  });
  try {
    const botId = "mail-bot";
    authority.createIdentity({ botId, name: "Mail Bot", ownerId: "owner", homeDeviceId: "device", type: "external_bot" });
    const issued = authority.issueEnrollment(botId, { actor: "owner" });
    await adapter.enroll({ botId, enrollToken: issued.token });
    authority.setMember({ botId, roomId: "secret-room", memberId: "member", enabled: true });

    // Omitted format and explicit "id" both normalize to legacy { type, address }
    assert.deepEqual(authority.validateWakeSettings([{ type: "email", address: "bot@example.com" }]), [{ type: "email", address: "bot@example.com" }]);
    assert.deepEqual(authority.validateWakeSettings([{ type: "email", address: "bot@example.com", format: "id" }]), [{ type: "email", address: "bot@example.com" }]);
    assert.deepEqual(authority.validateWakeSettings([{ type: "email", address: "bot@example.com", format: "json" }]), [{ type: "email", address: "bot@example.com", format: "json" }]);
    assert.throws(() => authority.validateWakeSettings([{ type: "email", address: "bot@example.com", format: "html" }]), /Invalid wake email format/);
    assert.throws(() => authority.validateWakeSettings([{ type: "email", address: "bot@example.com", format: "template" }]), /Invalid wake email format/);

    // Default / explicit "id" sends legacy subject and bare deliveryId
    authority.setWakeSettings(botId, [{ type: "email", address: "bot@example.com", format: "id" }]);
    const idWake = await adapter.wakeInbox({ botId, roomId: "secret-room", memberId: "member", deliveryId: "deliv-id-1", content: "top-secret-body" });
    assert.equal(idWake.transport, "email");
    assert.equal(mails[0].subject, "LocalMCP delivery");
    assert.equal(mails[0].text, "deliv-id-1");
    assert.equal(JSON.stringify(mails[0]).includes("top-secret-body"), false);

    // "json" sends fixed subject and minimal pointer JSON without body, roomId, expiresAt, or tokens
    authority.setWakeSettings(botId, [{ type: "email", address: "bot@example.com", format: "json" }]);
    const jsonWake = await adapter.wakeInbox({ botId, roomId: "secret-room", memberId: "member", deliveryId: "deliv-json-1", content: "top-secret-body-2" });
    assert.equal(jsonWake.transport, "email");
    assert.equal(mails[1].subject, `[LocalMCP:wake] ${botId} deliv-json-1`);
    const parsed = JSON.parse(mails[1].text);
    assert.deepEqual(parsed, { botId, deliveryId: "deliv-json-1", mcpUrl: "https://localmcp.example/mcp" });
    assert.equal(Object.hasOwn(parsed, "roomId"), false);
    assert.equal(Object.hasOwn(parsed, "expiresAt"), false);
    assert.equal(mails[1].text.includes("top-secret-body-2"), false);
    assert.equal(mails[1].text.includes(issued.token), false);
  } finally { adapter.close(); db.close(); }
});

test("copied enrollment guide enables single-use self-registration without master secret", async () => {
  const db = new DatabaseSync(":memory:");
  const store = { db, verify() {}, seal: (value) => `sealed:${Buffer.from(value).toString("base64")}`, unseal: (value) => Buffer.from(value.slice(7), "base64").toString() };
  let time = 1_000_000;
  const authority = createExternalBotAuthority(store, { now: () => time });
  const bots = new Map();
  const botStore = {
    get: (id) => bots.get(id) || null,
    create: (data) => { bots.set(data.botId, data); return data; },
  };
  const masterSecret = "MASTER_SECRET_KEY_MUST_NEVER_LEAK";
  const adapter = createPrivateExternalBotAdapter({
    authority,
    config: { state: { publicMcpUrl: "https://localmcp.example/mcp", secretKey: masterSecret } },
    getOwnerId: () => "owner",
    getDeviceId: () => "device",
    getBotStore: async () => botStore,
    projectMessage: async (input) => input,
  });
  try {
    const created = await adapter.createReferenceEnrollment({
      requestId: "self-enroll-1",
      name: "Self Bot",
      transports: [{ type: "signal_poll" }],
    });
    assert.equal(created.ok, true);
    assert.equal(created.guide.includes(masterSecret), false);
    assert.equal(created.guide.includes("callbackToken"), true);
    assert.equal(created.guide.includes("claimId"), true);
    assert.equal(created.guide.includes("reset pairing"), true);
    const jsonLine = created.guide.split("\n").find((line) => line.startsWith("{"));
    assert.ok(jsonLine, "guide should include JSON enrollment body");
    const enrollPayload = JSON.parse(jsonLine);
    assert.equal(enrollPayload.botId, created.bot.botId);
    assert.equal(typeof enrollPayload.enrollToken, "string");

    // First redemption succeeds and returns exclusive bot credential + mcpUrl
    assert.equal(await adapter.authenticatesEnrollment(enrollPayload), true);
    const enrolled = await adapter.enroll(enrollPayload);
    assert.equal(enrolled.ok, true);
    assert.equal(typeof enrolled.callbackToken, "string");
    assert.equal(enrolled.mcpUrl, "https://localmcp.example/mcp");
    assert.equal(enrolled.callbackToken === masterSecret, false);

    // Duplicate redemption is rejected
    assert.equal(await adapter.authenticatesEnrollment(enrollPayload), false);

    // Repeating createReferenceEnrollment with same requestId recovers without leaking credentials
    const repeated = await adapter.createReferenceEnrollment({
      requestId: "self-enroll-1",
      name: "Self Bot",
      transports: [{ type: "signal_poll" }],
    });
    assert.equal(repeated.ok, true);
    assert.equal(repeated.recovered, true);
    assert.equal(repeated.guide, undefined);

    // Expired token is rejected
    const expiring = await adapter.createReferenceEnrollment({
      requestId: "self-enroll-expire",
      name: "Expiring Bot",
      transports: [{ type: "signal_poll" }],
    });
    const expiringPayload = JSON.parse(expiring.guide.split("\n").find((line) => line.startsWith("{")));
    time += 15 * 60 * 1000 + 1;
    assert.equal(await adapter.authenticatesEnrollment(expiringPayload), false);
  } finally { adapter.close(); db.close(); }
});
