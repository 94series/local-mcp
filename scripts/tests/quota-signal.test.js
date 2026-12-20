import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { detectQuotaSignal, exhaustedQuotaForModel, formatQuotaSystemMessage } from "../../src/agents/quota-signal.js";
import { inferAntigravityState } from "../../src/agents/providers/antigravity-transcript.js";
import { AgentStore } from "../../src/agents/store.js";
import { spawnAsyncCli } from "../../src/agents/providers/cli-runner.js";
import { createAgentHub } from "../../src/agents/hub.js";
import { errorResult } from "../../src/core/protocol.js";

test("quota errors are structured and ordinary assistant text is not treated as an error", () => {
  assert.equal(detectQuotaSignal("The documentation describes HTTP 429", { engine: "codex" }), null);
  const signal = detectQuotaSignal({ type: "error", error: { message: "429 rate limit exceeded", model: "model-a", reset_at: "2026-12-22T01:00:00Z" } }, { engine: "codex" });
  assert.equal(signal.engine, "codex");
  assert.equal(signal.model, "model-a");
  assert.equal(signal.resetAt, "2026-12-22T01:00:00Z");
  assert.match(formatQuotaSystemMessage(signal), /codex model-a.*额度不足/);
  assert.match(formatQuotaSystemMessage(signal), /2026-12-22T01:00:00Z/);
});

test("preflight rejects only a fresh, explicitly matched exhausted model", () => {
  const now = Date.parse("2026-12-21T01:00:00Z");
  const quota = { status: "ok", updatedAt: new Date(now).toISOString(), tiers: [{ label: "model-a", remainingPct: 0, resetAt: "2026-12-21T02:00:00Z" }] };
  assert.equal(exhaustedQuotaForModel(quota, "codex", "model-a", now)?.remaining, 0);
  assert.equal(exhaustedQuotaForModel(quota, "codex", "model-b", now), null);
  assert.equal(exhaustedQuotaForModel({ ...quota, tiers: [{ label: "model-a", remainingPct: null }] }, "codex", "model-a", now), null);
  assert.equal(exhaustedQuotaForModel(quota, "codex", "model-a", now + 61_000), null);
});

test("dispatch does not call an engine when its selected model is exhausted", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "localmcp-quota-test-"));
  let called = false;
  const provider = { probe: () => ({ engine: "gemini", available: true }), dispatch: async () => { called = true; } };
  const quotaService = { getCompactQuotaMap: async () => new Map([["gemini", { status: "ok", updatedAt: new Date().toISOString(), tiers: [{ label: "model-a", remainingPct: 0 }] }]]) };
  const hub = createAgentHub({ baseDir: home, defaultCwd: home, providers: new Map([["gemini", provider]]), quotaService });
  try {
    await assert.rejects(hub.dispatchTask({ engine: "gemini", model: "model-a", prompt: "test", cwd: home }), (err) => {
      assert.equal(err.issue, "quota_exhausted");
      assert.match(err.message, /额度不足/);
      assert.equal(errorResult(err).structuredContent.quota.model, "model-a");
      return true;
    });
    assert.equal(called, false);
    assert.equal(hub.store.listTasks().length, 0);
  } finally {
    hub.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test("Antigravity completion cannot use the user message as a response", () => {
  const entries = [{ type: "USER_INPUT", source: "USER_EXPLICIT", content: "hi" }, { type: "TASK_COMPLETE", content: "" }];
  const state = inferAntigravityState(entries, Date.now());
  assert.equal(state.status, "failed");
  assert.equal(state.summary, "");
});

test("CLI zero exit with no assistant output fails and emits a system message", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "localmcp-quota-test-"));
  try {
    const store = new AgentStore(home, { homeDir: home });
    const task = store.createTask({ engine: "gemini" });
    const child = spawnAsyncCli({ bin: process.execPath, args: ["-e", ""], taskId: task.taskId, store, homeDir: home });
    await once(child, "close");
    assert.equal(store.getTask(task.taskId).status, "failed");
    assert.match(store.readTaskOutput(task.taskId).text, /\[system\].*未返回内容/);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("CLI quota error stops the task and preserves the original error", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "localmcp-quota-test-"));
  try {
    const store = new AgentStore(home, { homeDir: home });
    const task = store.createTask({ engine: "gemini", model: "model-a" });
    const child = spawnAsyncCli({ bin: process.execPath, args: ["-e", "console.error('429 rate limit exceeded'); setTimeout(() => {}, 10000)"], taskId: task.taskId, store, homeDir: home });
    await once(child, "close");
    const saved = store.getTask(task.taskId);
    assert.equal(saved.status, "failed");
    assert.match(saved.error.quota.rawExcerpt, /429/);
    assert.match(store.readTaskOutput(task.taskId).text, /\[system\].*额度不足/);
  } finally { rmSync(home, { recursive: true, force: true }); }
});
