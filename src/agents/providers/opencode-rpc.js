import { spawn } from "node:child_process";
import os from "node:os";

import { childEnvironment } from "../../core/config.js";
import { killProcessTree, resolveCliInvocation } from "../process-utils.js";
import { sanitizeSensitiveText } from "../store.js";
import { detectQuotaSignal, formatQuotaSystemMessage, formatUnverifiedResultMessage } from "../quota-signal.js";
import { createTaskDiskLogger } from "../task-log.js";

const SERVER_START_TIMEOUT_MS = 12_000;
const URL_LINE_RE = /(https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d+)/i;

function extractOpenCodeModel(model) {
  const clean = String(model || "").trim();
  if (!clean || !clean.includes("/")) return undefined;
  const idx = clean.indexOf("/");
  const providerID = clean.slice(0, idx).trim();
  const modelID = clean.slice(idx + 1).trim();
  return providerID && modelID ? { providerID, modelID } : undefined;
}

export function buildOpenCodeAuthHeaders(
  env = process.env,
  {
    passwordEnvKeys = ["OPENCODE_SERVER_PASSWORD"],
    usernameEnvKeys = ["OPENCODE_SERVER_USERNAME"],
    defaultUsername = "opencode",
  } = {}
) {
  let password = "";
  for (const key of passwordEnvKeys) {
    const val = String(env?.[key] || "").trim();
    if (val) {
      password = val;
      break;
    }
  }
  if (!password) return {};
  let username = defaultUsername;
  for (const key of usernameEnvKeys) {
    const val = String(env?.[key] || "").trim();
    if (val) {
      username = val;
      break;
    }
  }
  const token = Buffer.from(`${username}:${password}`, "utf8").toString("base64");
  return { authorization: `Basic ${token}` };
}

/**
 * Manage a persistent `opencode serve` (or OpenCode-fork `mimo serve`) process,
 * SSE `/event` stream consumer, async prompt dispatch, and bidirectional `/permission/:id/reply` resolution.
 */
