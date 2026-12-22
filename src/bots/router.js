import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createBotMemoryDistiller } from "./distill.js";
import { mapBotRuntimeToAvatarState, validateAvatarUpload } from "./avatar.js";
import { BOT_TEMPLATE_CATEGORIES, listBotTemplates } from "./templates.js";
import { normalizeUiLocale } from "../ui/copy.js";
import { buildFirstRunGreeting, buildFirstRunPromptBlock, completeFirstRunIfEligible } from "./first-run.js";
import { matchEventAutomations } from "./automations.js";
import { parseConnectorEvent } from "./connectors.js";
import { BOT_IMPORT_EXPORT_PROMPT, applyImportPlan, buildImportPlan, findBotImportSources } from "./importer.js";
import { buildBotPreamble, engineSupportsNativeLocalMcp, resolveLocalMcpHostEndpoint } from "./cli-inject.js";
import { sendExternalDirectMessage } from "./direct-inbox.js";
import { attachExternalContactProfile } from "./contact-profile.js";

function deliveryResult(delivery) {
  const status = delivery.status === "running" && !delivery.task_id ? "uncertain" : delivery.status;
  return { ok: status !== "failed" && status !== "cancelled" && status !== "uncertain", deduplicated: true, deliveryId: delivery.delivery_id, status, taskId: delivery.task_id };
}

function renderBotContext(store, id, { engine = "", config = null, isAcp = false } = {}) {
  const bot = store.get(id);
  const botHome = typeof store.botDir === "function" ? store.botDir(id) : "";
  const soul = store.readDocument(id, "SOUL.md");
  const memory = store.readDocument(id, "MEMORY.md");
  const agents = store.readDocument(id, "AGENTS.md");
  const memoryTopics = store.listMemoryTopics ? store.listMemoryTopics(id) : [];
  const automations = store.readAutomations ? store.readAutomations(id) : [];
  const connectors = store.connectors?.list ? store.connectors.list(id) : [];
  const firstRunBlock = buildFirstRunPromptBlock(bot);
  const cleanEngine = String(engine || bot?.defaultEngine || "").trim().toLowerCase();
  const hostEndpoint = resolveLocalMcpHostEndpoint(config);
  const mcpMounted = engineSupportsNativeLocalMcp(cleanEngine, {
    isAcp: isAcp || (cleanEngine === "antigravity" && Boolean(config?.state?.antigravityOfficialAcpOnly)),
  });
  return buildBotPreamble({
    bot,
    botHome,
    soul,
    memory,
    agents,
    memoryTopics,
    automations,
    connectors,
    engine: cleanEngine,
    mcpMounted,
    localMcpUrl: hostEndpoint?.url || "",
    firstRunBlock,
  });
}

function buildBotDispatchContext(store, id, { engine = "", preamble = "", config = null } = {}) {
  const bot = store.get(id);
  if (!bot) return null;
  const botHome = typeof store.botDir === "function" ? store.botDir(id) : "";
  const effectivePreamble = preamble || renderBotContext(store, id, { engine, config });
  return {
    botId: bot.botId,
    botName: bot.name || bot.botId,
    botHome,
    engine: String(engine || bot.defaultEngine || "").trim().toLowerCase(),
    preamble: effectivePreamble,
    mcpServers: Array.isArray(bot.mcpServers) ? bot.mcpServers : [],
    firstRun: Boolean(bot.firstRun),
  };
}

