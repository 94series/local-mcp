import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { AgentStore } from "../../src/agents/store.js";
import { createOrRegisterAgentProject } from "../../src/agents/projects.js";
import { invokeSelfUpdate } from "../../src/core/updater-client.js";
import { temporary } from "./backend-test-helpers.mjs";

test("mixed-action tools do not promise idempotence for repeated side effects", async (t) => {
  const dir = await temporary(t);
  const store = new AgentStore(path.join(dir, "store"), { homeDir: dir });
  const first = store.registerAgent({ agentId: "annotation-repeat", ttlSeconds: 60 });
  await new Promise((resolve) => setTimeout(resolve, 10));
  const second = store.registerAgent({ agentId: "annotation-repeat", ttlSeconds: 60 });
  assert.equal(second.registeredAt, first.registeredAt);
  assert.ok(Date.parse(second.expiresAt) > Date.parse(first.expiresAt));

  let registrations = 0;
  const providers = new Map([["antigravity", { registerWorkspace: async () => { registrations += 1; return { ok: true }; } }]]);
  const projectArgs = {
    action: "create", path: path.join(dir, "project"), git_init: false,
    engines: ["antigravity"], homeDir: dir, registryDir: path.join(dir, "registry"),
    env: { HOME: dir, USERPROFILE: dir, APPDATA: dir, LOCALAPPDATA: dir, XDG_CONFIG_HOME: dir }, providers,
  };
  const created = await createOrRegisterAgentProject(projectArgs);
  const repeated = await createOrRegisterAgentProject(projectArgs);
  assert.equal(created.created, true);
  assert.equal(repeated.created, false);
  assert.equal(registrations, 2);

  const originalSend = process.send;
  const requests = [];
  let changes = 0;
  try {
    process.send = (message) => {
      requests.push(message);
      queueMicrotask(() => process.emit("message", { type: "mcp-supervisor-res", requestId: message.requestId, ok: true, result: { reloading: true } }));
      return true;
    };
    const options = { config: { state: { artifactDir: dir } }, onToolsChanged: () => { changes += 1; }, timeoutMs: 1000 };
    await invokeSelfUpdate("reload", options);
    await invokeSelfUpdate("reload", options);
    assert.equal(requests.length, 2);
    assert.ok(requests.every((request) => request.action === "reload"));
    assert.notEqual(requests[0].requestId, requests[1].requestId);
    assert.equal(changes, 2);
  } finally {
    if (originalSend === undefined) delete process.send;
    else process.send = originalSend;
  }
});
