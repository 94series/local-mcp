import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";

import { childEnvironment } from "../../core/config.js";
import { isBrowserAppWindow, listAllDesktopWindows, matchDesktopWindow } from "../cua-push.js";
import { isPidAlive, killProcessTree, resolveCliInvocation } from "../process-utils.js";
import { sanitizeSensitiveText } from "../store.js";
import { detectQuotaSignal, formatQuotaSystemMessage, formatUnverifiedResultMessage, isStderrErrorDiagnostic } from "../quota-signal.js";
import { appendTaskLogEvent, createTaskDiskLogger } from "../task-log.js";
import { PLATFORM } from "./bin-resolve.js";

const execFileAsync = promisify(execFile);
const activeSpawnedTaskIds = new Set();

export function createWindowProbeState(engine, { cuaClient } = {}) {
  let cached = { detected: false, title: "", pid: 0, isBrowser: false };
  return {
    get() {
      return cached;
    },
    async refresh({ force = false } = {}) {
      try {
        const windows = await listAllDesktopWindows({ cuaClient, force });
        const win = matchDesktopWindow(engine, windows);
        cached = win
          ? {
              detected: true,
              title: String(win.title || ""),
              pid: Number(win.pid) || 0,
              isBrowser: isBrowserAppWindow(win),
            }
          : { detected: false, title: "", pid: 0, isBrowser: false };
      } catch {
        cached = { detected: false, title: "", pid: 0, isBrowser: false };
      }
      return cached;
    },
  };
}

export async function execCliCommand(bin, args, { cwd, timeoutMs = 20_000, env } = {}) {
  const resolved = resolveCliInvocation(bin, args, childEnvironment(env));
  const { stdout, stderr } = await execFileAsync(resolved.bin, resolved.args, {
    cwd: cwd || process.cwd(),
    env: resolved.env,
    timeout: timeoutMs,
    maxBuffer: 4 * 1024 * 1024,
    windowsHide: true,
  });
  return {
    stdout: sanitizeSensitiveText(String(stdout || "")),
    stderr: sanitizeSensitiveText(String(stderr || "")),
  };
}

