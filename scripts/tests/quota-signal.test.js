import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { detectQuotaSignal, exhaustedQuotaForModel, formatQuotaSystemMessage } from "../../src/agents/quota-signal.js";
import { inferAntigravityState } from "../../src/agents/providers/antigravity-transcript.js";
import { createAntigravityAdapter } from "../../src/agents/providers/antigravity.js";
import { AgentStore } from "../../src/agents/store.js";
import { spawnAsyncCli, formatCuaDispatchResult } from "../../src/agents/providers/cli-runner.js";
import { createAgentHub, markTaskResultUnverified } from "../../src/agents/hub.js";
import { errorResult } from "../../src/core/protocol.js";
import { resolveAcpFinalResult } from "../../src/agents/acp-runner.js";
import { parseZCodeLine } from "../../src/agents/providers/zcode.js";
import { parseDoubaoLine } from "../../src/agents/providers/doubao.js";
import { parseClaudeLine } from "../../src/agents/providers/claude.js";
import { createDshAdapter } from "../../src/agents/providers/dsh.js";
import { createAgentTools } from "../../src/tools/agents.js";
import { createRuntimeConfig } from "../../src/core/config.js";
import { createSessionController } from "../../src/ui/sessions.js";
import { createRoomService } from "../../src/rooms/service.js";

