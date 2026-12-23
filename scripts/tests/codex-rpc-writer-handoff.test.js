import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { setImmediate as flush } from "node:timers/promises";

import { createCodexAppServerPool } from "../../src/agents/providers/codex-rpc.js";

// Run the JSONL transport over in-memory streams without a real CLI or session.
function fixture(t) {
  const home = join(tmpdir(), `codex-test-${randomUUID()}`);
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  });
  const threadId = randomUUID();
  const requests = [];
  const state = { active: false, turn: 0, other: [] };
  const pool = createCodexAppServerPool({
    homeDir: home,
    env: { HOME: home, CODEX_HOME: join(home, ".codex") },
    spawnAppServer: ({ args }) => {
      state.args = args;
      return child;
    },
    idleTtlMs: 0,
  });
  t.after(() => pool.close());

  const out = (message) => child.stdout.write(JSON.stringify(message) + "\n");
  const notify = (method, params) => out({ method, params: { threadId, ...params } });
  const thread = () => ({
    id: threadId, sessionId: threadId, status: { type: state.active ? "active" : "idle" },
  });
  const complete = (turnId = `turn-${state.turn}`) => {
    if (turnId === `turn-${state.turn}`) {
      state.active = false;
      notify("item/completed", { turnId, item: { type: "agentMessage", phase: "final_answer", text: "Done" } });
    }
    notify("turn/completed", { turn: { id: turnId, status: "completed" } });
  };

  child.stdin.on("data", (chunk) => {
    const msg = JSON.parse(chunk.toString());
    if (!msg.method || msg.id === undefined) return;
    requests.push(msg);
    const ok = (result) => out({ id: msg.id, result });
    switch (msg.method) {
      case "turn/start": {
        state.turn++;
        state.active = true;
        if (state.injectLate && state.turn === 2) complete("turn-1");
        const turn = { id: `turn-${state.turn}`, status: "inProgress" };
        notify("turn/started", { turn });
        return ok({ turn });
      }
      case "thread/loaded/list": {
        const other = state.other.map((item) => item.id);
        if (!state.paginate) return ok({ data: [threadId, ...other], nextCursor: null });
        if (!msg.params.cursor) return ok({ data: [threadId], nextCursor: "page-two" });
        return ok({ data: other, nextCursor: null });
      }
      case "thread/read":
        return ok({ thread: state.other.find((item) => item.id === msg.params.threadId) ?? thread() });
      case "thread/resume":
      case "thread/start":
        return ok({ thread: thread() });
      case "thread/unsubscribe":
        ok({ status: "unsubscribed" });
        if (state.pauseClose) state.emitClose = () => notify("thread/closed");
        else notify("thread/closed");
        return;
      case "thread/backgroundTerminals/list":
        return ok({ data: state.terminals ?? [], nextCursor: null });
      case "thread/queue/list":
        return ok({ data: state.queueFor === msg.params.threadId ? [{ id: "queued" }] : [], nextCursor: null });
      default:
        return ok({});
    }
  });

  const calls = (method) => requests.filter((msg) => msg.method === method);
  const send = (taskId, deliveryMode = "auto") => pool.runTurn({
    bin: "fake", threadId, taskId, prompt: taskId, deliveryMode,
  });
  const approval = (turnId) => out({
    id: 9000, method: "item/commandExecution/requestApproval",
    params: { threadId, turnId, itemId: "mock-request", command: "dummy" },
  });
  return { pool, state, send, complete, notify, approval, threadId, calls };
}

test("a completed turn releases the correct writer exactly once", async (t) => {
  const { send, complete, state, calls, threadId } = fixture(t);
  await send("first");
  complete();
  await flush();
  assert.deepEqual(calls("thread/unsubscribe").map((msg) => msg.params.threadId), [threadId]);
  assert.deepEqual(state.args.slice(-2), ["-c", "thread_unload_delay_secs=0"]);
});

test("simultaneous messages steer only the active turn without replacing its tracking entry", async (t) => {
  const { send, complete, pool, calls } = fixture(t);
  const [first, ...steers] = await Promise.all(Array.from({ length: 12 }, (_, i) => send(`task-${i}`)));
  assert.equal(calls("turn/start").length, 1);
  assert.equal(steers.length, 11);
  assert.ok(steers.every((s) => s.turnId === first.turnId && s.steered && s.targetTaskId === "task-0"));
  assert.ok(pool.hasActiveTask("task-0"));
  complete();
  await flush();
  assert.equal(calls("thread/unsubscribe").length, 1);
});

test("a rapid same-thread follow-up waits for thread/closed", async (t) => {
  const { send, complete, state, calls } = fixture(t);
  await send("one");
  state.pauseClose = true;
  complete();
  const follow = send("two");
  await flush();
  assert.equal(calls("thread/unsubscribe").length, 1);
  assert.equal(calls("thread/resume").length, 1);
  assert.equal(calls("turn/start").length, 1);
  state.emitClose();
  await follow;
  assert.equal(calls("turn/start").length, 2);
});