export function spawnAsyncCli({
  bin,
  args,
  cwd,
  env,
  taskId,
  store,
  homeDir = "",
  logDir = "",
  parseLine,
  parseStderr = false,
  wholeDocument = false,
  timeoutMs = 0,
  onDone,
}) {
  const resolved = resolveCliInvocation(bin, args, childEnvironment(env));
  const resolvedCwd = cwd || process.cwd();
  const child = spawn(resolved.bin, resolved.args, {
    cwd: resolvedCwd,
    shell: false,
    detached: PLATFORM !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
    env: resolved.env,
  });

  if (!taskId) {
    child.stdout?.resume();
    child.stderr?.resume();
    child.on("error", () => {});
    return child;
  }
  const diskLogger = createTaskDiskLogger({
    taskId,
    bin: resolved.bin,
    args: resolved.args,
    cwd: resolvedCwd,
    store,
    homeDir,
    logDir,
  });
  activeSpawnedTaskIds.add(taskId);
  diskLogger.logStart({ pid: child.pid || null });
  store.updateTask(taskId, {
    pid: child.pid || null,
    status: "working",
    ...(diskLogger.logPath ? { logPath: diskLogger.logPath } : {}),
  });

  let stdoutBuf = "";
  let stderrBuf = "";
  let stderrReceivedAtMs = null;
  const state = { sessionId: "", finalMessage: "", abortError: "" };
  let flushedFinalMessage = "";
  let aborted = false;
  let timeoutTimer = null;

  const flushLiveFinalMessage = ({ trimEnd = false } = {}) => {
    const rawMsg = sanitizeSensitiveText(state.finalMessage || "").trimStart();
    const nextMsg = trimEnd ? rawMsg.trimEnd() : rawMsg;
    if (!nextMsg || nextMsg === flushedFinalMessage) return;
    if (nextMsg.startsWith(flushedFinalMessage)) {
      const delta = nextMsg.slice(flushedFinalMessage.length);
      if (delta) store.appendTaskOutput(taskId, delta);
    } else {
      const sep = flushedFinalMessage ? "\n\n" : "";
      store.appendTaskOutput(taskId, `${sep}${nextMsg}`);
    }
    flushedFinalMessage = nextMsg;
  };

  const clearTimer = () => {
    if (timeoutTimer) {
      clearTimeout(timeoutTimer);
      timeoutTimer = null;
    }
  };

  const checkAbort = () => {
    if (aborted || !state.abortError) return false;
    aborted = true;
    clearTimer();
    const msg = sanitizeSensitiveText(state.abortError).trim();
    diskLogger.logEvent("abort", msg);
    const cur = store.getTask(taskId);
    if (cur && cur.status !== "cancelled") {
      if (state.quotaSignal) store.appendTaskOutput(taskId, `\n[system] ${msg}\n`);
      store.updateTask(taskId, {
        status: "failed",
        statusMessage: msg,
        sessionId: state.sessionId || cur.sessionId,
        pid: null,
        ...(diskLogger.logPath ? { logPath: diskLogger.logPath } : {}),
        error: { code: -32000, message: msg, ...(state.quotaSignal ? { quota: state.quotaSignal } : {}) },
      });
    }
    try { child.kill(); } catch {}
    if (child.pid) {
      void killProcessTree(child.pid).catch(() => {});
    }
    return true;
  };

  if (Number(timeoutMs) > 0) {
    timeoutTimer = setTimeout(() => {
      state.abortError = state.abortError || `CLI process timed out after ${timeoutMs}ms`;
      checkAbort();
    }, Number(timeoutMs));
    timeoutTimer.unref?.();
  }

  let sessionIdPersisted = false;
  const checkQuota = (line, errorContext, receivedAtMs = null) => {
    const task = store.getTask(taskId);
    const signal = detectQuotaSignal(line, { engine: task?.engine, model: task?.model, errorContext, nowMs: receivedAtMs });
    if (!signal) return;
    state.quotaSignal = signal;
    state.abortError = formatQuotaSystemMessage(signal);
  };
  const handleStdout = (text) => {
    diskLogger.writeChunk("stdout", text);
    if (aborted) return;
    stdoutBuf += text;
    if (wholeDocument) return;
    const lines = stdoutBuf.split(/\r?\n/);
    stdoutBuf = lines.pop() ?? "";
    for (const line of lines) {
      checkQuota(line, false, Date.now());
      if (checkAbort()) return;
      if (parseLine) parseLine(line, state, "stdout");
      if (checkAbort()) return;
      flushLiveFinalMessage();
    }
    if (state.sessionId && !sessionIdPersisted) {
      const cur = store.getTask(taskId);
      if (cur) {
        if (!cur.sessionId) {
          store.updateTask(taskId, { sessionId: state.sessionId });
        }
        sessionIdPersisted = true;
      }
    }
    flushLiveFinalMessage();
  };

  const handleStderr = (text) => {
    diskLogger.writeChunk("stderr", text);
    if (aborted) return;
    stderrReceivedAtMs = Date.now();
    stderrBuf += text;
    const lines = stderrBuf.split(/\r?\n/);
    stderrBuf = lines.pop() ?? "";
    for (const line of lines) {
      if (isStderrErrorDiagnostic(line)) checkQuota(line, true, stderrReceivedAtMs);
      if (checkAbort()) return;
      if (parseStderr && parseLine) parseLine(line, state, "stderr");
      if (checkAbort()) return;
    }
  };

  child.stdout?.setEncoding("utf8");
  child.stdout?.on("data", handleStdout);
  if (child.stderr) {
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", handleStderr);
  } else {
    child.stderr?.resume();
  }

  child.once("error", (err) => {
    clearTimer();
    activeSpawnedTaskIds.delete(taskId);
    diskLogger.logEvent("error", err.message);
    if (aborted) return;
    store.updateTask(taskId, {
      status: "failed",
      statusMessage: err.message,
      ...(diskLogger.logPath ? { logPath: diskLogger.logPath } : {}),
      error: { code: -32000, message: err.message },
      pid: null,
    });
  });

  child.once("close", (code, signal) => {
    clearTimer();
    diskLogger.logExit({ code, signal });
    activeSpawnedTaskIds.delete(taskId);
    if (!aborted && stdoutBuf.trim()) {
      checkQuota(stdoutBuf.trim(), false);
      if (parseLine && !state.abortError) parseLine(stdoutBuf.trim(), state, "stdout");
    }
    if (!aborted && stderrBuf.trim()) {
      if (isStderrErrorDiagnostic(stderrBuf)) checkQuota(stderrBuf.trim(), true, stderrReceivedAtMs);
      if (parseStderr && parseLine && !state.abortError) parseLine(stderrBuf.trim(), state, "stderr");
    }
    if (checkAbort()) {
      if (onDone) onDone(code);
      return;
    }
    const latest = store.getTask(taskId);
    if (!latest || latest.status === "cancelled" || latest.status === "failed") {
      if (onDone) onDone(code);
      return;
    }
    if (code === 0) {
      flushLiveFinalMessage({ trimEnd: true });
      const message = sanitizeSensitiveText(state.finalMessage || "").trim();
      if (!message) {
        const msg = formatUnverifiedResultMessage(latest.engine);
        store.appendTaskOutput(taskId, `\n[system] ${msg}\n`);
        store.updateTask(taskId, { status: "failed", statusMessage: msg, pid: null, error: { code: -32000, message: msg } });
        if (onDone) onDone(code);
        return;
      }
      const summaryTruncated = message.length > 2000;
      const summary = summaryTruncated ? `... (truncated) ${message.slice(-1980)}` : message;
      store.updateTask(taskId, {
        status: "completed",
        statusMessage: "CLI agent completed",
        sessionId: state.sessionId || latest.sessionId,
        pid: null,
        result: {
          summary,
          ...(summaryTruncated ? { summaryTruncated: true } : {}),
          exitCode: 0,
          sessionId: state.sessionId || latest.sessionId || undefined,
        },
      });
    } else {
      const errMsg = `CLI exited with code ${code ?? 1}`;
      store.updateTask(taskId, {
        status: "failed",
        statusMessage: errMsg,
        sessionId: state.sessionId || latest.sessionId,
        pid: null,
        error: { code: -32000, message: errMsg, data: { exitCode: code ?? 1 } },
      });
    }
    if (onDone) onDone(code);
  });

  return child;
}

