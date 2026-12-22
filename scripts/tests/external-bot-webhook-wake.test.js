import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { isPublicWebhookAddress, postExternalWebhook, validateWebhookUrl } from "../../src/bots/external-transport.js";
import { createExternalBotAuthority } from "../../src/bots/external-authority.js";
import { createPrivateExternalBotAdapter } from "../../src/bots/private-external-adapter.js";
import { createToolRegistry } from "../../src/tools/registry.js";
import { createRuntimeConfig } from "../../src/core/config.js";
import { createAuthService } from "../../src/core/auth.js";
import { createAuditLogger } from "../../src/core/audit.js";

function createFakeHttpsRequest({ statusCode = 204, body = "", remoteAddress = "198.18.1.157", onOptions = null } = {}) {
  return (parsed, options, callback) => {
    if (typeof onOptions === "function") onOptions(parsed, options);
    const req = new EventEmitter();
    req.destroyed = false;
    req.destroy = (err) => {
      req.destroyed = true;
      queueMicrotask(() => {
        if (err) req.emit("error", err);
        req.emit("close");
      });
    };
    req.end = () => {
      const socket = new EventEmitter();
      socket.remoteAddress = remoteAddress;
      req.emit("socket", socket);
      queueMicrotask(() => {
        socket.emit("secureConnect");
        if (req.destroyed) return;
        const res = new EventEmitter();
        res.statusCode = statusCode;
        callback(res);
        if (body) res.emit("data", Buffer.from(body, "utf8"));
        res.emit("end");
        req.emit("close");
      });
    };
    return req;
  };
}

test("isPublicWebhookAddress keeps blocking fake-ip and all non-public addresses", () => {
  for (const addr of [
    "198.18.1.157",
    "198.19.0.1",
    "127.0.0.1",
    "10.0.0.1",
    "172.16.0.1",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "0.0.0.0",
    "224.0.0.1",
    "::1",
    "fc00::1",
    "fe80::1",
    "::ffff:198.18.1.157",
  ]) {
    assert.equal(isPublicWebhookAddress(addr), false, `expected ${addr} to be blocked`);
  }
  assert.equal(isPublicWebhookAddress("93.184.216.34"), true);
});

test("postExternalWebhook allows HTTPS hostname resolving to TUN fake-ip with strict TLS", async () => {
  let capturedOptions = null;
  const result = await postExternalWebhook({
    url: "https://api2.cursor.sh/wake",
    secret: "s".repeat(40),
    bearer: "",
    payload: { deliveryId: "deliv-fakeip" },
    resolve: async () => [{ address: "198.18.1.157", family: 4 }],
    requestImpl: createFakeHttpsRequest({
      statusCode: 204,
      remoteAddress: "::ffff:198.18.1.157",
      onOptions: (_parsed, options) => { capturedOptions = options; },
    }),
  });
  assert.equal(result.ok, true);
  assert.equal(result.status, 204);
  assert.equal(capturedOptions.servername, "api2.cursor.sh");
  assert.equal(capturedOptions.rejectUnauthorized, true);
  assert.equal(Object.hasOwn(capturedOptions.headers, "authorization"), false);
  assert.match(String(capturedOptions.headers["x-localmcp-signature-256"]), /^t=\d+,v1=[a-f0-9]{64}$/);
});

test("postExternalWebhook keeps blocking bare fake-ip, HTTP fake-ip, and private DNS targets", async () => {
  assert.throws(() => validateWebhookUrl("https://198.18.1.157/wake"), /not public/);
  await assert.rejects(
    postExternalWebhook({
      url: "https://198.18.1.157/wake",
      secret: "s".repeat(40),
      payload: { deliveryId: "bare-ip" },
      requestImpl: createFakeHttpsRequest(),
    }),
    /not public/
  );
  await assert.rejects(
    postExternalWebhook({
      url: "http://api2.cursor.sh/wake",
      secret: "s".repeat(40),
      payload: { deliveryId: "http-fakeip" },
      resolve: async () => [{ address: "198.18.1.157", family: 4 }],
      requestImpl: createFakeHttpsRequest(),
    }),
    /public HTTPS/
  );
  for (const privateIp of ["127.0.0.1", "10.0.0.1", "192.168.1.1", "169.254.169.254"]) {
    await assert.rejects(
      postExternalWebhook({
        url: "https://evil.example/wake",
        secret: "s".repeat(40),
        payload: { deliveryId: `priv-${privateIp}` },
        resolve: async () => [{ address: privateIp, family: 4 }],
        requestImpl: createFakeHttpsRequest({ remoteAddress: privateIp }),
      }),
      /non-public/
    );
  }
  const redirectRes = await postExternalWebhook({
    url: "https://api2.cursor.sh/wake",
    secret: "s".repeat(40),
    payload: { deliveryId: "redir" },
    resolve: async () => [{ address: "198.18.1.157", family: 4 }],
    requestImpl: createFakeHttpsRequest({ statusCode: 302, remoteAddress: "198.18.1.157" }),
  });
  assert.equal(redirectRes.ok, false);
  assert.equal(redirectRes.status, 302);
});