test("a live terminal prevents the writer from being unloaded", async (t) => {
  const { send, complete, state, calls } = fixture(t);
  await send("first");
  state.terminals = [{ processId: "synthetic" }];
  complete();
  await flush();
  assert.equal(calls("thread/backgroundTerminals/list").length, 1);
  assert.equal(calls("thread/unsubscribe").length, 0);
});

test("an unrelated busy sibling does not keep another writer open", async (t) => {
  const { send, complete, state, calls } = fixture(t);
  await send("first");
  state.other.push({ id: randomUUID(), sessionId: randomUUID(), status: { type: "active" } });
  complete();
  await flush();
  assert.equal(calls("thread/unsubscribe").length, 1);
});

test("thread/loaded/list follows nextCursor and releases after checking the last page", async (t) => {
  const { send, complete, state, calls, threadId } = fixture(t);
  await send("first");
  const attached = randomUUID();
  state.paginate = true;
  state.other.push({ id: attached, attachedToThreadId: threadId, status: { type: "idle" } });
  complete();
  await flush();
  assert.deepEqual(calls("thread/loaded/list").map((msg) => msg.params.cursor), [undefined, "page-two"]);
  for (const method of ["thread/backgroundTerminals/list", "thread/queue/list"]) {
    assert.ok(calls(method).some((msg) => msg.params.threadId === attached));
  }
  assert.deepEqual(calls("thread/unsubscribe").map((msg) => msg.params.threadId), [threadId]);
});

for (const busy of ["active", "queued"]) {
  test(`a nested ${busy} job prevents its ancestor from being unloaded`, async (t) => {
    const { send, complete, state, calls, threadId } = fixture(t);
    await send("first");
    const childId = randomUUID();
    const grandchildId = randomUUID();
    state.other.push(
      { id: grandchildId, parentThreadId: childId, status: { type: busy === "active" ? "active" : "idle" } },
      { id: childId, parentThreadId: threadId, status: { type: "idle" } },
    );
    if (busy === "queued") {
      state.paginate = true;
      state.queueFor = grandchildId;
    }
    complete();
    await flush();
    const method = busy === "queued" ? "thread/queue/list" : "thread/read";
    assert.ok(calls(method).some((msg) => msg.params.threadId === grandchildId));
    assert.equal(calls("thread/unsubscribe").length, 0);
  });
}

test("a late completion for an earlier turn cannot settle a fresh turn before its id arrives", async (t) => {
  const { send, complete, pool, state } = fixture(t);
  await send("first");
  complete();
  state.injectLate = true;
  await send("second");
  assert.ok(pool.hasActiveTask("second"));
});

test("a stale approval cannot block release after its request is resolved and its turn is over", async (t) => {
  const { send, complete, pool, approval, notify, threadId, calls } = fixture(t);
  const first = await send("first");
  approval(first.turnId);
  assert.equal(pool.getSessionStatus(threadId).status, "waiting");
  notify("serverRequest/resolved", { requestId: 9001 });
  assert.equal(pool.getSessionStatus(threadId).status, "waiting");
  notify("serverRequest/resolved", { requestId: 9000 });
  assert.equal(pool.getSessionStatus(threadId).status, "busy");
  complete();
  await flush();
  assert.equal(pool.getSessionStatus(threadId).status, "idle");
  assert.equal(calls("thread/unsubscribe").length, 1);
});

test("an old approval cannot become an approval for a different turn on the same thread", async (t) => {
  const { send, complete, pool, approval, threadId } = fixture(t);
  const first = await send("first");
  complete();
  await send("second");
  approval(first.turnId);
  assert.equal(pool.getSessionStatus(threadId).status, "busy");
});

test("a start cannot overtake a pending handoff while server still reports the prior turn active", async (t) => {
  const { send, pool, state, calls } = fixture(t);
  await send("first");
  await pool.cancelTurn({ taskId: "first" }); // Interrupt ack without a terminal event.
  assert.ok(state.active);
  await assert.rejects(send("second"), /previous turn still active/i);
  assert.equal(calls("turn/start").length, 1);
  state.active = false;
  await send("retry");
  assert.equal(calls("turn/start").length, 2);
});

test("a pending direct queue request cannot divert an explicit steer to the next turn", async (t) => {
  const { send, complete, pool, threadId, calls } = fixture(t);
  await send("first");
  const queued = send("second", "queue");
  const steer = pool.steerTurn({ threadId, taskId: "steer", prompt: "for first" });
  await flush();
  assert.equal(calls("turn/start").length, 1);
  assert.equal(calls("turn/steer")[0]?.params.expectedTurnId, "turn-1");
  complete();
  await Promise.all([queued, steer]);
  assert.equal(calls("turn/start").length, 2);
});
