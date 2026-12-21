import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createBotMemoryDistiller } from "./distill.js";
import { mapBotRuntimeToAvatarState, validateAvatarUpload } from "./avatar.js";

function deliveryResult(delivery) {
  const status = delivery.status === "running" && !delivery.task_id ? "uncertain" : delivery.status;
  return { ok: status !== "failed" && status !== "cancelled" && status !== "uncertain", deduplicated: true, deliveryId: delivery.delivery_id, status, taskId: delivery.task_id };
}

function renderBotContext(store, id) {
  return [["SOUL.md", "SOUL"], ["MEMORY.md", "MEMORY"], ["AGENTS.md", "AGENTS"]]
    .map(([name, label]) => {
      const content = store.readDocument(id, name);
      return content ? `[Bot ${label}]\n${content}` : "";
    }).filter(Boolean).join("\n\n");
}

export function createBotsHttpHandler({ getStore, getOwnerId, getExternalBotAdapter = null, sessionCtl, getTask = () => null, recoverPrivateMemory = null, summarizeMemory = null, resolveAllowedPath = null, broadcastBotUpdate = null, readJsonBody, sendJson }) {
  const distillers = new WeakMap();
  async function normalizeBotCwd(rawCwd) {
    const clean = String(rawCwd || "").trim();
    if (!clean) return "";
    if (typeof resolveAllowedPath === "function") {
      return await resolveAllowedPath(clean, { mustExist: true });
    }
    return clean;
  }
  function scheduleMemoryDistill(store, bot, sessionKey) {
    if (!bot?.guardrails?.autoMemoryEnabled || typeof summarizeMemory !== "function") return;
    let distiller = distillers.get(store);
    if (!distiller) { distiller = createBotMemoryDistiller({ store, summarize: summarizeMemory }); distillers.set(store, distiller); }
    try { store.recordMemoryStatus(bot.botId, "running"); } catch {}
    void distiller.schedule({ botId: bot.botId, sessionKey }).then((result) => {
      const status = result.ok ? "completed" : ["unavailable", "memory_changed", "settings_changed"].includes(result.reason) ? result.reason : "failed";
      try { store.recordMemoryStatus(bot.botId, status); } catch {}
    }).catch(() => {});
  }
  function validateAutoMemory(settings) {
    const engine = String(settings?.defaultDistillEngine || "").trim();
    if (settings?.guardrails?.autoMemoryEnabled && (typeof summarizeMemory !== "function" || !engine || (typeof summarizeMemory.supportsEngine === "function" && !summarizeMemory.supportsEngine(engine)))) {
      throw new Error("Automatic memory requires an available summarizer and a selected engine.");
    }
  }
  async function validatePermissions(permissions, runtime = null, previousPermissions = null) {
    if (!permissions || typeof permissions !== "object" || Array.isArray(permissions) ||
        !permissions.engineModes || typeof permissions.engineModes !== "object" || Array.isArray(permissions.engineModes)) {
      throw new Error("Invalid engine permission configuration.");
    }
    for (const [engine, mode] of Object.entries(permissions.engineModes)) {
      if (previousPermissions?.engineModes && Object.hasOwn(previousPermissions.engineModes, engine) && previousPermissions.engineModes[engine] === mode) continue;
      const sessionId = runtime?.engine === engine && runtime?.sessionId ? `${engine}:${runtime.sessionId}` : "";
      const options = await sessionCtl.getPermissionMode({ engine, id: sessionId });
      if (!options?.available || !options.options?.some((option) => option.id === mode)) {
        throw new Error(`Unsupported or unavailable permission mode for engine '${engine}'.`);
      }
    }
  }
  return async function handleBots(req, res, url, { isOwner = false } = {}) {
    const pathname = url.pathname;
    if (pathname !== "/api/ui/bots" && !pathname.startsWith("/api/ui/bots/")) return false;
    if (!isOwner) {
      sendJson(res, 403, { ok: false, error: "Owner authorization required." });
      return true;
    }
    try {
      if (req.method === "GET" && pathname === "/api/ui/bots/capabilities") {
        const autoMemory = typeof summarizeMemory === "function" && (typeof summarizeMemory.supportsEngine !== "function" || summarizeMemory.supportsEngine("codex"));
        sendJson(res, 200, { ok: true, autoMemory, ...(autoMemory && summarizeMemory.supportsEngine ? { autoMemoryEngines: ["codex"] } : {}) });
        return true;
      }
      if (req.method === "GET" && pathname === "/api/ui/bots/permission-options") {
        const engine = String(url.searchParams.get("engine") || "").trim();
        const sessionId = String(url.searchParams.get("sessionId") || "").trim();
        if (!engine) throw new Error("Engine is required.");
        const result = await sessionCtl.getPermissionMode({ engine, id: sessionId });
        sendJson(res, 200, { ok: true, ...result });
        return true;
      }
      const store = await getStore();
      const avatarMatch = pathname.match(/^\/api\/ui\/bots\/avatars\/([a-f0-9]{16,64}\.(?:png|webp|jpg|jpeg))$/i);
      if (avatarMatch && req.method === "GET") {
        const filename = avatarMatch[1].toLowerCase();
        const filePath = path.join(store.avatarDir, filename);
        let bytes;
        try {
          bytes = readFileSync(filePath);
        } catch {
          sendJson(res, 404, { ok: false, error: "Avatar not found." });
          return true;
        }
        const ext = path.extname(filename).toLowerCase();
        const contentType = ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : "image/jpeg";
        res.writeHead(200, {
          ...(res._lmcpUiHeaders || {}),
          "Content-Type": contentType,
          "Content-Length": String(bytes.length),
          "Cache-Control": "public, max-age=31536000, immutable",
          "Content-Security-Policy": "default-src 'none'",
          "X-Content-Type-Options": "nosniff",
        });
        res.end(bytes);
        return true;
      }
      if (pathname === "/api/ui/bots/avatar-upload" && req.method === "POST") {
        const body = await readJsonBody(req, 2 * 1024 * 1024);
        const { buffer, ext, mimeType } = validateAvatarUpload(body || {});
        const digest = createHash("sha256").update(buffer).digest("hex").slice(0, 32);
        const filename = `${digest}.${ext}`;
        mkdirSync(store.avatarDir, { recursive: true });
        writeFileSync(path.join(store.avatarDir, filename), buffer, { mode: 0o600 });
        sendJson(res, 201, { ok: true, url: `/api/ui/bots/avatars/${filename}`, mimeType });
        return true;
      }
      if (pathname === "/api/ui/bots/privacy" && req.method === "GET") {
        const pending = store.listPendingPrivateTasks().map((item) => ({ pendingId: item.id, botId: item.bot_id, taskId: item.task_id || "", createdAt: item.created_at }));
        sendJson(res, 200, { ok: true, publicSharingBlocked: pending.length > 0, pending, recoveryPath: "/api/ui/bots/privacy/recover" });
        return true;
      }
      if (pathname === "/api/ui/bots/privacy/recover" && req.method === "POST") {
        if (typeof recoverPrivateMemory !== "function") throw new Error("Privacy recovery is unavailable.");
        const body = await readJsonBody(req, 16 * 1024);
        sendJson(res, 200, { ok: true, ...(await recoverPrivateMemory(store, body || {})) });
        return true;
      }
      if (pathname === "/api/ui/bots" && req.method === "GET") {
        const rawBots = store.list();
        let extMap = null;
        let extInboxMap = null;
        if (typeof getExternalBotAdapter === "function" && rawBots.some((b) => b.runtimeKind === "external")) {
          try {
            const adapter = await getExternalBotAdapter();
            const extList = await adapter?.listBots?.();
            if (Array.isArray(extList)) extMap = new Map(extList.map((item) => [item.botId, item]));
            const inboxMap = adapter?.latestInboxStates?.();
            if (inboxMap instanceof Map) extInboxMap = inboxMap;
          } catch {}
        }
        const bots = rawBots.map((bot) => {
          const runtime = store.runtime(bot.botId);
          const delivery = store.latestDelivery(bot.botId);
          const task = delivery?.task_id ? getTask(delivery.task_id) : null;
          const sessionKey = runtime?.engine && runtime?.sessionId ? `${runtime.engine}:${runtime.sessionId}` : "";
          const session = sessionKey ? sessionCtl?.resolveSessionTarget?.(sessionKey)?.session || null : null;
          const extIdentity = extMap?.get(bot.botId) || null;
          const extInbox = extInboxMap?.get(bot.botId) || null;
          const external = extIdentity
            ? { ...extIdentity, inboxState: extInbox?.state || "", inboxUpdatedAt: extInbox?.updatedAt || 0 }
            : null;
          const avatarState = mapBotRuntimeToAvatarState({ bot, runtime, delivery, session, task, external });
          const lastActiveAt = Math.max(
            Number(runtime?.lastInteraction) || 0,
            Number(delivery?.updated_at) || 0,
            Number(extInbox?.updatedAt) || 0,
            Number(bot.updatedAt) || 0,
            Number(bot.createdAt) || 0
          );
          return { ...bot, runtime, avatarState, lastActiveAt };
        });
        bots.sort((a, b) => (b.lastActiveAt - a.lastActiveAt) || String(a.name || "").localeCompare(String(b.name || "")) || String(a.botId || "").localeCompare(String(b.botId || "")));
        sendJson(res, 200, { ok: true, bots });
        return true;
      }
      if (pathname === "/api/ui/bots" && req.method === "POST") {
        const body = await readJsonBody(req, 128 * 1024);
        if (body?.runtimeKind && body.runtimeKind !== "local") throw new Error("Use external bot enrollment for external runtimes.");
        const ownerId = String(getOwnerId?.() || "").trim();
        if (!ownerId) throw new Error("Owner identity is unavailable.");
        const { soul, memory, ...createInput } = body || {};
        if (Object.hasOwn(createInput, "defaultCwd")) createInput.defaultCwd = await normalizeBotCwd(createInput.defaultCwd);
        if (Object.hasOwn(createInput, "permissions")) {
          await validatePermissions(createInput.permissions);
        } else if (createInput.defaultEngine && typeof sessionCtl?.getPermissionMode === "function") {
          const perm = await sessionCtl.getPermissionMode({ engine: createInput.defaultEngine });
          const defaultMode = perm?.available ? (perm.mode || perm.options?.[0]?.id || "") : "";
          if (defaultMode) createInput.permissions = { engineModes: { [createInput.defaultEngine]: defaultMode } };
        }
        validateAutoMemory(createInput);
        const bot = store.create({ ...createInput, ownerId });
        if (typeof soul === "string" && soul) store.writeDocument(bot.botId, "SOUL.md", soul);
        if (typeof memory === "string" && memory) store.writeDocument(bot.botId, "MEMORY.md", memory);
        try { broadcastBotUpdate?.(); } catch {}
        sendJson(res, 201, { ok: true, bot, runtime: store.runtime(bot.botId) });
        return true;
      }
      const deliveryMatch = pathname.match(/^\/api\/ui\/bots\/([^/]+)\/deliveries\/([^/]+)$/);
      if (deliveryMatch && req.method === "GET") {
        const id = decodeURIComponent(deliveryMatch[1]);
        const deliveryId = decodeURIComponent(deliveryMatch[2]);
        const bot = store.get(id);
        if (bot?.runtimeKind === "external") {
          if (typeof getExternalBotAdapter !== "function") throw new Error("External bot service is unavailable.");
          const delivery = (await getExternalBotAdapter()).inboxStatus(id, deliveryId);
          if (!delivery) { sendJson(res, 404, { ok: false, error: "Delivery not found." }); return true; }
          sendJson(res, 200, { ok: true, ...delivery });
          return true;
        }
        const delivery = bot && store.getDelivery(id, deliveryId);
        if (!delivery) { sendJson(res, 404, { ok: false, error: "Delivery not found." }); return true; }
        const view = deliveryResult(delivery);
        delete view.deduplicated;
        sendJson(res, 200, view);
        return true;
      }
      const match = pathname.match(/^\/api\/ui\/bots\/([^/]+)(?:\/(documents|bind|session|messages|handoff))?$/);
      if (match) {
        const id = decodeURIComponent(match[1]);
        const bot = store.get(id);
        if (!bot) { sendJson(res, 404, { ok: false, error: "Bot not found." }); return true; }
        if (bot.runtimeKind === "external" && (req.method === "PATCH" || ["bind", "session", "messages", "handoff"].includes(match[2]))) throw new Error("This operation is not available for external bots.");
        if (!match[2] && req.method === "GET") {
          const runtime = store.runtime(id);
          const delivery = store.latestDelivery(id);
          const task = delivery?.task_id ? getTask(delivery.task_id) : null;
          const sessionKey = runtime?.engine && runtime?.sessionId ? `${runtime.engine}:${runtime.sessionId}` : "";
          const session = sessionKey ? sessionCtl?.resolveSessionTarget?.(sessionKey)?.session || null : null;
          const avatarState = mapBotRuntimeToAvatarState({ bot, runtime, delivery, session, task });
          sendJson(res, 200, { ok: true, bot, runtime, avatarState, soul: store.readDocument(id, "SOUL.md"), memory: store.readDocument(id, "MEMORY.md"), agents: store.readDocument(id, "AGENTS.md") });
          return true;
        }
        if (!match[2] && req.method === "PATCH") {
          const body = await readJsonBody(req, 128 * 1024);
          const patch = { ...(body || {}) };
          if (Object.hasOwn(patch, "defaultCwd")) patch.defaultCwd = await normalizeBotCwd(patch.defaultCwd);
          if (Object.hasOwn(patch, "permissions")) await validatePermissions(patch.permissions, store.runtime(id), bot.permissions);
          const nextSettings = { ...bot, ...patch };
          if (nextSettings.guardrails?.autoMemoryEnabled && (!bot.guardrails?.autoMemoryEnabled || nextSettings.defaultDistillEngine !== bot.defaultDistillEngine)) validateAutoMemory(nextSettings);
          const updated = store.update(id, patch);
          try { broadcastBotUpdate?.(); } catch {}
          sendJson(res, 200, { ok: true, bot: updated });
          return true;
        }
        if (match[2] && req.method === "PUT") {
          if (match[2] !== "documents") throw new Error("Unsupported Bot operation.");
          const body = await readJsonBody(req, 128 * 1024);
          if (!body || !["SOUL.md", "MEMORY.md", "AGENTS.md"].includes(body.name) || typeof body.content !== "string") throw new Error("Invalid document.");
          const changed = store.writeDocument(id, body.name, body.content);
          try { broadcastBotUpdate?.(); } catch {}
          sendJson(res, 200, { ok: true, changed, content: store.readDocument(id, body.name) });
          return true;
        }
        if (match[2] === "session" && req.method === "GET") {
          const runtime = store.runtime(id);
          if (!runtime?.engine || !runtime?.sessionId) throw new Error("Bot has no bound session.");
          if (runtime.deviceId !== bot.homeDeviceId) throw new Error("Remote Bot session is not available through this endpoint.");
          const sessionKey = `${runtime.engine}:${runtime.sessionId}`;
          const detail = sessionCtl.getSessionDetail(sessionKey, { rawSegment: true });
          if (!detail?.session) throw new Error("Bound session not found.");
          sendJson(res, 200, { ok: true, sessionKey, pointerRevision: runtime.pointerRevision, ...detail });
          return true;
        }
        if (match[2] === "session" && req.method === "POST") {
          const body = await readJsonBody(req, 128 * 1024);
          const content = typeof body?.content === "string" ? body.content.trim() : "";
          if (!content || content.length > 64000 || typeof body?.deliveryId !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(body.deliveryId)) throw new Error("Valid content and deliveryId are required.");
          const contentHash = createHash("sha256").update(content, "utf8").digest("hex");
          const previous = store.getDelivery(id, body.deliveryId);
          if (previous) {
            if (JSON.parse(previous.binding_json).contentHash !== contentHash) throw new Error("Delivery id already used for different content.");
            sendJson(res, 200, deliveryResult(previous));
            return true;
          }
          const runtime = store.runtime(id);
          if (!bot.enabled || !runtime || runtime.sessionId) throw new Error("Bot is disabled or already has a session.");
          const engine = String(bot.defaultEngine || "").trim();
          const mode = bot.permissions?.engineModes?.[engine];
          if (!engine || !mode) throw new Error("Select an engine and its permission mode before starting.");
          const permission = await sessionCtl.getPermissionMode({ engine });
          if (!permission?.available || !permission.options?.some((option) => option.id === mode)) throw new Error("Engine permission mode is unavailable.");
          const reservation = store.beginDelivery(id, { deliveryId: body.deliveryId, contentHash, binding: { intent: "create", engine, contextGeneration: runtime.contextGeneration } });
          if (!reservation.inserted) { sendJson(res, 200, deliveryResult(reservation.delivery)); return true; }
          if (reservation.delivery.pointer_revision !== runtime.pointerRevision) {
            store.failUnsentDelivery(id, body.deliveryId);
            throw new Error("Bot session changed; retry with a new deliveryId.");
          }
          const context = renderBotContext(store, id);
          const effectiveCwd = await normalizeBotCwd(body.cwd || bot.defaultCwd || "");
          let result;
          try {
            result = await sessionCtl.createNewSession({ engine, model: bot.defaultModel || "", effort: bot.defaultEffort || "", mode, cwd: effectiveCwd, prompt: context ? `${context}\n\n${content}` : content, newSession: true });
          } catch {
            sendJson(res, 202, { ok: false, deliveryId: body.deliveryId, status: "uncertain", error: "Session creation could not be confirmed; do not retry with a new id." });
            return true;
          }
          const task = result?.task || {};
          const taskId = String(task.taskId || "");
          if (!result?.ok || !taskId) {
            sendJson(res, 202, { ok: false, deliveryId: body.deliveryId, status: "uncertain", error: "Session creation could not be confirmed; do not retry with a new id." });
            return true;
          }
          store.attachDeliveryTask(id, body.deliveryId, taskId);
          store.recordInteraction(id);
          const latestTask = { ...task, ...(getTask(taskId) || {}) };
          const pointer = store.bindCreatedTask(latestTask);
          if (["completed", "failed", "cancelled"].includes(latestTask.status)) store.completeDeliveryByTask(taskId, latestTask.status);
          const currentRuntime = pointer || store.runtime(id);
          try { broadcastBotUpdate?.(); } catch {}
          sendJson(res, 200, { ok: !["failed", "cancelled"].includes(latestTask.status), deliveryId: body.deliveryId, taskId, status: latestTask.status || "running", runtime: currentRuntime, sessionPending: !currentRuntime?.sessionId });
          return true;
        }
        if (match[2] === "bind" && req.method === "POST") {
          const body = await readJsonBody(req, 16 * 1024);
          const key = String(body?.sessionKey || "").trim();
          const session = key && sessionCtl.resolveSessionTarget(key)?.session;
          if (!session?.engine || !session?.sessionId) throw new Error("Local session not found.");
          const runtime = store.switchPointer(id, { deviceId: bot.homeDeviceId, engine: String(session.engine), sessionId: String(session.sessionId) }, body?.pointerRevision, { requireIdle: true });
          sendJson(res, 200, { ok: true, runtime });
          return true;
        }
        if (match[2] === "messages" && req.method === "POST") {
          const body = await readJsonBody(req, 128 * 1024);
          const content = typeof body?.content === "string" ? body.content.trim() : "";
          if (!content || content.length > 64000) throw new Error("Message content is required and must be at most 64000 characters.");
          if (typeof body?.deliveryId !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(body.deliveryId)) throw new Error("Valid deliveryId is required.");
          const contentHash = createHash("sha256").update(content, "utf8").digest("hex");
          const previous = store.getDelivery(id, body.deliveryId);
          if (previous) {
            if (JSON.parse(previous.binding_json).contentHash !== contentHash) throw new Error("Delivery id already used for different content.");
            sendJson(res, 200, deliveryResult(previous));
            return true;
          }
          if (!bot.enabled) throw new Error("Bot is disabled.");
          const runtime = store.runtime(id);
          if (!runtime?.engine || !runtime?.sessionId || runtime.deviceId !== bot.homeDeviceId) throw new Error("A local session must be bound first.");
          if (bot.defaultEngine && bot.defaultEngine !== runtime.engine) throw new Error("Select model and permission settings for the bound engine.");
          const sessionKey = `${runtime.engine}:${runtime.sessionId}`;
          const mode = bot.permissions?.engineModes?.[runtime.engine];
          if (!mode) throw new Error("Select an engine permission mode before sending.");
          const permission = await sessionCtl.getPermissionMode({ engine: runtime.engine, id: sessionKey });
          if (!permission?.available || !permission.live || permission.mode !== mode || !permission.options?.some((option) => option.id === mode)) {
            throw new Error("The selected session permission cannot be verified as active.");
          }
          const session = sessionCtl.resolveSessionTarget(sessionKey)?.session;
          if (!session || ["running", "waiting"].includes(session.status)) throw new Error("Session is busy or unavailable.");
          const reservation = store.beginDelivery(id, { deliveryId: body.deliveryId, contentHash });
          if (!reservation.inserted) {
            sendJson(res, 200, deliveryResult(reservation.delivery));
            return true;
          }
          if (reservation.delivery.pointer_revision !== runtime.pointerRevision) {
            store.failUnsentDelivery(id, body.deliveryId);
            throw new Error("Bot session changed; retry with a new deliveryId.");
          }
          const context = runtime.contextRevision === runtime.pointerRevision && runtime.injectedGeneration === runtime.contextGeneration ? "" : renderBotContext(store, id);
          let result;
          try {
            result = await sessionCtl.sendToSession({ id: sessionKey, prompt: context ? `${context}\n\n${content}` : content, model: String(bot.defaultModel || ""), effort: String(bot.defaultEffort || ""), mode, rawSegment: true, noQueueFallback: true, clientMsgId: body.deliveryId });
          } catch {
            sendJson(res, 202, { ok: false, deliveryId: body.deliveryId, status: "uncertain", error: "Delivery could not be confirmed; do not resend with a new id." });
            return true;
          }
          const taskId = String(result?.taskId || result?.task?.taskId || "");
          if (!result?.ok || !taskId) {
            sendJson(res, 202, { ok: false, deliveryId: body.deliveryId, status: "uncertain", error: "Delivery could not be confirmed; do not resend with a new id." });
            return true;
          }
          store.attachDeliveryTask(id, body.deliveryId, taskId);
          let injectedRevision = runtime.pointerRevision;
          let pointerConflict = false;
          const rebound = String(result.nextSessionKey || "");
          if (rebound && rebound !== sessionKey) {
            const prefix = `${runtime.engine}:`;
            if (!rebound.startsWith(prefix) || !rebound.slice(prefix.length)) {
              pointerConflict = true;
            } else {
              try {
                injectedRevision = store.switchPointer(id, { deviceId: runtime.deviceId, engine: runtime.engine, sessionId: rebound.slice(prefix.length) }, runtime.pointerRevision).pointerRevision;
              } catch { pointerConflict = true; }
            }
          }
          if (!pointerConflict) store.markContextInjected(id, injectedRevision, runtime.contextGeneration);
          store.recordInteraction(id);
          const task = getTask(taskId);
          if (task && ["completed", "failed", "cancelled"].includes(task.status)) store.completeDeliveryByTask(taskId, task.status);
          const status = store.getDelivery(id, body.deliveryId).status;
          sendJson(res, 200, { ok: !["failed", "cancelled"].includes(status), deliveryId: body.deliveryId, taskId, pointerRevision: injectedRevision, pointerConflict, status });
          return true;
        }
        if (match[2] === "handoff" && req.method === "POST") {
          const body = await readJsonBody(req, 128 * 1024);
          const content = typeof body?.content === "string" ? body.content.trim() : "";
          const targetEngine = String(body?.targetEngine || "").trim().toLowerCase();
          const targetModel = String(body?.model || "").trim();
          const targetEffort = String(body?.effort || "").trim();
          if (!content || content.length > 64000 || !targetEngine || typeof body?.deliveryId !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(body.deliveryId)) throw new Error("Valid content, target engine and deliveryId are required.");
          const contentHash = createHash("sha256").update(JSON.stringify([targetEngine, targetModel, targetEffort, content]), "utf8").digest("hex");
          const previous = store.getDelivery(id, body.deliveryId);
          if (previous) {
            if (JSON.parse(previous.binding_json).contentHash !== contentHash) throw new Error("Delivery id already used for different content.");
            sendJson(res, 200, deliveryResult(previous));
            return true;
          }
          const runtime = store.runtime(id);
          if (!bot.enabled || !runtime?.sessionId || runtime.deviceId !== bot.homeDeviceId) throw new Error("A local session must be bound first.");
          if (!Number.isInteger(body.pointerRevision) || runtime.pointerRevision !== body.pointerRevision) throw new Error("Stale pointer revision.");
          const mode = bot.permissions?.engineModes?.[targetEngine];
          if (!mode) throw new Error("Select the target engine permission mode before handoff.");
          const permission = await sessionCtl.getPermissionMode({ engine: targetEngine });
          if (!permission?.available || !permission.options?.some((option) => option.id === mode)) throw new Error("Target engine permission mode is unavailable.");
          const reservation = store.beginDelivery(id, { deliveryId: body.deliveryId, contentHash, binding: { intent: "handoff", engine: targetEngine, contextGeneration: runtime.contextGeneration } });
          if (!reservation.inserted) { sendJson(res, 200, deliveryResult(reservation.delivery)); return true; }
          if (reservation.delivery.pointer_revision !== runtime.pointerRevision) {
            store.failUnsentDelivery(id, body.deliveryId);
            throw new Error("Bot session changed; retry with a new deliveryId.");
          }
          scheduleMemoryDistill(store, bot, `${runtime.engine}:${runtime.sessionId}`);
          const context = renderBotContext(store, id);
          let result;
          try {
            result = await sessionCtl.handoffSession({ fromSessionId: `${runtime.engine}:${runtime.sessionId}`, targetEngine, targetModel, targetEffort, mode, prompt: context ? `${context}\n\n${content}` : content });
          } catch {
            sendJson(res, 202, { ok: false, deliveryId: body.deliveryId, status: "uncertain", error: "Handoff could not be confirmed; do not retry with a new id." });
            return true;
          }
          const task = result?.task || {};
          const taskId = String(task.taskId || "");
          if (!result?.ok || !taskId) {
            sendJson(res, 202, { ok: false, deliveryId: body.deliveryId, status: "uncertain", error: "Handoff could not be confirmed; do not retry with a new id." });
            return true;
          }
          store.attachDeliveryTask(id, body.deliveryId, taskId);
          store.recordInteraction(id);
          const latestTask = { ...task, ...(getTask(taskId) || {}) };
          const pointer = store.bindCreatedTask(latestTask);
          if (["completed", "failed", "cancelled"].includes(latestTask.status)) store.completeDeliveryByTask(taskId, latestTask.status);
          const currentRuntime = pointer || store.runtime(id);
          const pointerConflict = !pointer && currentRuntime?.pointerRevision !== runtime.pointerRevision &&
            (currentRuntime?.engine !== targetEngine || currentRuntime?.sessionId !== latestTask.sessionId);
          sendJson(res, 200, { ok: !["failed", "cancelled"].includes(latestTask.status), deliveryId: body.deliveryId, taskId, status: latestTask.status || "running", runtime: currentRuntime, pointerConflict, sessionPending: !pointer && currentRuntime?.pointerRevision === runtime.pointerRevision });
          return true;
        }
      }
      sendJson(res, 404, { ok: false, error: "Bot endpoint not found." });
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error?.message || "Bot request failed." });
    }
    return true;
  };
}