export function createOpenCodeRpcRuntime({
  env = process.env,
  homeDir = os.homedir(),
  fetchImpl = null,
  spawnServer = null,
  onApprovalRequired = null,
  engine = "opencode",
  label = "OpenCode",
  transport = "opencode_http",
  directoryHeader = "x-opencode-directory",
  passwordEnvKeys = ["OPENCODE_SERVER_PASSWORD"],
  usernameEnvKeys = ["OPENCODE_SERVER_USERNAME"],
  defaultUsername = "opencode",
  serverServeArgs = ["serve", "--hostname", "127.0.0.1", "--port", "0"],
} = {}) {
  const buildAuthHeaders = (targetEnv = env) =>
    buildOpenCodeAuthHeaders(targetEnv, { passwordEnvKeys, usernameEnvKeys, defaultUsername });
  const steerStrategyName = transport === "mimo_http" ? "mimo_prompt_async" : "opencode_prompt_async";
  const runFetch = typeof fetchImpl === "function" ? fetchImpl : fetch;
  const managedServers = new Map();
  const serverStartPromises = new Map();
  let sseController = null;
  let sseBaseUrl = "";
  let sseTask = null;
  let closing = false;
  let approvalHandler = typeof onApprovalRequired === "function" ? onApprovalRequired : null;

  const activeRunsByTaskId = new Map();
  const activeRunsBySessionId = new Map();
  const pendingPermissions = new Map();

  function resolveServerEnvKey(envOverride = null) {
    const rawDataHome = String(envOverride?.XDG_DATA_HOME || env?.XDG_DATA_HOME || "").trim();
    if (!rawDataHome) return "default";
    return os.platform() === "win32" ? rawDataHome.toLowerCase() : rawDataHome;
  }

  function pickAnyActiveServerUrl() {
    for (const s of managedServers.values()) {
      if (s && !s.exited && s.baseUrl) return s.baseUrl;
    }
    return "";
  }

  function findServerByUrl(baseUrl) {
    const clean = String(baseUrl || "").replace(/\/+$/, "");
    for (const s of managedServers.values()) {
      if (s && !s.exited && String(s.baseUrl || "").replace(/\/+$/, "") === clean) {
        return s;
      }
    }
    return null;
  }

  function findServerPidByUrl(baseUrl) {
    return findServerByUrl(baseUrl)?.child?.pid || null;
  }

  function setApprovalHandler(fn) {
    approvalHandler = typeof fn === "function" ? fn : null;
  }

  function finishRun(run, patch = {}) {
    if (!run || run.settled) return;
    run.settled = true;
    activeRunsByTaskId.delete(run.taskId);
    if (run.sessionId && activeRunsBySessionId.get(run.sessionId) === run) {
      activeRunsBySessionId.delete(run.sessionId);
    }
    const summary = sanitizeSensitiveText(run.outputText || "").trim();
    const quota = patch.quota || (patch.error ? detectQuotaSignal(patch.error, { engine, model: run.store?.getTask?.(run.taskId)?.model, errorContext: true }) : null);
    const empty = (patch.status || "completed") === "completed" && !summary;
    const status = empty ? "failed" : patch.status || "completed";
    const systemMessage = quota ? formatQuotaSystemMessage(quota) : empty ? formatUnverifiedResultMessage(label) : "";
    if (systemMessage) run.store?.appendTaskOutput?.(run.taskId, `\n[system] ${systemMessage}\n`);
    if (run.store && run.taskId) {
      run.store.updateTask(run.taskId, {
        status,
        statusMessage: systemMessage || patch.statusMessage || (status === "completed" ? `${label} turn completed` : `${label} turn stopped`),
        inputRequests: {},
        ...(run.sessionId ? { sessionId: run.sessionId } : {}),
        ...(status === "completed"
          ? { result: { summary: summary || `${label} turn completed.`, ...(run.sessionId ? { sessionId: run.sessionId } : {}) } }
          : {}),
        ...(systemMessage ? { error: { code: -32000, message: systemMessage, ...(quota ? { quota } : {}) } } : patch.error ? { error: patch.error } : {}),
      });
    }
    run.diskLogger?.logExit?.({ code: status === "failed" ? 1 : 0, status });
    run.settleResolve?.(status);
  }

  function handleSseEvent(rawEvent) {
    if (!rawEvent || typeof rawEvent !== "object") return;
    const evt = rawEvent.payload && typeof rawEvent.payload === "object" ? rawEvent.payload : rawEvent;
    const type = String(evt.type || "").trim();
    const props = evt.properties && typeof evt.properties === "object" ? evt.properties : evt.data && typeof evt.data === "object" ? evt.data : {};
    const sid = String(
      props.sessionID ||
        props.sessionId ||
        props.part?.sessionID ||
        props.part?.sessionId ||
        props.info?.sessionID ||
        props.info?.id ||
        rawEvent.sessionID ||
        ""
    ).trim();
    const run = sid ? activeRunsBySessionId.get(sid) : null;
    if (!run || run.settled) return;

    if (type === "message.part.delta" && typeof props.delta === "string") {
      if (props.field && props.field !== "text") return;
      const clean = sanitizeSensitiveText(props.delta);
      if (clean) {
        run.outputText += clean;
        run.store?.appendTaskOutput?.(run.taskId, clean);
        run.diskLogger?.writeChunk?.("stdout", clean);
      }
      return;
    }

    if (type === "message.part.updated" && props.part && typeof props.part === "object") {
      const part = props.part;
      if (part.type === "text" && typeof part.text === "string") {
        const partId = String(part.id || "default");
        const prevLen = run.partLengths.get(partId) || 0;
        if (part.text.length > prevLen) {
          const delta = sanitizeSensitiveText(part.text.slice(prevLen));
          run.partLengths.set(partId, part.text.length);
          if (delta) {
            run.outputText += delta;
            run.store?.appendTaskOutput?.(run.taskId, delta);
            run.diskLogger?.writeChunk?.("stdout", delta);
          }
        }
      } else if (part.type === "tool" && part.tool) {
        run.diskLogger?.writeChunk?.("stdout", `[tool:${part.tool}] ${part.state?.status || "running"}\n`);
      }
      return;
    }

    if (type === "permission.asked" || type === "permission.updated") {
      const requestId = String(props.id || props.permissionID || `oc_perm_${Date.now()}`).trim();
      const permTitle = sanitizeSensitiveText(
        String(props.title || props.permission || props.message || `${label} permission requested`)
      );
      if (run.permissionMode === "auto") {
        const dirQuery = run.cwd ? `?directory=${encodeURIComponent(run.cwd)}` : "";
        run.diskLogger?.logEvent?.("approval_auto_approved", permTitle);
        void runFetch(`${run.baseUrl}/permission/${encodeURIComponent(requestId)}/reply${dirQuery}`, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json", ...buildAuthHeaders(env) },
          body: JSON.stringify({ reply: "once" }),
        })
          .then((res) => {
            if (res && (res.status === 404 || res.status === 405)) {
              return runFetch(
                `${run.baseUrl}/session/${encodeURIComponent(run.sessionId)}/permissions/${encodeURIComponent(requestId)}${dirQuery}`,
                {
                  method: "POST",
                  headers: { "content-type": "application/json", accept: "application/json", ...buildAuthHeaders(env) },
                  body: JSON.stringify({ response: "once" }),
                }
              );
            }
            return res;
          })
          .catch(() => {});
        return;
      }
      const patterns = Array.isArray(props.patterns)
        ? props.patterns.map((p) => sanitizeSensitiveText(String(p)))
        : props.pattern
        ? [sanitizeSensitiveText(String(props.pattern))]
        : [];
      const pendingPerm = {
        requestId,
        sessionId: run.sessionId,
        engine,
        kind: /edit|write/i.test(permTitle) ? "edit" : "execute",
        title: permTitle,
        locations: patterns,
        options: [
          { optionId: "allow_once", name: "Allow", kind: "allow_once" },
          { optionId: "deny", name: "Deny", kind: "reject_once" },
        ],
      };
      pendingPermissions.set(run.taskId, {
        taskId: run.taskId,
        requestId,
        sessionId: run.sessionId,
        baseUrl: run.baseUrl,
        cwd: run.cwd,
      });
      run.store?.updateTask?.(run.taskId, {
        status: "input_required",
        statusMessage: `${label} permission requested: ${permTitle}`,
        inputRequests: { acp_permission: pendingPerm },
      });
      run.diskLogger?.logEvent?.("approval_requested", permTitle);
      const taskSnap = run.store?.getTask?.(run.taskId) || {
        taskId: run.taskId,
        engine,
        sessionId: run.sessionId,
        inputRequests: { acp_permission: pendingPerm },
      };
      approvalHandler?.(taskSnap, pendingPerm);
      return;
    }

    if (type === "session.status" && props.status?.type === "idle") {
      finishRun(run, { status: "completed", statusMessage: `${label} session completed` });
      return;
    }

    if (type === "session.idle" || type === "session.execution.succeeded") {
      finishRun(run, { status: "completed", statusMessage: `${label} session completed` });
      return;
    }

    if (type === "session.error" || type === "session.execution.failed" || type === "session.execution.interrupted") {
      const errMsg = sanitizeSensitiveText(
        String(props.error?.data?.message || props.error?.message || props.message || `${label} execution failed`)
      );
      const interrupted = type === "session.execution.interrupted";
      const quota = !interrupted ? detectQuotaSignal(props.error || props, { engine, model: run.store?.getTask?.(run.taskId)?.model, errorContext: true }) : null;
      if (quota) {
        const dirQuery = run.cwd ? `?directory=${encodeURIComponent(run.cwd)}` : "";
        void runFetch(`${run.baseUrl}/session/${encodeURIComponent(run.sessionId)}/abort${dirQuery}`, {
          method: "POST", headers: { accept: "application/json", ...buildAuthHeaders(env) },
        }).catch(() => {});
      }
      finishRun(run, {
        status: interrupted ? "cancelled" : "failed",
        statusMessage: errMsg,
        ...(quota ? { quota } : {}),
        ...(interrupted ? {} : { error: { code: -32000, message: errMsg } }),
      });
    }
  }

  async function ensureEventStream(baseUrl) {
    const cleanUrl = String(baseUrl || "").replace(/\/+$/, "");
    if (!cleanUrl || closing) return false;
    if (sseBaseUrl === cleanUrl && sseController && !sseController.signal.aborted) {
      return true;
    }
    if (sseController) {
      sseController.abort();
      sseController = null;
    }

    const controller = new AbortController();
    sseController = controller;
    sseBaseUrl = cleanUrl;

    let res;
    try {
      res = await runFetch(`${cleanUrl}/event`, {
        method: "GET",
        headers: { accept: "text/event-stream", ...buildAuthHeaders(env) },
        signal: controller.signal,
      });
    } catch {
      if (sseController === controller) {
        sseController = null;
        sseBaseUrl = "";
      }
      return false;
    }

    if (!res?.ok || !res.body) {
      if (sseController === controller) {
        sseController = null;
        sseBaseUrl = "";
      }
      return false;
    }

    sseTask = (async () => {
      const reader = typeof res.body.getReader === "function" ? res.body.getReader() : null;
      const decoder = new TextDecoder();
      let buf = "";
      try {
        if (reader) {
          while (!controller.signal.aborted && !closing) {
            const { value, done } = await reader.read();
            if (done) break;
            buf += decoder.decode(value, { stream: true });
            let idx;
            while ((idx = buf.indexOf("\n\n")) !== -1) {
              const block = buf.slice(0, idx);
              buf = buf.slice(idx + 2);
              const dataLines = block
                .split(/\r?\n/)
                .filter((line) => line.startsWith("data:"))
                .map((line) => line.slice(5).trim())
                .join("\n");
              if (!dataLines) continue;
              try {
                handleSseEvent(JSON.parse(dataLines));
              } catch {}
            }
          }
        } else {
          for await (const chunk of res.body) {
            if (controller.signal.aborted || closing) break;
            buf += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
            let idx;
            while ((idx = buf.indexOf("\n\n")) !== -1) {
              const block = buf.slice(0, idx);
              buf = buf.slice(idx + 2);
              const dataLines = block
                .split(/\r?\n/)
                .filter((line) => line.startsWith("data:"))
                .map((line) => line.slice(5).trim())
                .join("\n");
              if (!dataLines) continue;
              try {
                handleSseEvent(JSON.parse(dataLines));
              } catch {}
            }
          }
        }
      } catch {
        // Closed / aborted cleanly.
      } finally {
        try {
          reader?.releaseLock?.();
        } catch {}
        if (sseController === controller) {
          sseController = null;
          sseBaseUrl = "";
        }
      }
    })();
    return true;
  }

  async function ensureServer({ bin, cwd, env: envOverride = null }) {
    if (closing) throw new Error(`${label} RPC runtime is closed.`);
    const envKey = resolveServerEnvKey(envOverride);
    const existingServer = managedServers.get(envKey);
    if (existingServer && !existingServer.exited && existingServer.baseUrl) {
      return existingServer.baseUrl;
    }
    const existingPromise = serverStartPromises.get(envKey);
    if (existingPromise) return await existingPromise;

    const effectiveEnv =
      envOverride && typeof envOverride === "object"
        ? { ...(env || {}), ...envOverride }
        : env;
    const startPromise = (async () => {
      const resolved = resolveCliInvocation(bin, serverServeArgs, childEnvironment(effectiveEnv));
      const spawnFn =
        typeof spawnServer === "function"
          ? spawnServer
          : ({ command, args, cwd: scwd, env: senv }) =>
              spawn(command, args, {
                cwd: scwd,
                shell: false,
                detached: process.platform !== "win32",
                stdio: ["ignore", "pipe", "pipe"],
                windowsHide: true,
                env: senv,
              });
      const child = spawnFn({ command: resolved.bin, args: resolved.args, cwd: cwd || homeDir, env: resolved.env });
      const state = { baseUrl: "", child, exited: false };

      const baseUrl = await new Promise((resolve, reject) => {
        let settled = false;
        let combined = "";
        const finish = (err, url) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (err) reject(err);
          else resolve(url);
        };
        const timer = setTimeout(() => {
          finish(new Error(`Timed out starting ${label} persistent serve process.`));
        }, SERVER_START_TIMEOUT_MS);
        timer.unref?.();

        const inspectChunk = (chunk) => {
          combined += String(chunk || "");
          const match = combined.match(URL_LINE_RE);
          if (match) {
            finish(null, match[1].replace(/\/+$/, ""));
          }
        };
        child.stdout?.on("data", inspectChunk);
        child.stderr?.on("data", inspectChunk);
        child.once("error", (err) => {
          state.exited = true;
          finish(err instanceof Error ? err : new Error(String(err)));
        });
        child.once("exit", (code) => {
          state.exited = true;
          if (!settled) {
            finish(new Error(`${label} serve exited (${code ?? "null"}): ${sanitizeSensitiveText(combined).slice(0, 300)}`));
          } else if (managedServers.get(envKey) === state) {
            managedServers.delete(envKey);
          }
        });
      });

      state.baseUrl = baseUrl;
      managedServers.set(envKey, state);
      return baseUrl;
    })().finally(() => {
      serverStartPromises.delete(envKey);
    });

    serverStartPromises.set(envKey, startPromise);
    return await startPromise;
  }

  async function dispatchPrompt({
    baseUrl,
    sessionId = "",
    prompt,
    title = "",
    cwd = "",
    model = "",
    mode = "",
    deliveryMode = "auto",
    taskId = "",
    store = null,
    bin = "",
  } = {}) {
    const cleanUrl = String(baseUrl || "").replace(/\/+$/, "");
    const cleanMode = String(mode || "").trim();
    const dirQuery = cwd ? `?directory=${encodeURIComponent(cwd)}` : "";
    const headers = {
      "content-type": "application/json",
      accept: "application/json",
      ...buildAuthHeaders(env),
      ...(cwd ? { [directoryHeader]: cwd } : {}),
    };

    let sid = String(sessionId || "").trim();
    if (!sid) {
      const createRes = await runFetch(`${cleanUrl}/session${dirQuery}`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          ...(title ? { title } : {}),
          ...(cwd ? { directory: cwd } : {}),
        }),
      });
      if (!createRes.ok) {
        throw new Error(`${label} session create failed (HTTP ${createRes.status}).`);
      }
      const created = await createRes.json().catch(() => ({}));
      sid = String(created?.id || created?.sessionID || "").trim();
      if (!sid) {
        throw new Error(`${label} session create did not return session id.`);
      }
    }

    const diskLogger =
      taskId && store
        ? createTaskDiskLogger({
            taskId,
            bin: bin || cleanUrl,
            args: ["serve", "sse"],
            cwd: cwd || homeDir,
            store,
            homeDir,
            transport,
          })
        : null;
    const matchedServer = findServerByUrl(cleanUrl);
    diskLogger?.logStart?.({ pid: matchedServer?.child?.pid || null });

    const existingRun = sid ? activeRunsBySessionId.get(sid) : null;
    if (existingRun && cleanMode) {
      existingRun.permissionMode = cleanMode;
    }
    const ocModelObj = extractOpenCodeModel(model);
    const body = JSON.stringify({
      parts: [{ type: "text", text: prompt }],
      ...(ocModelObj ? { model: ocModelObj } : {}),
      ...(cleanMode === "plan" ? { agent: "plan" } : {}),
    });

    if (existingRun && !existingRun.settled && deliveryMode !== "queue") {
      let msgRes = await runFetch(`${cleanUrl}/session/${encodeURIComponent(sid)}/prompt_async${dirQuery}`, {
        method: "POST",
        headers,
        body,
      });
      if (msgRes.status === 404 || msgRes.status === 405) {
        msgRes = await runFetch(`${cleanUrl}/session/${encodeURIComponent(sid)}/message${dirQuery}`, {
          method: "POST",
          headers,
          body,
        });
      }
      if (!msgRes.ok) {
        const errText = sanitizeSensitiveText(await msgRes.text().catch(() => "")).slice(0, 300);
        throw new Error(errText || `${label} steer prompt failed (HTTP ${msgRes.status}).`);
      }
      if (store && taskId) {
        store.updateTask(taskId, {
          sessionId: sid,
          pid: matchedServer?.child?.pid || null,
          status: "completed",
          statusMessage: `Steered active ${label} session (${sid.slice(0, 8)})`,
          transport,
          foregroundVisible: !matchedServer,
          remoteStopSupported: true,
          result: {
            summary: `Steered active ${label} turn on ${sid}.`,
            sessionId: sid,
            steered: true,
            steerStrategy: steerStrategyName,
            targetTaskId: existingRun.taskId,
          },
          ...(diskLogger?.logPath ? { logPath: diskLogger.logPath } : {}),
        });
      }
      diskLogger?.logExit?.({ code: 0, status: "completed" });
      return {
        sessionId: sid,
        targetTaskId: existingRun.taskId,
        status: "completed",
        statusMessage: `Steered ${label} session (${sid.slice(0, 8)})`,
        remoteStopSupported: true,
        transport,
        foregroundVisible: !matchedServer,
        delivered: true,
        steered: true,
        steerStrategy: steerStrategyName,
      };
    }

    let settleResolve = null;
    const settlePromise = new Promise((r) => {
      settleResolve = r;
    });
    const run = {
      taskId: taskId || `${engine}_sse_${Date.now()}`,
      sessionId: sid,
      baseUrl: cleanUrl,
      cwd,
      permissionMode: cleanMode || "default",
      store,
      diskLogger,
      outputText: "",
      partLengths: new Map(),
      settled: false,
      settleResolve,
      settlePromise,
    };
    activeRunsByTaskId.set(run.taskId, run);
    activeRunsBySessionId.set(sid, run);

    await ensureEventStream(cleanUrl);

    if (store && taskId) {
      store.updateTask(taskId, {
        sessionId: sid,
        pid: matchedServer?.child?.pid || null,
        status: "working",
        statusMessage: `${label} SSE session active (${sid.slice(0, 8)})`,
        transport,
        foregroundVisible: !matchedServer,
        remoteStopSupported: true,
        ...(diskLogger?.logPath ? { logPath: diskLogger.logPath } : {}),
      });
    }

    let msgRes = await runFetch(`${cleanUrl}/session/${encodeURIComponent(sid)}/prompt_async${dirQuery}`, {
      method: "POST",
      headers,
      body,
    });
    if (msgRes.status === 404 || msgRes.status === 405) {
      msgRes = await runFetch(`${cleanUrl}/session/${encodeURIComponent(sid)}/message${dirQuery}`, {
        method: "POST",
        headers,
        body,
      });
    }
    if (!msgRes.ok) {
      const errText = sanitizeSensitiveText(await msgRes.text().catch(() => "")).slice(0, 300);
      finishRun(run, {
        status: "failed",
        statusMessage: errText || `${label} prompt failed (HTTP ${msgRes.status})`,
        error: { code: -32000, message: errText || `${label} HTTP ${msgRes.status}` },
      });
      throw new Error(errText || `${label} prompt failed (HTTP ${msgRes.status}).`);
    }

    return {
      sessionId: sid,
      status: run.settled ? "completed" : "working",
      statusMessage: `${label} session active (${sid.slice(0, 8)})`,
      remoteStopSupported: true,
      transport,
      foregroundVisible: !matchedServer,
      delivered: true,
    };
  }

  function hasActiveSession(sessionId = "") {
    const clean = String(sessionId || "").trim();
    if (!clean) return false;
    const run = activeRunsBySessionId.get(clean);
    return Boolean(run && !run.settled);
  }

  async function getSessionStatus(sessionId = "", { baseUrl = "", cwd = "" } = {}) {
    const cleanSid = String(sessionId || "").trim();
    if (!cleanSid) return { status: "idle", busy: false, waiting: false };
    for (const item of pendingPermissions.values()) {
      if (item.sessionId === cleanSid) {
        return {
          status: "waiting",
          busy: true,
          waiting: true,
          taskId: item.taskId,
          reason: `${label} waiting for permission reply`,
        };
      }
    }
    const run = activeRunsBySessionId.get(cleanSid);
    if (run && !run.settled) {
      return {
        status: "busy",
        busy: true,
        waiting: false,
        taskId: run.taskId,
        reason: `${label} SSE turn active`,
      };
    }
    const cleanUrl = String(baseUrl || sseBaseUrl || pickAnyActiveServerUrl() || "").replace(/\/+$/, "");
    if (cleanUrl) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 1500);
      try {
        const dirQuery = cwd ? `?directory=${encodeURIComponent(cwd)}` : "";
        const res = await runFetch(`${cleanUrl}/session/status${dirQuery}`, {
          method: "GET",
          headers: {
            accept: "application/json",
            ...buildAuthHeaders(env),
            ...(cwd ? { [directoryHeader]: cwd } : {}),
          },
          signal: controller.signal,
        });
        if (res?.ok) {
          const data = await res.json().catch(() => null);
          const entry = data && typeof data === "object" ? data[cleanSid] : null;
          const stType = String(entry?.type || entry?.status || "").toLowerCase();
          if (stType === "busy" || stType === "running" || stType === "retry") {
            return { status: "busy", busy: true, waiting: false, reason: `${label} server status=${stType}` };
          }
        }
      } catch {
        // Ignore status endpoint mismatch on older OpenCode servers.
      } finally {
        clearTimeout(timer);
      }
    }
    return { status: "idle", busy: false, waiting: false };
  }

  async function respondToPermission({ taskId = "", sessionId = "", requestId = "", allow = false } = {}) {
    let pending = taskId ? pendingPermissions.get(taskId) : null;
    if (!pending && (sessionId || requestId)) {
      for (const item of pendingPermissions.values()) {
        if ((requestId && item.requestId === requestId) || (sessionId && item.sessionId === sessionId)) {
          pending = item;
          break;
        }
      }
    }
    if (!pending) return { ok: false, error: `No pending ${label} permission request.` };
    pendingPermissions.delete(pending.taskId);

    const dirQuery = pending.cwd ? `?directory=${encodeURIComponent(pending.cwd)}` : "";
    const reply = allow ? "once" : "reject";
    let res = await runFetch(`${pending.baseUrl}/permission/${encodeURIComponent(pending.requestId)}/reply${dirQuery}`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json", ...buildAuthHeaders(env) },
      body: JSON.stringify({ reply }),
    });
    if (res.status === 404 || res.status === 405) {
      res = await runFetch(
        `${pending.baseUrl}/session/${encodeURIComponent(pending.sessionId)}/permissions/${encodeURIComponent(pending.requestId)}${dirQuery}`,
        {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json", ...buildAuthHeaders(env) },
          body: JSON.stringify({ response: reply }),
        }
      );
    }

    const run = activeRunsByTaskId.get(pending.taskId);
    if (run && !run.settled && run.store) {
      run.store.updateTask(run.taskId, {
        status: "working",
        statusMessage: allow ? `Permission granted; continuing ${label} turn` : "Permission denied",
        inputRequests: {},
      });
    }
    return {
      ok: Boolean(res?.ok),
      taskId: pending.taskId,
      requestId: pending.requestId,
      allow: Boolean(allow),
    };
  }

  async function abortTurn({ taskId = "", sessionId = "", baseUrl = "", cwd = "" } = {}, reason = "Cancelled by caller") {
    let run = taskId ? activeRunsByTaskId.get(taskId) : null;
    if (!run && sessionId) run = activeRunsBySessionId.get(sessionId) || null;
    const sid = run?.sessionId || sessionId || "";
    const pending =
      (taskId ? pendingPermissions.get(taskId) : null) ||
      (sid ? Array.from(pendingPermissions.values()).find((p) => p.sessionId === sid) : null);
    if (pending) {
      pendingPermissions.delete(pending.taskId);
    }
    const cleanUrl = String(run?.baseUrl || baseUrl || sseBaseUrl || pickAnyActiveServerUrl() || "").replace(/\/+$/, "");
    const effectiveCwd = run?.cwd || cwd || "";
    const dirQuery = effectiveCwd ? `?directory=${encodeURIComponent(effectiveCwd)}` : "";
    let aborted = false;
    if (cleanUrl && sid) {
      const res = await runFetch(`${cleanUrl}/session/${encodeURIComponent(sid)}/abort${dirQuery}`, {
        method: "POST",
        headers: {
          accept: "application/json",
          ...buildAuthHeaders(env),
          ...(effectiveCwd ? { [directoryHeader]: effectiveCwd } : {}),
        },
      }).catch(() => null);
      aborted = Boolean(res?.ok || res);
    }
    if (run && !run.settled) {
      if (run.settlePromise) {
        await Promise.race([run.settlePromise, new Promise((r) => setTimeout(r, 1500))]);
      }
      finishRun(run, { status: "cancelled", statusMessage: reason });
    }
    return { ok: Boolean(sid && (aborted || run)), processKilled: Boolean(sid && (aborted || run)), remoteStopSupported: true, transport };
  }

  async function close() {
    closing = true;
    for (const run of Array.from(activeRunsByTaskId.values())) {
      finishRun(run, { status: "cancelled", statusMessage: "Provider closed" });
    }
    pendingPermissions.clear();
    if (sseController) {
      sseController.abort();
      sseController = null;
    }
    if (sseTask) {
      await sseTask.catch(() => {});
      sseTask = null;
    }
    for (const srv of Array.from(managedServers.values())) {
      if (srv?.child?.pid && !srv.exited) {
        await killProcessTree(srv.child.pid).catch(() => {});
      }
    }
    managedServers.clear();
    serverStartPromises.clear();
  }

  return {
    setApprovalHandler,
    getManagedUrl(envOverride = null) {
      const state = managedServers.get(resolveServerEnvKey(envOverride));
      return state && !state.exited ? state.baseUrl : "";
    },
    ensureServer,
    ensureEventStream,
    dispatchPrompt,
    hasActiveSession,
    getSessionStatus,
    respondToPermission,
    abortTurn,
    close,
  };
}