export function createBotsHttpHandler({ getStore, getOwnerId, getExternalBotAdapter = null, sessionCtl, config = null, getTask = () => null, recoverPrivateMemory = null, summarizeMemory = null, resolveAllowedPath = null, broadcastBotUpdate = null, readJsonBody, sendJson }) {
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
    if (req.method === "GET" && pathname === "/api/ui/bots/templates") {
      const category = String(url.searchParams.get("category") || "").trim();
      const query = String(url.searchParams.get("q") || "").trim();
      const rawLang = String(url.searchParams.get("lang") || "").trim();
      const lang = normalizeUiLocale(rawLang || "en");
      const templates = listBotTemplates({ category, query, lang });
      sendJson(res, 200, { ok: true, categories: BOT_TEMPLATE_CATEGORIES, templates, total: templates.length, lang });
      return true;
    }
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
      if (pathname === "/api/ui/bots/folders" && req.method === "GET") {
        sendJson(res, 200, { ok: true, folders: store.folders.list() });
        return true;
      }
      if (pathname === "/api/ui/bots/folders" && req.method === "POST") {
        const body = await readJsonBody(req, 16 * 1024);
        const folder = store.folders.create(body || {});
        try { broadcastBotUpdate?.(); } catch {}
        sendJson(res, 201, { ok: true, folder, folders: store.folders.list() });
        return true;
      }
      if (pathname === "/api/ui/bots/folders/reorder" && req.method === "POST") {
        const body = await readJsonBody(req, 16 * 1024);
        const folders = store.folders.reorder(body?.ids || []);
        try { broadcastBotUpdate?.(); } catch {}
        sendJson(res, 200, { ok: true, folders });
        return true;
      }
      const folderMatch = pathname.match(/^\/api\/ui\/bots\/folders\/([^/]+)$/);
      if (folderMatch) {
        const fid = decodeURIComponent(folderMatch[1]);
        if (req.method === "PATCH") {
          const body = await readJsonBody(req, 16 * 1024);
          const folder = store.folders.update(fid, body || {});
          try { broadcastBotUpdate?.(); } catch {}
          sendJson(res, 200, { ok: true, folder, folders: store.folders.list() });
          return true;
        }
        if (req.method === "DELETE") {
          const removed = store.folders.remove(fid);
          if (!removed) { sendJson(res, 404, { ok: false, error: "Folder not found." }); return true; }
          for (const b of store.list()) {
            if (b.folderId === fid) store.update(b.botId, { folderId: "" });
          }
          try { broadcastBotUpdate?.(); } catch {}
          sendJson(res, 200, { ok: true, folders: store.folders.list() });
          return true;
        }
      }
      if (pathname === "/api/ui/bots/import/sources" && req.method === "GET") {
        const sources = findBotImportSources({ existingBots: store.list() });
        sendJson(res, 200, { ok: true, sources, exportPrompt: BOT_IMPORT_EXPORT_PROMPT });
        return true;
      }
      const resolveImportFolder = async (rawPath) => {
        const clean = String(rawPath || "").trim();
        if (!clean) throw new Error("Import folder path is required.");
        const discovered = findBotImportSources({ existingBots: store.list() });
        const resolvedClean = path.resolve(clean);
        const matchKey = process.platform === "win32" ? resolvedClean.toLowerCase() : resolvedClean;
        for (const src of discovered) {
          for (const b of src.bots || []) {
            const candidate = path.resolve(String(b.folderPath || ""));
            const candKey = process.platform === "win32" ? candidate.toLowerCase() : candidate;
            if (candKey && candKey === matchKey) return candidate;
          }
        }
        if (typeof resolveAllowedPath === "function") {
          return await resolveAllowedPath(clean, { mustExist: true });
        }
        return resolvedClean;
      };
      if (pathname === "/api/ui/bots/import/plan" && req.method === "POST") {
        const body = await readJsonBody(req, 64 * 1024);
        const folderPath = await resolveImportFolder(body?.folderPath);
        const existingBot = body?.targetBotId ? store.get(String(body.targetBotId)) : null;
        const plan = buildImportPlan({ app: body?.app || "export", folderPath, botName: body?.botName || "", existingBot });
        const { _scanned, ...publicPlan } = plan;
        sendJson(res, 200, { ok: true, plan: publicPlan });
        return true;
      }
      if (pathname === "/api/ui/bots/import/apply" && req.method === "POST") {
        const body = await readJsonBody(req, 64 * 1024);
        if (body?.confirmed !== true) throw new Error("Import requires explicit confirmation.");
        const folderPath = await resolveImportFolder(body?.folderPath);
        const ownerId = String(getOwnerId?.() || "owner").trim();
        const defaultCwd = body?.defaultCwd ? await normalizeBotCwd(body.defaultCwd) : "";
        const applied = applyImportPlan({
          store,
          ownerId,
          app: body?.app || "export",
          folderPath,
          botName: body?.botName || "",
          defaultEngine: String(body?.defaultEngine || "").trim(),
          defaultCwd,
          targetBotId: String(body?.targetBotId || "").trim(),
        });
        try { broadcastBotUpdate?.(); } catch {}
        sendJson(res, 201, { ok: true, ...applied });
        return true;
      }
      if (pathname === "/api/ui/bots" && req.method === "GET") {
        const rawBots = store.list();
        let extMap = null;
        let extInboxMap = null;
        let extAdapter = null;
        if (typeof getExternalBotAdapter === "function" && rawBots.some((b) => b.runtimeKind === "external")) {
          try {
            extAdapter = await getExternalBotAdapter();
            const extList = await extAdapter?.listBots?.();
            if (Array.isArray(extList)) extMap = new Map(extList.map((item) => [item.botId, item]));
            const inboxMap = extAdapter?.latestInboxStates?.();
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
          const listed = { ...bot, runtime, avatarState, lastActiveAt };
          if (bot.runtimeKind !== "external") return listed;
          let transports = [];
          try { transports = typeof extAdapter?.contactTransports === "function" ? extAdapter.contactTransports(bot.botId) : []; } catch {}
          return attachExternalContactProfile(listed, { source: bot.source, transports });
        });
        bots.sort((a, b) => (b.lastActiveAt - a.lastActiveAt) || String(a.name || "").localeCompare(String(b.name || "")) || String(a.botId || "").localeCompare(String(b.botId || "")));
        sendJson(res, 200, { ok: true, bots, folders: store.folders.list() });
        return true;
      }
      if (pathname === "/api/ui/bots" && req.method === "POST") {
        const body = await readJsonBody(req, 128 * 1024);
        if (body?.runtimeKind && body.runtimeKind !== "local") throw new Error("Use external bot enrollment for external runtimes.");
        const ownerId = String(getOwnerId?.() || "").trim();
        if (!ownerId) throw new Error("Owner identity is unavailable.");
        const { soul, memory, agents, automations, ...createInput } = body || {};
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
        if (typeof agents === "string" && agents) store.writeDocument(bot.botId, "AGENTS.md", agents);
        if (Array.isArray(automations) && automations.length) {
          store.writeAutomations(bot.botId, automations.map((item) => ({ ...item, enabled: false })));
        }
        try { broadcastBotUpdate?.(); } catch {}
        sendJson(res, 201, { ok: true, bot, runtime: store.runtime(bot.botId), automations: store.readAutomations(bot.botId) });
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
      const workerItemMatch = pathname.match(/^\/api\/ui\/bots\/([^/]+)\/workers\/([^/]+)$/);
      if (workerItemMatch) {
        const id = decodeURIComponent(workerItemMatch[1]);
        const wid = decodeURIComponent(workerItemMatch[2]);
        if (!store.get(id)) { sendJson(res, 404, { ok: false, error: "Bot not found." }); return true; }
        if (req.method === "PATCH") {
          const body = await readJsonBody(req, 16 * 1024);
          const worker = store.workers.update(id, wid, body || {});
          try { broadcastBotUpdate?.(); } catch {}
          sendJson(res, 200, { ok: true, worker });
          return true;
        }
        if (req.method === "DELETE") {
          const deleteWorktree = url.searchParams.get("deleteWorktree") === "1";
          const removed = store.workers.remove(id, wid, { deleteWorktree });
          if (!removed) { sendJson(res, 404, { ok: false, error: "Worker not found." }); return true; }
          try { broadcastBotUpdate?.(); } catch {}
          sendJson(res, 200, { ok: true });
          return true;
        }
      }
      const connectorMatch = pathname.match(/^\/api\/ui\/bots\/([^/]+)\/connectors\/([^/]+)(?:\/(event))?$/);
      if (connectorMatch) {
        const id = decodeURIComponent(connectorMatch[1]);
        const kind = decodeURIComponent(connectorMatch[2]).toLowerCase();
        const isEvent = connectorMatch[3] === "event";
        if (!store.get(id)) { sendJson(res, 404, { ok: false, error: "Bot not found." }); return true; }
        if (!isEvent && req.method === "PUT") {
          const body = await readJsonBody(req, 16 * 1024);
          const saved = store.connectors.upsert(id, { ...(body || {}), kind });
          try { broadcastBotUpdate?.(); } catch {}
          sendJson(res, 200, { ok: true, ...saved });
          return true;
        }
        if (isEvent && req.method === "POST") {
          const body = await readJsonBody(req, 128 * 1024);
          const parsed = parseConnectorEvent(kind, req.headers || {}, body || {});
          const matched = matchEventAutomations(store.readAutomations(id), parsed);
          if (matched.length) {
            const ts = Date.now();
            const updatedAutos = store.readAutomations(id).map((a) =>
              matched.some((m) => m.id === a.id) ? { ...a, lastRunAt: ts, lastStatus: "triggered" } : a
            );
            store.writeAutomations(id, updatedAutos);
          }
          sendJson(res, 200, { ok: true, event: parsed, triggered: matched.map((m) => ({ id: m.id, name: m.name })) });
          return true;
        }
      }
      const match = pathname.match(/^\/api\/ui\/bots\/([^/]+)(?:\/(documents|automations|connectors|workers|move|bind|session|messages|handoff))?$/);
      if (match) {
        const id = decodeURIComponent(match[1]);
        const bot = store.get(id);
        if (!bot) { sendJson(res, 404, { ok: false, error: "Bot not found." }); return true; }
        if (bot.runtimeKind === "external" && (req.method === "PATCH" || ["bind", "session", "handoff"].includes(match[2]))) throw new Error("This operation is not available for external bots.");
        if (bot.runtimeKind === "external" && match[2] === "messages" && req.method === "GET") {
          if (typeof getExternalBotAdapter !== "function") throw new Error("External bot service is unavailable.");
          const adapter = await getExternalBotAdapter();
          const messages = typeof adapter.listDirectInbox === "function" ? adapter.listDirectInbox(id) : [];
          sendJson(res, 200, { ok: true, botId: id, messages });
          return true;
        }
        if (bot.runtimeKind === "external" && match[2] === "messages" && req.method === "POST") {
          if (typeof getExternalBotAdapter !== "function") throw new Error("External bot service is unavailable.");
          const body = await readJsonBody(req, 128 * 1024);
          const content = typeof body?.content === "string" ? body.content.trim() : "";
          if (!content || content.length > 64000) throw new Error("Message content is required and must be at most 64000 characters.");
          if (typeof body?.deliveryId !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(body.deliveryId)) throw new Error("Valid deliveryId is required.");
          const adapter = await getExternalBotAdapter();
          const dispatched = await sendExternalDirectMessage({
            adapter,
            store,
            botId: id,
            content,
            deliveryId: body.deliveryId,
            waitSeconds: Number(body?.waitSeconds) || 0,
          });
          try { broadcastBotUpdate?.(); } catch {}
          sendJson(res, 200, dispatched);
          return true;
        }
        if (bot.runtimeKind === "external" && match[2] === "messages") throw new Error("This operation is not available for external bots.");
        if (!match[2] && req.method === "GET") {
          const runtime = store.runtime(id);
          const delivery = store.latestDelivery(id);
          const task = delivery?.task_id ? getTask(delivery.task_id) : null;
          const sessionKey = runtime?.engine && runtime?.sessionId ? `${runtime.engine}:${runtime.sessionId}` : "";
          const session = sessionKey ? sessionCtl?.resolveSessionTarget?.(sessionKey)?.session || null : null;
          const avatarState = mapBotRuntimeToAvatarState({ bot, runtime, delivery, session, task });
          let listedBot = bot;
          if (bot.runtimeKind === "external" && typeof getExternalBotAdapter === "function") {
            try {
              const adapter = await getExternalBotAdapter();
              const transports = typeof adapter?.contactTransports === "function" ? adapter.contactTransports(id) : [];
              listedBot = attachExternalContactProfile(bot, { source: bot.source, transports });
            } catch {}
          }
          sendJson(res, 200, { ok: true, bot: listedBot, runtime, avatarState, soul: store.readDocument(id, "SOUL.md"), memory: store.readDocument(id, "MEMORY.md"), agents: store.readDocument(id, "AGENTS.md"), automations: store.readAutomations(id), memoryTopics: store.listMemoryTopics(id), connectors: store.connectors.list(id), workers: store.workers.list(id), firstRunGreeting: bot.firstRun ? buildFirstRunGreeting(bot) : null });
          return true;
        }
        if (match[2] === "connectors" && req.method === "GET") {
          sendJson(res, 200, { ok: true, connectors: store.connectors.list(id) });
          return true;
        }
        if (match[2] === "workers" && req.method === "GET") {
          sendJson(res, 200, { ok: true, workers: store.workers.list(id) });
          return true;
        }
        if (match[2] === "workers" && req.method === "POST") {
          const body = await readJsonBody(req, 32 * 1024);
          const repoPath = await normalizeBotCwd(body?.repoPath || bot.defaultCwd || "");
          if (!repoPath) throw new Error("Repository path is required for a worker.");
          const worker = store.workers.create({
            botId: id,
            repoPath,
            slug: body?.slug || "task",
            taskPrompt: body?.taskPrompt || "",
            baseRef: body?.baseRef || "HEAD",
          });
          try { broadcastBotUpdate?.(); } catch {}
          sendJson(res, 201, { ok: true, worker });
          return true;
        }
        if (match[2] === "move" && req.method === "POST") {
          const body = await readJsonBody(req, 8 * 1024);
          const folderId = String(body?.folderId || "").trim();
          if (folderId && !store.folders.get(folderId)) throw new Error("Folder not found.");
          const patch = { folderId };
          if (Object.hasOwn(body || {}, "sortOrder")) patch.sortOrder = body.sortOrder === null ? null : Math.trunc(Number(body.sortOrder) || 0);
          const updated = store.update(id, patch);
          try { broadcastBotUpdate?.(); } catch {}
          sendJson(res, 200, { ok: true, bot: updated });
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
        if (match[2] === "automations" && req.method === "GET") {
          sendJson(res, 200, { ok: true, automations: store.readAutomations(id) });
          return true;
        }
        if (match[2] === "automations" && req.method === "PUT") {
          const body = await readJsonBody(req, 128 * 1024);
          const saved = store.writeAutomations(id, Array.isArray(body?.automations) ? body.automations : body);
          try { broadcastBotUpdate?.(); } catch {}
          sendJson(res, 200, { ok: true, automations: saved });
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
          const context = renderBotContext(store, id, { engine, config });
          const botContext = buildBotDispatchContext(store, id, { engine, preamble: context, config });
          const effectiveCwd = await normalizeBotCwd(body.cwd || bot.defaultCwd || "");
          let result;
          try {
            result = await sessionCtl.createNewSession({ engine, model: bot.defaultModel || "", effort: bot.defaultEffort || "", mode, cwd: effectiveCwd, prompt: context ? `${context}\n\n${content}` : content, newSession: true, botContext });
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
          if (["completed", "failed", "cancelled"].includes(latestTask.status)) {
            store.completeDeliveryByTask(taskId, latestTask.status);
            completeFirstRunIfEligible(store, id, latestTask.status);
          }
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
          const context = runtime.contextRevision === runtime.pointerRevision && runtime.injectedGeneration === runtime.contextGeneration ? "" : renderBotContext(store, id, { engine: runtime.engine, config });
          const botContext = buildBotDispatchContext(store, id, { engine: runtime.engine, preamble: context || renderBotContext(store, id, { engine: runtime.engine, config }), config });
          let result;
          try {
            result = await sessionCtl.sendToSession({ id: sessionKey, prompt: context ? `${context}\n\n${content}` : content, model: String(bot.defaultModel || ""), effort: String(bot.defaultEffort || ""), mode, rawSegment: true, noQueueFallback: true, clientMsgId: body.deliveryId, botContext });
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
          const context = renderBotContext(store, id, { engine: targetEngine, config });
          const botContext = buildBotDispatchContext(store, id, { engine: targetEngine, preamble: context, config });
          let result;
          try {
            result = await sessionCtl.handoffSession({ fromSessionId: `${runtime.engine}:${runtime.sessionId}`, targetEngine, targetModel, targetEffort, mode, prompt: context ? `${context}\n\n${content}` : content, botContext });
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
          if (!["failed", "cancelled"].includes(latestTask.status)) {
            store.update(id, {
              defaultEngine: targetEngine,
              defaultModel: targetModel,
              defaultEffort: targetEffort,
            });
          }
          const currentRuntime = pointer || store.runtime(id);
          const pointerConflict = !pointer && currentRuntime?.pointerRevision !== runtime.pointerRevision &&
            (currentRuntime?.engine !== targetEngine || currentRuntime?.sessionId !== latestTask.sessionId);
          try { broadcastBotUpdate?.(); } catch {}
          sendJson(res, 200, { ok: !["failed", "cancelled"].includes(latestTask.status), bot: store.get(id), deliveryId: body.deliveryId, taskId, status: latestTask.status || "running", runtime: currentRuntime, pointerConflict, sessionPending: !pointer && currentRuntime?.pointerRevision === runtime.pointerRevision });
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