export function createCliProcessInspector(processLabel) {
  return async function inspect(task) {
    if (task?.taskId && activeSpawnedTaskIds.has(task.taskId)) {
      return null;
    }
    if (task.status === "working" && task.pid && !isPidAlive(task.pid)) {
      return {
        status: "failed",
        statusMessage: `${processLabel} exited unexpectedly`,
        error: { code: -32000, message: `${processLabel} is no longer running.` },
      };
    }
    return null;
  };
}

export function createCliProcessCanceller({ remoteStopFromPid = false } = {}) {
  return async function cancel(task, reason = "") {
    const killed = task.pid ? await killProcessTree(task.pid) : false;
    if (task?.logPath) {
      appendTaskLogEvent(task.logPath, "cancel", reason || "Cancelled by caller");
    }
    return {
      processKilled: killed,
      remoteStopSupported: remoteStopFromPid ? Boolean(task.pid) : true,
    };
  };
}

export function formatCuaDispatchResult(cuaRes) {
  return {
    status: "working",
    statusMessage: cuaRes.output,
    remoteStopSupported: false,
    transport: "cua_ui",
    foregroundVisible: cuaRes?.foregroundVisible !== undefined ? Boolean(cuaRes.foregroundVisible) : true,
    initialOutput: cuaRes.output,
    needsResultVerification: true,
  };
}