test("quota errors are structured and ordinary assistant text is not treated as an error", () => {
  assert.equal(detectQuotaSignal("The documentation describes HTTP 429", { engine: "codex" }), null);
  assert.equal(detectQuotaSignal({ type: "tool_result", error: { message: "HTTP 429" } }, { engine: "codex" }), null);
  const zcode = { finalMessage: "", abortError: "" };
  parseZCodeLine(JSON.stringify({ type: "message", text: "HTTP 429 can indicate rate limiting" }), zcode);
  assert.equal(zcode.abortError, "");
  parseZCodeLine(JSON.stringify({ type: "tool_result", text: "HTTP 429 from a tool" }), zcode);
  assert.equal(zcode.abortError, "");
  assert.equal(zcode.finalMessage, "HTTP 429 can indicate rate limiting");
  for (const message of ["select a model before sending a message", "no default model", "not logged in", "authentication required", "zcode login"]) {
    const state = { abortError: "" };
    parseZCodeLine(message, state, "stderr");
    assert.match(state.abortError, /zcode login bigmodel/i, message);
  }
  const doubao = { abortError: "" };
  parseDoubaoLine("INFO: docs describe HTTP 429 rate limit", doubao, "stderr");
  assert.equal(doubao.abortError, "");
  for (const message of ["当前未登录", "请运行 doubao login", "session expired", "interaction_required", "user input is required"]) {
    const state = { abortError: "" };
    parseDoubaoLine(message, state, "stderr");
    assert.notEqual(state.abortError, "", message);
  }
  for (const message of ["invalid api key", "invalid x-api-key", "authentication_error", "unauthorized"]) {
    const state = { abortError: "" };
    parseClaudeLine(message, state, "stderr");
    assert.match(state.abortError, /claude login/i, message);
  }
  const claudeInfo = { abortError: "" };
  parseClaudeLine("INFO: docs describe HTTP 429 rate limit", claudeInfo, "stderr");
  assert.equal(claudeInfo.abortError, "");
  const signal = detectQuotaSignal({ type: "error", error: { message: "429 rate limit exceeded", model: "model-a", reset_at: "2026-12-22T01:00:00Z" } }, { engine: "codex" });
  assert.equal(signal.engine, "codex");
  assert.equal(signal.model, "model-a");
  assert.equal(signal.resetAt, "2026-12-22T01:00:00Z");
  assert.match(formatQuotaSystemMessage(signal), /codex model-a.*额度不足/);
  assert.match(formatQuotaSystemMessage(signal), /2026-12-22T01:00:00Z/);
  for (const code of ["credit_balance_exhausted", "project_spend_limit_exceeded", "organization_usage_limit_exceeded"]) {
    assert.equal(detectQuotaSignal({ type: "error", error: { code } }, { engine: "codex" })?.type, "quota_exhausted");
  }
  const observed = "error: Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 5h7m2s. AGY_ERROR: RESOURCE_EXHAUSTED (code 429)";
  const agy = detectQuotaSignal(observed, { engine: "antigravity", model: "gemini-4-neon-xhigh", errorContext: true, nowMs: Date.parse("2026-12-20T20:00:00Z") });
  assert.equal(agy.resetAt, "2026-12-21T01:07:02.000Z");
  assert.match(formatQuotaSystemMessage(agy), /预计恢复时间.*2026-12-21T01:07:02/);
  assert.equal(detectQuotaSignal(observed, { engine: "codex", errorContext: true, nowMs: 0 }).resetAt, "");
  const historical = detectQuotaSignal(observed, { engine: "antigravity", errorContext: true });
  assert.equal(historical.resetAt, "");
  assert.match(historical.rawExcerpt, /Resets in 5h7m2s/);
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

test("desktop delivery stays unverified across restart until explicitly reported", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "localmcp-cua-receipt-"));
  let deliveries = 0;
  const provider = {
    probe: () => ({ engine: "gemini", available: true, transport: "cua_ui" }),
    dispatch: async () => { deliveries++; return formatCuaDispatchResult({ output: "Delivered to desktop" }); },
  };
  const opts = { baseDir: home, homeDir: home, defaultCwd: home, providers: new Map([["gemini", provider]]), quotaService: null };
  let first = createAgentHub(opts);
  let second;
  try {
    const receipt = await first.dispatchTask({ engine: "gemini", prompt: "hello", cwd: home, wait_seconds: 1 });
    const taskId = receipt.task.taskId;
    assert.equal(receipt.task.status, "input_required");
    assert.match(receipt.task.statusMessage, /agent_result\(task_id=/);
    assert.match(first.store.readTaskOutput(taskId).text, /Delivered to desktop/);
    assert.match(first.store.readTaskOutput(taskId).text, /结果尚未确认/);
    assert.equal(deliveries, 1);
    first.close();
    first = null;
    second = createAgentHub(opts);
    assert.equal(second.store.getTask(taskId).status, "input_required");
    await second._refreshTask(taskId);
    assert.equal(deliveries, 1);
    const result = await second.getOrUpdateResult({ task_id: taskId, action: "complete", result_text: "Verified outcome" });
    assert.equal(result.task.result.summary, "Verified outcome");
  } finally {
    first?.close();
    second?.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test("explicit result reports require content and affect only the selected task", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "localmcp-quota-test-"));
  const hub = createAgentHub({ baseDir: home, defaultCwd: home, providers: new Map(), quotaService: null });
  try {
    const first = hub.store.createTask({ engine: "antigravity" });
    const second = hub.store.createTask({ engine: "antigravity" });
    const tool = createAgentTools({
      config: { state: { allowAgents: true } }, agentHub: hub,
      auth: { requireCapability: (_name, _enabled, _pin, caller) => { if (!caller?.allowed) throw new Error("denied"); } },
    }).find((item) => item.name === "agent_result");
    await assert.rejects(tool.handler({ task_id: first.taskId, action: "complete", result_text: "blocked" }, { authContext: { allowed: false } }), /denied/);
    await assert.rejects(hub.getOrUpdateResult({ task_id: first.taskId, action: "complete", result_text: " ", message: "\t" }), /需要提供结果或说明/);
    assert.equal(hub.store.getTask(first.taskId).status, "working");
    assert.equal(hub.store.readTaskOutput(first.taskId).text, "");
    const completed = await hub.getOrUpdateResult({ task_id: first.taskId, action: "complete", message: "Message result" });
    assert.equal(completed.task.status, "completed");
    assert.equal(completed.task.result.summary, "Message result");
    assert.match(hub.store.readTaskOutput(first.taskId).text, /Message result/);
    assert.equal(hub.store.getTask(second.taskId).status, "working");
    await assert.rejects(hub.getOrUpdateResult({ task_id: first.taskId, action: "complete", result_text: "again" }), /already in terminal state/);
    const reported = await hub.getOrUpdateResult({ task_id: second.taskId, action: "complete", result_text: "Result text" });
    assert.equal(reported.task.result.summary, "Result text");
  } finally {
    hub.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test("late inspection cannot overwrite a verified task-specific report", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "localmcp-quota-test-"));
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const provider = { inspect: async () => { await gate; return { status: "completed", result: { summary: "unrelated" } }; } };
  const hub = createAgentHub({ baseDir: home, defaultCwd: home, providers: new Map([["gemini", provider]]), quotaService: null });
  try {
    const task = hub.store.createTask({ engine: "gemini" });
    const pendingInspect = hub._refreshTask(task.taskId);
    markTaskResultUnverified(hub.store, task);
    const report = await hub.getOrUpdateResult({ task_id: task.taskId, action: "complete", result_text: "verified report" });
    assert.equal(report.task.result.summary, "verified report");
    release();
    await pendingInspect;
    assert.equal(hub.store.getTask(task.taskId).result.summary, "verified report");
    assert.equal(hub.store.getTask(task.taskId).status, "completed");
  } finally {
    release();
    hub.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test("late inspection does not replace a newly arrived approval", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "localmcp-quota-test-"));
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const provider = { inspect: async () => { await gate; return { status: "completed", result: { summary: "stale" } }; } };
  const hub = createAgentHub({ baseDir: home, homeDir: home, defaultCwd: home, providers: new Map([["gemini", provider]]), quotaService: null });
  try {
    const task = hub.store.createTask({ engine: "gemini" });
    const inspect = hub._refreshTask(task.taskId);
    const approval = { approval: { kind: "approval", summary: "Permission needed" } };
    hub.store.updateTask(task.taskId, { status: "input_required", inputRequests: approval });
    release();
    await inspect;
    assert.equal(hub.store.getTask(task.taskId).status, "input_required");
    assert.deepEqual(hub.store.getTask(task.taskId).inputRequests, approval);
  } finally {
    release();
    hub.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test("verification report rejects a task whose input request changed", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "localmcp-quota-test-"));
  const hub = createAgentHub({ baseDir: home, defaultCwd: home, providers: new Map(), quotaService: null });
  try {
    const task = hub.store.createTask({ engine: "gemini", sessionId: "session-a" });
    const requestId = markTaskResultUnverified(hub.store, task).inputRequests.result_verification.requestId;
    hub.store.updateTask(task.taskId, { inputRequests: { approval: { kind: "approval", summary: "Different request" } } });
    await assert.rejects(hub.getOrUpdateResult(
      { task_id: task.taskId, action: "complete", result_text: "stale result" },
      { requireResultVerification: { engine: "gemini", sessionId: "session-a", requestId } }
    ), /待核查任务状态已改变/);
    const current = hub.store.getTask(task.taskId);
    assert.equal(current.status, "input_required");
    assert.equal(current.inputRequests.approval.summary, "Different request");
    assert.doesNotMatch(hub.store.readTaskOutput(task.taskId).text, /stale result/);
    hub.store.updateTask(task.taskId, { inputRequests: { result_verification: { kind: "result_verification", requestId: "new-request" } } });
    await assert.rejects(hub.getOrUpdateResult(
      { task_id: task.taskId, action: "complete", result_text: "stale result" },
      { requireResultVerification: { engine: "gemini", sessionId: "session-a", requestId } }
    ), /待核查任务状态已改变/);
    assert.equal(hub.store.getTask(task.taskId).inputRequests.result_verification.requestId, "new-request");
  } finally {
    hub.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test("unverified transition does not replace an existing approval or terminal result", () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "localmcp-quota-test-"));
  const hub = createAgentHub({ baseDir: home, defaultCwd: home, providers: new Map(), quotaService: null });
  try {
    const task = hub.store.createTask({ engine: "gemini" });
    const approval = { approval: { kind: "approval", summary: "Keep this approval" } };
    hub.store.updateTask(task.taskId, { status: "input_required", pid: 99999999, inputRequests: approval });
    markTaskResultUnverified(hub.store, task);
    assert.deepEqual(hub.store.getTask(task.taskId).inputRequests, approval);
    assert.equal(hub.store.readTaskOutput(task.taskId).text, "");
    hub.store.updateTask(task.taskId, { status: "completed", result: { summary: "verified" } });
    markTaskResultUnverified(hub.store, task);
    assert.equal(hub.store.getTask(task.taskId).result.summary, "verified");
    assert.equal(hub.store.readTaskOutput(task.taskId).text, "");
  } finally {
    hub.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test("verification report remains completed if its audit write fails", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "localmcp-quota-test-"));
  const hub = createAgentHub({ baseDir: home, defaultCwd: home, providers: new Map(), quotaService: null });
  try {
    const task = hub.store.createTask({ engine: "gemini", sessionId: "session-a" });
    const pending = markTaskResultUnverified(hub.store, task);
    hub.audit = async () => { throw new Error("audit unavailable"); };
    const result = await hub.getOrUpdateResult(
      { task_id: task.taskId, action: "complete", result_text: "verified" },
      { requireResultVerification: { engine: "gemini", sessionId: "session-a", requestId: pending.inputRequests.result_verification.requestId } }
    );
    assert.equal(result.task.status, "completed");
    assert.equal(result.auditWarning, true);
    assert.equal(hub.store.getTask(task.taskId).result.summary, "verified");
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

test("shared Antigravity quota errors do not fail or cancel an unrelated task", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "localmcp-quota-transcript-"));
  const sessionId = "11111111-2222-4333-8444-555555555551";
  const logDir = path.join(home, ".gemini", "antigravity", "brain", sessionId, ".system_generated", "logs");
  mkdirSync(logDir, { recursive: true });
  const transcript = path.join(logDir, "transcript.jsonl");
  try {
    for (const intervening of ["concurrent task", "manual input"]) {
      const rows = [
        { source: "USER", type: "USER_INPUT", content: "original task" },
        { source: "USER", type: "USER_INPUT", content: intervening },
        { source: "SYSTEM", type: "ERROR", status: "ERROR", content: "RESOURCE_EXHAUSTED (code 429): quota reached. Resets in 5h7m2s" },
      ];
      writeFileSync(transcript, rows.map((row) => JSON.stringify(row)).join("\n") + "\n", "utf8");
      for (let restart = 0; restart < 2; restart++) {
        const adapter = createAntigravityAdapter({ homeDir: home, execAgentApi: async () => ({ stdout: "{}", stderr: "" }) });
        let cancels = 0;
        adapter.cancel = async () => { cancels++; };
        const task = { taskId: "tsk_original", engine: "antigravity", sessionId, status: "working", baselineLineCount: 1, model: "original-model" };
        const result = await adapter.inspect(task);
        assert.equal(result.status, "working");
        assert.equal(result.error, undefined);
        assert.equal(result.unattributedQuota.model, "");
        assert.equal(result.unattributedQuota.resetAt, "");
        assert.match(result.unattributedQuotaMessage, /尚不能确认是否属于此任务/);
        assert.equal(cancels, 0);
      }
      for (const [entry, kind] of [
        [{ source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", content: "Later reply" }, "result_verification"],
        [{ source: "MODEL", type: "CORTEX_STEP_TYPE_ASK_QUESTION", status: "WAITING", content: "Approval needed" }, "ask_question"],
      ]) {
        writeFileSync(transcript, [...rows, entry].map((row) => JSON.stringify(row)).join("\n") + "\n", "utf8");
        const adapter = createAntigravityAdapter({ homeDir: home, execAgentApi: async () => ({ stdout: "{}", stderr: "" }) });
        let cancels = 0;
        adapter.cancel = async () => { cancels++; };
        const result = await adapter.inspect({ taskId: "tsk_original", engine: "antigravity", sessionId, status: "working", baselineLineCount: 1 });
        assert.equal(result.status, "input_required");
        assert.ok(result.inputRequests?.[kind]);
        assert.ok(result.unattributedQuota);
        assert.equal(cancels, 0);
      }
      writeFileSync(transcript, rows.map((row) => JSON.stringify(row)).join("\n") + "\n", "utf8");
      const historicalAdapter = createAntigravityAdapter({ homeDir: home, execAgentApi: async () => ({ stdout: "{}", stderr: "" }) });
      let historicalCancels = 0;
      historicalAdapter.cancel = async () => { historicalCancels++; };
      const historical = await historicalAdapter.inspect({ taskId: "tsk_later", engine: "antigravity", sessionId, status: "working", baselineLineCount: rows.length });
      assert.equal(historical.unattributedQuota, undefined);
      assert.notEqual(historical.status, "completed");
      assert.equal(historicalCancels, 0);
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("idle shared session with only user input remains unverified", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "localmcp-quota-idle-"));
  const sessionId = "11111111-2222-4333-8444-555555555552";
  const logDir = path.join(home, ".gemini", "antigravity", "brain", sessionId, ".system_generated", "logs");
  mkdirSync(logDir, { recursive: true });
  const transcript = path.join(logDir, "transcript.jsonl");
  const original = [
    { source: "USER", type: "USER_INPUT", content: "original" },
    { source: "SYSTEM", type: "ERROR", status: "ERROR", content: "RESOURCE_EXHAUSTED (code 429): old quota" },
    { source: "USER", type: "USER_INPUT", content: "manual interjection" },
  ];
  writeFileSync(transcript, original.map((row) => JSON.stringify(row)).join("\n") + "\n", "utf8");
  let cancels = 0;
  const adapter = createAntigravityAdapter({
    homeDir: home, env: {}, findLsExe: () => "", findActiveHub: () => ({ httpPort: 1, csrfToken: "fixture" }),
    fetchImpl: async (url) => ({ ok: true, status: 200, text: async () => JSON.stringify(String(url).endsWith("GetAllCascadeTrajectories")
      ? { trajectorySummaries: { [sessionId]: { status: "CASCADE_RUN_STATUS_IDLE" } } }
      : { status: "CASCADE_RUN_STATUS_IDLE", trajectory: { steps: [] } }) }),
  });
  adapter.cancel = async () => { cancels++; };
  try {
    const task = { taskId: "tsk_original", engine: "antigravity", sessionId, status: "working", baselineLineCount: 1, dispatchedAtMs: Date.now() - 20_000 };
    const idle = await adapter.inspect(task);
    assert.equal(idle.status, "input_required");
    assert.ok(idle.inputRequests?.result_verification);
    assert.equal(idle.error, undefined);
    writeFileSync(transcript, [...original, { source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", content: "Late reply" }].map((row) => JSON.stringify(row)).join("\n") + "\n", "utf8");
    const late = await adapter.inspect(task);
    assert.equal(late.status, "input_required");
    assert.ok(late.inputRequests?.result_verification);
    assert.equal(cancels, 0);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("terminal tasks are not inspected or changed by old quota signals", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "localmcp-quota-terminal-"));
  let calls = 0;
  const hub = createAgentHub({ baseDir: home, homeDir: home, defaultCwd: home, providers: new Map([["antigravity", { inspect: async () => { calls++; return { status: "failed" }; } }]]), quotaService: null });
  try {
    for (const status of ["completed", "cancelled", "failed"]) {
      const task = hub.store.createTask({ engine: "antigravity", status });
      assert.equal((await hub._refreshTask(task.taskId)).status, status);
    }
    assert.equal(calls, 0);
  } finally {
    hub.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test("shared quota notices are deduplicated and do not block explicit completion", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "localmcp-quota-notice-"));
  const signal = { type: "quota_exhausted", engine: "antigravity", model: "", resetAt: "", remaining: null, rawExcerpt: "429 quota reached" };
  const provider = { inspect: async () => ({ status: "working", statusMessage: "running", unattributedQuota: signal, unattributedQuotaMessage: "共享会话额度提示未确认归属" }) };
  const hub = createAgentHub({ baseDir: home, homeDir: home, defaultCwd: home, providers: new Map([["antigravity", provider]]), quotaService: null });
  try {
    const task = hub.store.createTask({ engine: "antigravity" });
    await hub._refreshTask(task.taskId);
    await hub._refreshTask(task.taskId);
    assert.equal((hub.store.readTaskOutput(task.taskId).text.match(/共享会话额度提示未确认归属/g) || []).length, 1);
    assert.equal(hub.store.getTask(task.taskId).status, "working");
    await hub.getOrUpdateResult({ task_id: task.taskId, action: "complete", result_text: "verified outcome" });
    assert.equal((await hub._refreshTask(task.taskId)).result.summary, "verified outcome");
  } finally {
    hub.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test("CLI zero exit with no assistant output fails and emits a system message", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "localmcp-quota-test-"));
  try {
    const store = new AgentStore(home, { homeDir: home });
    const task = store.createTask({ engine: "gemini" });
    const child = spawnAsyncCli({ bin: process.execPath, args: ["-e", ""], taskId: task.taskId, store, homeDir: home });
    await once(child, "close");
    assert.equal(store.getTask(task.taskId).status, "failed");
    assert.match(store.readTaskOutput(task.taskId).text, /\[system\].*无法确认任务是否完成.*先检查执行记录/);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("informational stderr and quoted tool output do not terminate a successful CLI task", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "localmcp-quota-test-"));
  try {
    const store = new AgentStore(home, { homeDir: home });
    const task = store.createTask({ engine: "gemini" });
    const script = "console.error('INFO: The HTTP 429 rate limit is documented'); console.error('[tool] Error: 429 rate limit'); console.log(JSON.stringify({type:'tool_result',error:{message:'HTTP 429'}})); console.log(JSON.stringify({response:'done'}));";
    const child = spawnAsyncCli({ bin: process.execPath, args: ["-e", script], taskId: task.taskId, store, homeDir: home, parseLine: (line, state) => { try { const obj = JSON.parse(line); if (obj.response) state.finalMessage = obj.response; } catch {} } });
    await once(child, "close");
    assert.equal(store.getTask(task.taskId).status, "completed");
    assert.equal(store.getTask(task.taskId).result.summary, "done");
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("CLI stderr parser receives ordinary events and a final line without a newline", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "localmcp-quota-test-"));
  try {
    const store = new AgentStore(home, { homeDir: home });
    const task = store.createTask({ engine: "claude" });
    const seen = [];
    const script = "process.stderr.write('{\\\"type\\\":\\\"progress\\\",\\\"message\\\":\\\"429 documentation\\\"}\\n'); process.stderr.write('ordinary tail without newline'); console.log('done');";
    const child = spawnAsyncCli({ bin: process.execPath, args: ["-e", script], taskId: task.taskId, store, homeDir: home, parseStderr: true, parseLine: (line, state, stream) => { if (stream === "stderr") seen.push(line); else state.finalMessage = line; } });
    await once(child, "close");
    assert.deepEqual(seen, ['{"type":"progress","message":"429 documentation"}', "ordinary tail without newline"]);
    assert.equal(store.getTask(task.taskId).status, "completed");
    assert.equal(store.getTask(task.taskId).result.summary, "done");
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("ACP final result includes the first assistant chunk and accepts explicit structured results", () => {
  const items = [{ kind: "assistant", text: "old" }, { kind: "user", text: "prompt" }, { kind: "assistant", text: "first" }, { kind: "assistant", text: "second" }];
  assert.equal(resolveAcpFinalResult({}, items, 1), "first\nsecond");
  assert.equal(resolveAcpFinalResult({ structuredContent: { artifact: "report.csv" } }, items.slice(0, 2), 1), '{"artifact":"report.csv"}');
  assert.equal(resolveAcpFinalResult({}, [{ kind: "user", text: "prompt" }, { kind: "tool", output: "side effect" }], 0), "");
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

test("observed Antigravity stderr produces an estimated reset in the task result", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "localmcp-quota-test-"));
  try {
    const store = new AgentStore(home, { homeDir: home });
    const task = store.createTask({ engine: "antigravity", model: "gemini-4-neon-xhigh" });
    const start = Date.now();
    const script = "console.error('error: Individual quota reached. Resets in 5h7m2s. RESOURCE_EXHAUSTED (code 429)'); setTimeout(() => {}, 10000)";
    const child = spawnAsyncCli({ bin: process.execPath, args: ["-e", script], taskId: task.taskId, store, homeDir: home });
    await once(child, "close");
    const saved = store.getTask(task.taskId);
    assert.equal(saved.status, "failed");
    assert.equal(saved.error.quota.model, "gemini-4-neon-xhigh");
    const reset = Date.parse(saved.error.quota.resetAt);
    assert.ok(reset >= start + (5 * 3600 + 7 * 60 + 2) * 1000);
    assert.ok(reset <= Date.now() + (5 * 3600 + 7 * 60 + 2) * 1000);
    assert.match(store.readTaskOutput(task.taskId).text, /预计恢复时间/);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("queued drain, notifyOrInbox, controller drainQueues, and rooms never silently drop quota exhaustion", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "localmcp-quota-surface-"));
  let hub = null;
  let roomSvc = null;
  let ctl = null;
  try {
    // 1. AgentHub._drainSessionQueue preflight + push failure both surface explicit [system] messages
    const quotaService = {
      setProviders() {},
      getCompactQuotaMap: async () =>
        new Map([
          ["gemini", { status: "ok", updatedAt: new Date().toISOString(), tiers: [{ label: "model-exhausted", remainingPct: 0, resetAt: new Date(Date.now() + 3600_000).toISOString() }] }],
        ]),
    };
    const pushFailureProvider = {
      probe: () => ({ engine: "gemini", available: true, supportsPush: true, foregroundPush: true }),
      async getSessionStatus() { return { status: "idle", busy: false }; },
      async pushMessage() { throw new Error("HTTP 429 rate limit exceeded"); },
    };
    hub = createAgentHub({
      baseDir: path.join(home, "hub"),
      homeDir: home,
      defaultCwd: home,
      providers: new Map([["gemini", pushFailureProvider]]),
      quotaService,
    });
    const preflightQueued = hub.store.createTask({
      engine: "gemini",
      sessionId: "sess-q-1",
      model: "model-exhausted",
      status: "queued",
      queuedDispatch: {
        queueKey: "session:gemini:sess-q-1",
        engine: "gemini",
        sessionId: "sess-q-1",
        model: "model-exhausted",
        prompt: "run queued",
        cwd: home,
      },
    });
    const pushFailQueued = hub.store.createTask({
      engine: "gemini",
      sessionId: "sess-q-1",
      model: "model-ok",
      status: "queued",
      queuedDispatch: {
        queueKey: "session:gemini:sess-q-1",
        engine: "gemini",
        sessionId: "sess-q-1",
        model: "model-ok",
        prompt: "run second queued",
        cwd: home,
      },
    });
    hub._enqueueToSessionQueue("session:gemini:sess-q-1", preflightQueued.taskId);
    hub._enqueueToSessionQueue("session:gemini:sess-q-1", pushFailQueued.taskId);
    await hub._drainSessionQueue("session:gemini:sess-q-1");

    const q1 = hub.store.getTask(preflightQueued.taskId);
    const q2 = hub.store.getTask(pushFailQueued.taskId);
    assert.equal(q1.status, "failed");
    assert.equal(q1.error?.quota?.model, "model-exhausted");
    assert.match(hub.store.readTaskOutput(preflightQueued.taskId).text, /\[system\].*额度不足/);
    assert.equal(q2.status, "failed");
    assert.equal(q2.error?.quota?.type, "quota_exhausted");
    assert.match(hub.store.readTaskOutput(pushFailQueued.taskId).text, /\[system\].*额度不足/);

    // 2. notifyOrInbox must throw quota_exhausted instead of falling back silently to inbox_fallback
    await hub.registerAgent({ agent_id: "gem-worker", engine: "gemini", target_id: "sess-q-1", delivery_mode: "push" });
    await assert.rejects(
      () => hub.notifyOrInbox({ action: "send", to_agent: "gem-worker", message: "hello" }),
      (err) => err?.issue === "quota_exhausted" && err?.quota?.type === "quota_exhausted" && /额度不足/.test(err?.message || "")
    );
    assert.equal(hub.store.readInbox("gem-worker", { includeRead: true }).totalCount, 0);

    // 3. RoomService dispatchMemberTask and answerPendingQuestion surface system errors on quota_exhausted
    const roomEvents = [];
    roomSvc = createRoomService({
      agentHub: hub,
      config: { state: { allowAgents: true } },
      enableScheduleTimer: false,
      onEvent: (ev) => roomEvents.push(ev),
    });
    const roomDetail = roomSvc.createRoom({ title: "Quota Room" });
    const member = roomSvc.bindExistingSessionMember(roomDetail.room.id, {
      alias: "gem",
      engine: "gemini",
      sessionId: "sess-q-1",
      model: "model-exhausted",
    });
    const roomDispatchRes = await roomSvc.postHumanMessage(roomDetail.room.id, {
      content: "@gem test quota in room",
      senderAlias: "owner",
    });
    assert.equal(roomDispatchRes.dispatches?.[0]?.ok, false);
    assert.match(roomDispatchRes.dispatches?.[0]?.error || "", /额度不足/);
    const roomMsgs = roomSvc.getRoomDetail(roomDetail.room.id).messages;
    assert.ok(roomMsgs.some((m) => m.role === "system" && m.status === "error" && /额度不足/.test(m.content)));

    const pq = await roomSvc.createPendingQuestion({
      roomId: roomDetail.room.id,
      sessionKey: `gemini:sess-q-1`,
      engine: "gemini",
      question: "Continue?",
      resumeTarget: `gemini:sess-q-1`,
    });
    const origDispatch = hub.dispatchTask.bind(hub);
    hub.dispatchTask = async () => {
      const err = new Error("gemini model-exhausted 额度不足或请求受限。");
      err.issue = "quota_exhausted";
      err.quota = { type: "quota_exhausted", engine: "gemini", model: "model-exhausted", remaining: 0, resetAt: "", rawExcerpt: "429" };
      throw err;
    };
    const ans = await roomSvc.answerPendingQuestion(pq.questionId, { freeText: "Yes" });
    assert.match(ans.wakeup?.error || "", /额度不足/);
    const afterAnsMsgs = roomSvc.getRoomDetail(roomDetail.room.id).messages;
    assert.ok(afterAnsMsgs.some((m) => m.role === "system" && m.senderAlias === "SYSTEM" && /额度不足/.test(m.content)));
    hub.dispatchTask = origDispatch;

    // 4. SessionController drainQueues surfaces [system] task failure + emits session_dispatch_failed instead of silent catch
    const cfg = createRuntimeConfig({ cwd: home, env: { ALLOW_AGENTS: "1", LOCALMCP_ALLOWED_ROOTS: home } });
    ctl = createSessionController({
      config: cfg,
      agentHub: hub,
      homeDir: home,
      dbPath: path.join(home, "ctl-ui.sqlite"),
      enableTurnIndexer: false,
      enableBackgroundSync: false,
    });
    const ctlEvents = [];
    ctl.events.on("change", (ev) => ctlEvents.push(ev));
    const rolloutDir = path.join(home, ".gemini", "tmp", "proj", "chats");
    mkdirSync(rolloutDir, { recursive: true });
    writeFileSync(
      path.join(rolloutDir, "session-2026-12-21T01-00-sess-q-1.json"),
      JSON.stringify({ sessionId: "sess-q-1", cwd: home, messages: [{ type: "user", content: "hi" }, { type: "gemini", content: "ok" }] }),
      "utf8"
    );
    const snap = ctl.listSessions({ view: "legacy", force: true });
    const geminiSess = snap.sessions.find((s) => s.engine === "gemini");
    assert.ok(geminiSess);
    await ctl.sendToSession({ id: geminiSess.id, prompt: "queued from ui", model: "model-exhausted", forceQueue: true });
    await new Promise((r) => setTimeout(r, 2700));
    assert.ok(ctlEvents.some((ev) => ev.type === "session_dispatch_failed" && /额度不足/.test(ev.error || "")));
    const failedUiTasks = hub.store.listTasks({ limit: 20 }).filter((t) => t.fromAgent === "web-ui" && t.sessionId === "sess-q-1");
    assert.equal(failedUiTasks.length, 1);
    assert.equal(failedUiTasks[0].status, "failed");
    assert.equal(failedUiTasks[0].error?.quota?.type, "quota_exhausted");
    assert.match(hub.store.readTaskOutput(failedUiTasks[0].taskId).text, /\[system\].*额度不足/);

  } finally {
    try { ctl?.close?.(); } catch {}
    try { await roomSvc?.close?.(); } catch {}
    try { hub?.close?.(); } catch {}
    try { rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); } catch {}
  }
});

test("DSH adapter surfaces quota exhaustion explicitly in RPC errors and verified turn failures without masking ACK loss", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "localmcp-dsh-quota-"));
  try {
    const store = new AgentStore(path.join(home, "store"), { homeDir: home });
    const okRpc = (value) => new Response(JSON.stringify({ type: "server-response", result: { ok: true, value } }), { status: 200 });
    let failMode = "pre_prompt_quota";
    let records = [];
    const dsh = createDshAdapter({
      homeDir: home,
      dshHome: path.join(home, ".dsh"),
      env: {},
      findBin: () => "",
      probeServer: async () => ({ url: "http://127.0.0.1:41999", cookie: "test" }),
      fetchImpl: async (url) => {
        const method = String(url).split("/api/")[1];
        if (method === "session/list") return okRpc({ items: [{ sessionId: "dsh-quota-1" }] });
        if (method === "session/events") return okRpc({ records });
        if (method === "session/state") return okRpc({ running: false, queue: [], pendingInput: [] });
        if (method === "session/create") {
          if (failMode === "pre_prompt_quota") {
            return new Response(JSON.stringify({ type: "server-response", result: { ok: false, error: { code: 429, message: "429 quota exceeded" } } }), { status: 200 });
          }
          return okRpc({ sessionId: "dsh-quota-1" });
        }
        if (method === "session/prompt") {
          if (failMode === "post_prompt_ack_loss_quota") {
            throw new Error("HTTP 429 connection reset after accept");
          }
          return okRpc({});
        }
        return okRpc({});
      },
    });

    const t1 = store.createTask({ engine: "dsh", model: "deepseek-reasoner" });
    await assert.rejects(
      () => dsh.dispatch({ prompt: "hello", model: "deepseek-reasoner", taskId: t1.taskId, store, allowCuaFallback: true }),
      (err) => err?.code === "DSH_HTTP_RPC_FAILED" && err?.issue === "quota_exhausted" && err?.quota?.type === "quota_exhausted" && /额度不足/.test(err?.message || "")
    );
    assert.match(store.readTaskOutput(t1.taskId).text, /\[system\].*额度不足/);

    failMode = "post_prompt_ack_loss_quota";
    const t2 = store.createTask({ engine: "dsh", sessionId: "dsh-quota-1", model: "deepseek-reasoner" });
    await assert.rejects(
      () => dsh.pushMessage({ targetId: "dsh-quota-1", message: "hello", model: "deepseek-reasoner", taskId: t2.taskId, store, allowCuaFallback: true }),
      (err) => err?.issue === "delivery_outcome_unknown" && err?.quota?.type === "quota_exhausted"
    );
    assert.match(store.readTaskOutput(t2.taskId).text, /\[system\].*额度不足/);

    failMode = "none";
    const t3 = store.createTask({ engine: "dsh", sessionId: "dsh-quota-1", model: "deepseek-reasoner" });
    const sent = await dsh.pushMessage({ targetId: "dsh-quota-1", message: "run turn", model: "deepseek-reasoner", taskId: t3.taskId, store });
    records = [
      { type: "turn/start" },
      { event: { type: "user/message", data: { role: "user", source: { kind: "user", rpcId: sent.baseline.dshRequestId }, content: "run turn" } } },
      { event: { type: "turn/end", data: { reason: { kind: "error", message: "HTTP 429 insufficient_quota" } } } },
    ];
    const inspected = await dsh.inspect(store.getTask(t3.taskId));
    assert.equal(inspected?.status, "failed");
    assert.equal(inspected?.error?.quota?.type, "quota_exhausted");
    assert.match(inspected?.statusMessage || "", /额度不足/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