test("HMAC-only webhook settings allow omitted/empty bearer and persist sanitized wake errors", async () => {
  const db = new DatabaseSync(":memory:");
  const store = {
    db,
    verify() {},
    seal: (value) => `sealed:${Buffer.from(value).toString("base64")}`,
    unseal: (value) => Buffer.from(value.slice(7), "base64").toString(),
  };
  const authority = createExternalBotAuthority(store);
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => warnings.push(args.join(" "));
  const adapter = createPrivateExternalBotAdapter({
    authority,
    config: { state: { publicMcpUrl: "https://localmcp.example/mcp" } },
    getOwnerId: () => "owner",
    getDeviceId: () => "device",
    projectMessage: async (input) => input,
    post: async ({ bearer, secret }) => {
      throw new Error(`Webhook failed with Bearer ${bearer || "secret-bearer-leak"} and ${secret}`);
    },
  });
  try {
    authority.createIdentity({ botId: "hmac-bot", name: "HMAC Bot", ownerId: "owner", homeDeviceId: "device", type: "external_bot" });
    const issued = authority.issueEnrollment("hmac-bot", { actor: "owner" });
    const enrolled = await adapter.enroll({ botId: "hmac-bot", enrollToken: issued.token });
    authority.setMember({ botId: "hmac-bot", roomId: "room", memberId: "member", enabled: true });

    assert.deepEqual(
      authority.validateWakeSettings([{ type: "webhook", url: "https://bot.example/wake" }]),
      [{ type: "webhook", url: "https://bot.example/wake", bearer: "" }]
    );
    assert.deepEqual(
      authority.validateWakeSettings([{ type: "webhook", url: "https://bot.example/wake", bearer: "" }]),
      [{ type: "webhook", url: "https://bot.example/wake", bearer: "" }]
    );

    authority.setWakeSettings("hmac-bot", [{ type: "webhook", url: "https://bot.example/wake" }]);
    const res = await adapter.wakeInbox({ botId: "hmac-bot", roomId: "room", memberId: "member", deliveryId: "mcp_wakefail1", content: "secret task" });
    assert.equal(res.ok, false);

    const status = authority.inboxStatus("hmac-bot", "mcp_wakefail1");
    assert.equal(status.attempts.length, 1);
    assert.equal(status.attempts[0].status, "failed");
    assert.ok(status.attempts[0].error.length > 0);
    assert.equal(status.attempts[0].error.includes(enrolled.signingSecret), false);
    assert.equal(status.attempts[0].error.includes("secret-bearer-leak"), false);
    assert.match(status.attempts[0].error, /\[redacted\]/);

    assert.equal(warnings.length, 1);
    assert.equal(warnings[0].includes("mcp_wakefail1"), true);
    assert.equal(warnings[0].includes(enrolled.signingSecret), false);
    assert.equal(warnings[0].includes("secret-bearer-leak"), false);
  } finally {
    console.warn = originalWarn;
    adapter.close();
    db.close();
  }
});

test("agent_result resolves mcp_ external bot deliveries even when local store rejects non-tsk IDs", async () => {
  const db = new DatabaseSync(":memory:");
  const store = {
    db,
    verify() {},
    seal: (value) => `sealed:${Buffer.from(value).toString("base64")}`,
    unseal: (value) => Buffer.from(value.slice(7), "base64").toString(),
  };
  const authority = createExternalBotAuthority(store);
  const adapter = createPrivateExternalBotAdapter({
    authority,
    config: { state: { publicMcpUrl: "https://localmcp.example/mcp" } },
    getOwnerId: () => "owner",
    getDeviceId: () => "device",
    projectMessage: async (input) => input,
  });
  try {
    authority.createIdentity({ botId: "ext-1", name: "Ext", ownerId: "owner", homeDeviceId: "device", type: "external_bot" });
    const issued = authority.issueEnrollment("ext-1", { actor: "owner" });
    const enrolled = await adapter.enroll({ botId: "ext-1", enrollToken: issued.token });
    authority.ensureDirectMember("ext-1");
    const deliveryId = "mcp_abcdef0123456789abcdef01";
    authority.queueInbox({ botId: "ext-1", roomId: "direct_ext-1", memberId: "direct", deliveryId, content: "ping" });
    authority.claimInbox("ext-1", enrolled.callbackToken, deliveryId);
    const botCtx = authority.resolveBotToken(enrolled.callbackToken);
    authority.prepareInboxReply("ext-1", botCtx.credentialHash, deliveryId, "pong", "done");
    authority.finishInboxReply("ext-1", botCtx.credentialHash, deliveryId);

    const config = createRuntimeConfig({ env: { SECRET_KEY: "test-key", ALLOW_AGENTS: "1" } });
    const auth = createAuthService({ config });
    const audit = createAuditLogger({ auditDir: config.state.auditDir });
    const registry = createToolRegistry({
      config,
      auth,
      audit,
      agentHub: {
        store: { getTask: () => null },
        getOrUpdateResult: async ({ task_id }) => {
          if (!/^tsk_[a-f0-9]{16}$/.test(String(task_id || ""))) throw new Error("Invalid task_id.");
          throw new Error(`Task not found or expired: ${task_id}`);
        },
        listAgents: async () => ({ ok: true, registered: [], discoveredSessions: [] }),
      },
      getExternalBotAdapter: async () => adapter,
    });

    const ok = await registry.callTool({
      params: { name: "agent_result", arguments: { task_id: deliveryId } },
    }, { kind: "secret-key" });
    assert.equal(ok.isError, undefined);
    assert.equal(ok.structuredContent.engine, "external");
    assert.equal(ok.structuredContent.deliveryId, deliveryId);
    assert.equal(ok.structuredContent.status, "completed");
    assert.equal(ok.structuredContent.reply, "pong");

    const bad = await registry.callTool({
      params: { name: "agent_result", arguments: { task_id: "random_bad_id" } },
    }, { kind: "secret-key" });
    assert.equal(bad.isError, true);
    assert.match(JSON.stringify(bad), /Invalid task_id/);
  } finally {
    adapter.close();
    db.close();
  }
});
