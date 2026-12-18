import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";

import { sanitizeSensitiveText } from "../store.js";
import { isUuid } from "./bin-resolve.js";
import { execCliCommand } from "./cli-runner.js";
import { createJsonlRpcProcess } from "./jsonl-rpc.js";

export const DESKTOP_WAKE = "codex_desktop_wake";
const CLAIM_TIMEOUT_MS = 90_000;
const STOP_HINT = "Cannot confirm interruption. Stop this turn in Codex Desktop. Tracking continues.";

async function desktopRunning(platform) {
  if (platform === "darwin") {
    const { stdout } = await execCliCommand("/bin/ps", ["-ax", "-o", "comm="]);
    return /\/(?:Codex|ChatGPT)\.app\/Contents\/MacOS\/(?:Codex|ChatGPT)$/m.test(stdout);
  }
  if (platform !== "win32") return false;
  const command = [
    "$session = (Get-Process -Id $PID).SessionId",
    "Get-Process -Name ChatGPT,Codex -ErrorAction SilentlyContinue |",
    "Where-Object { $_.SessionId -eq $session -and $_.Path -match '\\\\(?:OpenAI\\.Codex_[^\\\\]+\\\\app|Codex)\\\\(?:ChatGPT|Codex)\\.exe$' } |",
    "Select-Object -First 1 -ExpandProperty Id",
  ].join("\n");
  const { stdout } = await execCliCommand("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], { timeoutMs: 5000 });
  return /^\d+$/.test(stdout.trim());
}

export async function wakeDesktopThread(threadId, platform, config) {
  if (!isUuid(threadId)) throw new Error("Invalid Codex thread id");
  const target = "codex://threads/wake/" + threadId;
  if (platform === "darwin") return execCliCommand("/usr/bin/open", ["-g", target]);
  if (platform !== "win32") throw new Error("Unsupported desktop platform");
  const { openWin32TargetBackground } = await import("../../tools/window-capture.js");
  const { runPowerShell } = await import("../../tools/system.js");
  return openWin32TargetBackground({ target, isUrl: true, config, runPowerShellFn: runPowerShell });
}

function history(home, read) {
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
  const db = new DatabaseSync(path.join(home, "thread_history_1.sqlite"), { readOnly: true });
  try {
    return read(db);
  } finally {
    db.close();
  }
}

// Another server's thread/turns/list can report "interrupted" for a live turn.
// Read the desktop's persisted turn and match our message, never the latest turn.
export function readDesktopTurn(home, threadId, clientId) {
  return history(home, (db) => {
    const row = db.prepare(
      "SELECT t.turn_id, t.status, t.error_json FROM thread_turns t JOIN thread_items i " +
      "ON t.thread_id=i.thread_id AND t.turn_id=i.turn_id WHERE i.thread_id=? AND i.item_type='userMessage' " +
      "AND json_extract(i.item_json, '$.clientId')=? LIMIT 1"
    ).get(threadId, clientId);
    if (!row) return null;
    const result = { id: row.turn_id, status: row.status };
    if (row.status === "failed" && row.error_json) result.error = JSON.parse(row.error_json)?.message;
    if (row.status === "completed") {
      const messages = db.prepare(
        "SELECT item_json FROM thread_items WHERE thread_id=? AND turn_id=? AND item_type='agentMessage' ORDER BY rollout_ordinal DESC"
      ).all(threadId, row.turn_id).map((item) => JSON.parse(item.item_json));
      result.text = (messages.find((item) => item.phase === "final_answer") || messages[0])?.text;
    }
    return result;
  });
}

async function withServer(options, fn) {
  const rpc = createJsonlRpcProcess({ ...options, args: ["app-server"], defaultTimeoutMs: 12_000 });
  try {
    await rpc.request("initialize", {
      clientInfo: { name: "local_mcp_desktop", version: "1.0.0" },
      capabilities: { experimentalApi: true },
    });
    rpc.notify("initialized", {});
    return await fn(rpc);
  } finally {
    await rpc.close();
  }
}

async function supportsQueue(rpc) {
  // Intentionally omit all required parameters. This cannot enqueue a message.
  try {
    await rpc.request("thread/queue/add", {});
  } catch (err) {
    return [-32600, -32602].includes(err.code) && /missing field .threadId./i.test(err.message);
  }
  return false;
}

function failure(message) {
  const statusMessage = sanitizeSensitiveText(message);
  return { status: "failed", statusMessage, error: { code: -32000, message: statusMessage } };
}

export function createDesktopDispatch({
  config, env, homeDir, findBin, platform = process.platform, online = desktopRunning,
  wake = wakeDesktopThread, server = withServer, read = readDesktopTurn,
}) {
  const home = path.resolve(homeDir, ".codex");
  const options = () => ({ bin: findBin(), cwd: homeDir, env });
  const active = new Map();
  function track(task, taskId) {
    const until = task?.ttlMs && task.createdAt ? Date.parse(task.createdAt) + task.ttlMs : Infinity;
    active.set(task.sessionId, { taskId, until });
  }

  function sessions() {
    for (const [id, { until }] of active) {
      if (Date.now() >= until) active.delete(id);
    }
    return active;
  }

  async function enqueueAndWake({ threadId, opts, prompt, taskId, store, checkQueueSupport = false }) {
    const clientId = randomUUID();
    const meta = {
      sessionId: threadId, transport: DESKTOP_WAKE, foregroundVisible: false, remoteStopSupported: false,
      desktopMessageId: clientId, desktopQueuedAt: Date.now(),
    };
    let statusMessage = "Waiting for Codex Desktop";
    let submitted = false;
    let unsupported = false;
    try {
      await server(opts, async (rpc) => {
        if (checkQueueSupport && !await supportsQueue(rpc)) {
          unsupported = true;
          return;
        }
        // Once submission starts, neither exec nor turn/start is a safe fallback.
        store?.updateTask(taskId, meta);
        submitted = true;
        const { queuedSubmission } = await rpc.request("thread/queue/add", {
          threadId, clientUserMessageId: clientId, input: [{ type: "text", text: prompt }],
        });
        meta.desktopQueueId = queuedSubmission.id;
        store?.updateTask(taskId, { desktopQueueId: meta.desktopQueueId });
      });
    } catch (err) {
      if (!submitted || typeof err.code === "number") throw err;
      statusMessage = "Queue acknowledgement unknown. Tracking the original message without resending.";
    }
    if (unsupported) return { fallbackReason: "queue_unsupported" };
    track(store?.getTask?.(taskId) || meta, taskId);
    try {
      await wake(threadId, platform, config);
    } catch (err) {
      statusMessage = sanitizeSensitiveText("Wake failed. Checking desktop queue: " + err.message);
    }
    return { ...meta, delivered: Boolean(meta.desktopQueueId), queued: true, status: "working", statusMessage };
  }

  async function checkDesktopReady() {
    if (!["darwin", "win32"].includes(platform)) return "unsupported_platform";
    if (homeDir !== os.homedir() || (env.CODEX_HOME && path.resolve(env.CODEX_HOME) !== home)) {
      return "custom_codex_home";
    }
    if (!await online(platform).catch(() => false)) return "desktop_offline";
    try {
      read(home, randomUUID(), randomUUID());
    } catch {
      return "desktop_history_unavailable";
    }
    return "";
  }

  async function dispatch({ cwd, title, prompt, taskId, store }) {
    const notReady = await checkDesktopReady();
    if (notReady) return { fallbackReason: notReady };
    const opts = { ...options(), cwd: cwd || homeDir };
    // A loaded thread consumes its own queue. Close its creator before enqueueing.
    const threadId = await server(opts, async (rpc) => {
      if (!await supportsQueue(rpc)) return null;
      const { thread } = await rpc.request("thread/start", {
        cwd: opts.cwd, ephemeral: false, threadSource: "user", historyMode: "paginated",
      });
      if (!isUuid(thread?.id)) throw new Error("Invalid Codex desktop thread id");
      await rpc.request("thread/name/set", { threadId: thread.id, name: title.trim() || "LocalMCP" });
      return thread.id;
    });
    if (!threadId) return { fallbackReason: "queue_unsupported" };
    return enqueueAndWake({ threadId, opts, prompt, taskId, store, checkQueueSupport: false });
  }

  async function pushExisting({ threadId, cwd, prompt, taskId, store }) {
    if (!isUuid(threadId)) return { fallbackReason: "invalid_thread_id" };
    const notReady = await checkDesktopReady();
    if (notReady) return { fallbackReason: notReady };
    const opts = { ...options(), cwd: cwd || homeDir };
    return enqueueAndWake({ threadId, opts, prompt, taskId, store, checkQueueSupport: true });
  }

  async function inspect(task) {
    const elapsed = Date.now() - task.desktopQueuedAt;
    if (task.ttlMs && Date.now() + 2000 >= Date.parse(task.createdAt) + task.ttlMs) {
      active.delete(task.sessionId);
      return failure("Desktop tracking timed out. Check the original thread before retrying.");
    }
    let turn;
    try {
      turn = read(home, task.sessionId, task.desktopMessageId);
    } catch (err) {
      if (elapsed < CLAIM_TIMEOUT_MS) return null;
      active.delete(task.sessionId);
      return failure("Cannot read Codex desktop history: " + err.message);
    }
    if (!turn && elapsed < Math.min(CLAIM_TIMEOUT_MS, (task.ttlMs || Infinity) / 2)) return null;
    if (turn?.status === "inProgress") {
      track(task, task.taskId);
      return task.desktopTurnId ? null : {
        desktopTurnId: turn.id, statusMessage: "Running in Codex Desktop", remoteStopSupported: false,
      };
    }
    active.delete(task.sessionId);
    if (!turn) {
      const cancelled = await cancel(task, { queueOnly: true });
      if (cancelled.ok) return failure("Desktop did not claim the queued message. Removed from queue.");
      if (read(home, task.sessionId, task.desktopMessageId)) return null;
      return failure("Desktop did not acknowledge the message. Check the queue before retrying.");
    }
    if (turn.status === "interrupted" || turn.status === "cancelled") {
      return { status: "cancelled", statusMessage: "Interrupted in Codex Desktop" };
    }
    if (turn.status !== "completed") return failure(turn.error || "Codex Desktop turn failed");
    const summary = sanitizeSensitiveText(turn.text || "").trim();
    if (!summary) return failure("Codex Desktop completed without an agent response");
    return { status: "completed", statusMessage: "Codex Desktop completed", result: { summary, sessionId: task.sessionId } };
  }

  async function cancel(task, { queueOnly = false } = {}) {
    const threadId = task.sessionId;
    const current = () => read(home, threadId, task.desktopMessageId);
    let stopped = false;
    try {
      stopped = await server(options(), async (rpc) => {
        const turn = current();
        if (!turn && task.desktopMessageId) {
          const { data } = await rpc.request("thread/queue/list", { threadId });
          const queued = data.find((q) => q.clientUserMessageId === task.desktopMessageId);
          if (!queued || (task.desktopQueueId && queued.id !== task.desktopQueueId)) return false;
          const { deleted } = await rpc.request("thread/queue/delete", { threadId, queuedSubmissionId: queued.id });
          return deleted === true && !current();
        }
        if (queueOnly) return false;
        if (turn?.status === "inProgress") await rpc.request("turn/interrupt", { threadId, turnId: turn.id });
        return ["interrupted", "cancelled"].includes(current()?.status);
      });
    } catch {
      // An independent server may not own the desktop turn.
    }
    if (stopped) active.delete(threadId);
    return { ok: stopped, processKilled: false, remoteStopSupported: stopped, ...(!stopped ? { warning: STOP_HINT } : {}) };
  }

  return { dispatch, pushExisting, inspect, cancel, sessions };
}
