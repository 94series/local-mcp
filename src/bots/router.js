import { createHash } from "node:crypto";

function deliveryResult(delivery) {
  const status = delivery.status === "running" && !delivery.task_id ? "uncertain" : delivery.status;
  return { ok: status !== "failed" && status !== "cancelled" && status !== "uncertain", deduplicated: true, deliveryId: delivery.delivery_id, status, taskId: delivery.task_id };
}

export function createBotsHttpHandler({ getStore, getOwnerId, sessionCtl, getTask = () => null, readJsonBody, sendJson }) {
  async function validatePermissions(permissions, runtime = null) {
    if (!permissions || typeof permissions !== "object" || Array.isArray(permissions) ||
        !permissions.engineModes || typeof permissions.engineModes !== "object" || Array.isArray(permissions.engineModes)) {
      throw new Error("Invalid engine permission configuration.");
    }
    for (const [engine, mode] of Object.entries(permissions.engineModes)) {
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
      if (req.method === "GET" && pathname === "/api/ui/bots/permission-options") {
        const engine = String(url.searchParams.get("engine") || "").trim();
        const sessionId = String(url.searchParams.get("sessionId") || "").trim();
        if (!engine) throw new Error("Engine is required.");
        const result = await sessionCtl.getPermissionMode({ engine, id: sessionId });
        sendJson(res, 200, { ok: true, ...result });
        return true;
      }
      const store = await getStore();
      if (pathname === "/api/ui/bots" && req.method === "GET") {
        sendJson(res, 200, { ok: true, bots: store.list() });
        return true;
      }
      if (pathname === "/api/ui/bots" && req.method === "POST") {
        const body = await readJsonBody(req, 128 * 1024);
        const ownerId = String(getOwnerId?.() || "").trim();
        if (!ownerId) throw new Error("Owner identity is unavailable.");
        if (Object.hasOwn(body || {}, "permissions")) await validatePermissions(body.permissions);
        const bot = store.create({ ...(body || {}), ownerId });
        sendJson(res, 201, { ok: true, bot, runtime: store.runtime(bot.botId) });
        return true;
      }
      const deliveryMatch = pathname.match(/^\/api\/ui\/bots\/([^/]+)\/deliveries\/([^/]+)$/);
      if (deliveryMatch && req.method === "GET") {
        const id = decodeURIComponent(deliveryMatch[1]);
        const deliveryId = decodeURIComponent(deliveryMatch[2]);
        const delivery = store.get(id) && store.getDelivery(id, deliveryId);
        if (!delivery) { sendJson(res, 404, { ok: false, error: "Delivery not found." }); return true; }
        const view = deliveryResult(delivery);
        delete view.deduplicated;
        sendJson(res, 200, view);
        return true;
      }
      const match = pathname.match(/^\/api\/ui\/bots\/([^/]+)(?:\/(documents|bind|session|messages))?$/);
      if (match) {
        const id = decodeURIComponent(match[1]);
        const bot = store.get(id);
        if (!bot) { sendJson(res, 404, { ok: false, error: "Bot not found." }); return true; }
        if (!match[2] && req.method === "GET") {
          sendJson(res, 200, { ok: true, bot, runtime: store.runtime(id), soul: store.readDocument(id, "SOUL.md"), memory: store.readDocument(id, "MEMORY.md") });
          return true;
        }
        if (!match[2] && req.method === "PATCH") {
          const body = await readJsonBody(req, 128 * 1024);
          if (Object.hasOwn(body || {}, "permissions")) await validatePermissions(body.permissions, store.runtime(id));
          sendJson(res, 200, { ok: true, bot: store.update(id, body || {}) });
          return true;
        }
        if (match[2] && req.method === "PUT") {
          if (match[2] !== "documents") throw new Error("Unsupported Bot operation.");
          const body = await readJsonBody(req, 128 * 1024);
          if (!body || !["SOUL.md", "MEMORY.md"].includes(body.name) || typeof body.content !== "string") throw new Error("Invalid document.");
          const changed = store.writeDocument(id, body.name, body.content);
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
          const context = [store.readDocument(id, "SOUL.md") ? `[Bot SOUL]\n${store.readDocument(id, "SOUL.md")}` : "", store.readDocument(id, "MEMORY.md") ? `[Bot MEMORY]\n${store.readDocument(id, "MEMORY.md")}` : ""].filter(Boolean).join("\n\n");
          let result;
          try {
            result = await sessionCtl.createNewSession({ engine, model: bot.defaultModel || "", effort: bot.defaultEffort || "", mode, cwd: String(body.cwd || ""), prompt: context ? `${context}\n\n${content}` : content, newSession: true });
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
          sendJson(res, 200, { ok: !["failed", "cancelled"].includes(latestTask.status), deliveryId: body.deliveryId, taskId, status: latestTask.status || "running", runtime: pointer || store.runtime(id), sessionPending: !pointer });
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
          const context = runtime.contextRevision === runtime.pointerRevision && runtime.injectedGeneration === runtime.contextGeneration ? "" : [
            store.readDocument(id, "SOUL.md") ? `[Bot SOUL]\n${store.readDocument(id, "SOUL.md")}` : "",
            store.readDocument(id, "MEMORY.md") ? `[Bot MEMORY]\n${store.readDocument(id, "MEMORY.md")}` : "",
          ].filter(Boolean).join("\n\n");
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
      }
      sendJson(res, 404, { ok: false, error: "Bot endpoint not found." });
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error?.message || "Bot request failed." });
    }
    return true;
  };
}
