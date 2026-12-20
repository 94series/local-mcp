import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { createExternalBotAuthority } from "../../src/bots/external-authority.js";
import { createPrivateExternalBotAdapter } from "../../src/bots/private-external-adapter.js";

test("isolated private adapter reserves, registers, projects and revokes", async () => {
  const db = new DatabaseSync(":memory:");
  const store = { db, verify() {}, seal: (value) => `sealed:${Buffer.from(value).toString("base64")}`, unseal: (value) => Buffer.from(value.slice(7), "base64").toString() };
  const calls = [];
  const projected = new Map();
  const authority = createExternalBotAuthority(store);
  const adapter = createPrivateExternalBotAdapter({ authority, config: { state: { publicMcpUrl: "https://localmcp.example/mcp" } }, getOwnerId: () => "owner", getDeviceId: () => "device",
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
  const adapter = createPrivateExternalBotAdapter({ authority, config: { state: { publicMcpUrl: "https://localmcp.example/mcp" } }, getOwnerId: () => "owner", getDeviceId: () => "device", projectMessage: async (input) => input,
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
