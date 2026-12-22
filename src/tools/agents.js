import { createHash, randomUUID } from "node:crypto";
import { CONTROL_SECURITY_SCHEMES, okResult, toolMeta } from "../core/protocol.js";
import { buildRemoteSessionUrl, buildRemoteWorkbenchLinks, normalizeHttpOrigin } from "../core/remote-links.js";
import { createReplyTicketStore, REPLY_TICKET_SIGNATURE_HEADER } from "../core/reply-ticket-store.js";
import { isHandoffAnchorRef, readHandoffSnapshot, resolveDefaultHandoffDir } from "../ui/handoff.js";
import { resolveAndReadSession } from "../agents/session-read.js";
import { readBotCatalog, resolveBotDataDir } from "../bots/catalog.js";
import { createBotStore } from "../bots/store.js";
import { readExternalDirectResult, sendExternalDirectMessage } from "../bots/direct-inbox.js";

function withTaskRemoteLinks(result, { config, authContext, fallbackEngine = "" } = {}) {
  if (!result || typeof result !== "object") return result;
  const links = buildRemoteWorkbenchLinks({ config, authContext });
  const taskObj = result.task && typeof result.task === "object" ? result.task : null;
  const engine = taskObj?.engine || result.engine || fallbackEngine || "";
  const sessionId = taskObj?.sessionId || result.sessionId || taskObj?.result?.sessionId || "";
  const sessionUrl = buildRemoteSessionUrl({ config, authContext, engine, sessionId });
  return {
    ...result,
    workbenchUrl: links.workbenchUrl,
    ...(sessionUrl ? { sessionUrl } : {}),
    ...(taskObj
      ? {
          task: {
            ...taskObj,
            ...(sessionUrl ? { sessionUrl } : {}),
          },
        }
      : {}),
  };
}

function requireAgentReadCapability(auth, config, authContext) {
  if (!config.state.allowAgents) {
    throw new Error("ALLOW_AGENTS is disabled in LocalMCP settings.");
  }
  auth.requireReadAuth(authContext);
}

function resolveReplyPublicOrigin(config) {
  if (config?.state?.connectionMode === "local") return "";
  const origin = normalizeHttpOrigin(config?.state?.publicMcpUrl || "");
  if (!origin) return "";
  try {
    const host = new URL(origin).hostname.toLowerCase();
    if (host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]") return "";
  } catch {
    return "";
  }
  return origin;
}

export function createAgentTools({ config, auth, audit = null, agentHub, getAgentHub = null, ensureRoomService = null, getSessionController = null, getExternalAuthority = null, getExternalBotAdapter = null, getBotStore = null, onBotsChanged = null, replyTicketStore = null, onReplyTicketsChanged = null }) {
  const ticketStore = replyTicketStore || createReplyTicketStore();
  const resolveHub = async () => (typeof getAgentHub === "function" ? getAgentHub() : agentHub);
  const resolveRoomService = async (hub) => {
    if (hub?.roomService) return hub.roomService;
    if (typeof ensureRoomService === "function") {
      return await ensureRoomService();
    }
    return null;
  };
  let fallbackSessionCtl = null;
  const resolveSessionController = async (hub) => {
    if (typeof getSessionController === "function") {
      return await getSessionController();
    }
    if (hub?.sessionController) return hub.sessionController;
    if (fallbackSessionCtl) return fallbackSessionCtl;
    const { createSessionController } = await import("../ui/sessions/controller.js");
    fallbackSessionCtl = createSessionController({
      config,
      agentHub: hub,
      enableTurnIndexer: false,
      enableBackgroundSync: false,
    });
    return fallbackSessionCtl;
  };
  return [
    {
      name: "agent_list",
      title: "List agents",
      description: "List/search engines, projects, sessions, tasks, bots; returns quota, workbenchUrl, sessionUrlTemplate.",
      inputSchema: {
        type: "object",
        properties: {
          from_agent: { type: "string" },
          engine: { type: "string" },
          project: { type: "string" },
          room_id: { type: "string" },
          query: { type: "string" },
          include_sessions: { type: "boolean" },
          limit: { type: "integer", minimum: 1, maximum: 30 },
          control_pin: { type: "string" },
        },
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: true },
      _meta: toolMeta("Listing local agents", "Agent directory ready", CONTROL_SECURITY_SCHEMES),
      async handler(args, { authContext }) {
        requireAgentReadCapability(auth, config, authContext);
        const hub = await resolveHub();
        if (args?.room_id) {
          throw new Error("Group rooms are disabled in this preview.");
        }
        const raw = await hub.listAgents(args, { caller: authContext?.caller });
        const links = buildRemoteWorkbenchLinks({ config, authContext });
        const rooms = [];
        let bots = [];
        let botDiscoveryUnavailable = false;
        if (authContext?.kind !== "peer") {
          try {
            bots = await readBotCatalog(
              resolveBotDataDir({ config, homeDir: hub?.homeDir, env: hub?.env || process.env }),
              { query: args?.query, engine: args?.engine, project: args?.project, getExternalPresence: getExternalAuthority ? async (id) => (await getExternalAuthority()).publicStatus(id) : null }
            );
          } catch { botDiscoveryUnavailable = true; }
        }
        const terms = String(args?.query || "").toLowerCase().split(/\s+/).filter(Boolean);
        const registered = (Array.isArray(raw?.registered) ? raw.registered : []).filter((agent) => {
          const haystack = `${agent.agentId || ""} ${agent.engine || ""} ${agent.role || ""} ${agent.workspace || ""}`.toLowerCase();
          return terms.every((term) => haystack.includes(term));
        }).map((agent) => ({ ...agent, kind: "agent" }));
        const discoveredSessions = (Array.isArray(raw?.discoveredSessions) ? raw.discoveredSessions : []).map((session) => {
          if (authContext?.kind !== "peer") return session;
          const { preview, matchSnippet, ...metadata } = session;
          return metadata;
        });
        const sessions = discoveredSessions.map((session) => ({ ...session, kind: "session" }));
        const maxItems = Math.max(1, Math.min(Number(args?.limit) || 12, 30));
        const combined = [...bots, ...registered, ...sessions];
        const result = {
          ...raw,
          discoveredSessions,
          bots: bots.slice(0, maxItems),
          totalBots: bots.length,
          ...(botDiscoveryUnavailable ? { botDiscoveryUnavailable: true } : {}),
          agents: combined.slice(0, maxItems),
          agentsTruncated: combined.length > maxItems,
          ...(rooms.length > 0 ? { rooms } : {}),
          workbenchUrl: links.workbenchUrl,
          sessionUrlTemplate: links.sessionUrlTemplate,
        };
        return okResult(JSON.stringify(result), result);
      },
    },
    {
      name: "agent_project",
      title: "Manage projects",
      description: "List/create/register projects.",
      inputSchema: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["list", "create", "register"] },
          project: { type: "string" },
          name: { type: "string" },
          path: { type: "string" },
          parent_dir: { type: "string" },
          git_init: { type: "boolean" },
          engines: { type: "array", items: { type: "string" } },
          engine: { type: "string" },
          query: { type: "string" },
          limit: { type: "integer", minimum: 1, maximum: 100 },
          from_agent: { type: "string" },
          control_pin: { type: "string" },
        },
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false, idempotentHint: false },
      _meta: toolMeta("Managing agent project", "Agent project updated", CONTROL_SECURITY_SCHEMES),
      async handler(args, { authContext }) {
        const action = typeof args?.action === "string" ? args.action.trim().toLowerCase() : "list";
        if (!action || action === "list") {
          requireAgentReadCapability(auth, config, authContext);
        } else {
          auth.requireCapability("ALLOW_AGENTS", config.state.allowAgents, args.control_pin, authContext);
        }
        const hub = await resolveHub();
        const result = await hub.manageProject(args, { caller: authContext?.caller });
        return okResult(JSON.stringify(result), result);
      },
    },
    {
      name: "agent_register",
      title: "Register agent",
      description: "Register/renew an agent.",
      inputSchema: {
        type: "object",
        properties: {
          agent_id: { type: "string" },
          aliases: { type: "array", items: { type: "string" } },
          engine: { type: "string" },
          role: { type: "string" },
          workspace: { type: "string" },
          delivery_mode: { type: "string", enum: ["push", "inbox"] },
          target_id: { type: "string" },
          status: { type: "string" },
          ttl_seconds: { type: "integer", minimum: 60, maximum: 604800 },
          from_agent: { type: "string" },
          control_pin: { type: "string" },
        },
        required: ["agent_id"],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false, idempotentHint: false },
      _meta: toolMeta("Registering agent", "Agent registered", CONTROL_SECURITY_SCHEMES),
      async handler(args, { authContext }) {
        auth.requireCapability("ALLOW_AGENTS", config.state.allowAgents, args.control_pin, authContext);
        const hub = await resolveHub();
        const result = await hub.registerAgent(args, { caller: authContext?.caller });
        return okResult(JSON.stringify(result), result);
      },
    },
    {
      name: "agent_dispatch",
      title: "Dispatch task to an agent",
      description: "Dispatch task; returns workbenchUrl, key-free sessionUrl.",
      inputSchema: {
        type: "object",
        properties: {
          target: { type: "string" },
          engine: { type: "string" },
          prompt: { type: "string" },
          project: { type: "string" },
          cwd: { type: "string" },
          create_project: { type: "boolean" },
          git_init: { type: "boolean" },
          new_session: { type: "boolean" },
          interrupt: { type: "boolean" },
          delivery_mode: { type: "string", enum: ["auto", "steer", "queue", "interrupt"] },
          title: { type: "string" },
          model: { type: "string" },
          effort: { type: "string" },
          profile: { type: "string" },
          preset: { type: "string", enum: ["handoff", "advisor", "committee"] },
          as_user: { type: "boolean" },
          headless: { type: "boolean" },
          wait_seconds: { type: "integer", minimum: 0, maximum: 20 },
          ttl_seconds: { type: "integer", minimum: 60, maximum: 604800 },
          from_agent: { type: "string", description: "Caller." },
          from_session: { type: "string" },
          reply_to: { type: "string" },
          room_id: { type: "string" },
          control_pin: { type: "string" },
        },
        required: ["prompt"],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true, idempotentHint: false },
      _meta: toolMeta("Dispatching agent task", "Agent task dispatched", CONTROL_SECURITY_SCHEMES),
      async handler(args, { authContext }) {
        auth.requireCapability("ALLOW_AGENTS", config.state.allowAgents, args.control_pin, authContext);
        const hub = await resolveHub();
        if (args?.room_id) {
          throw new Error("Group rooms are disabled in this preview.");
        }
        if (args?.target && authContext?.kind !== "peer") {
          const candidateId = String(args.target || "").trim().replace(/^bot:/i, "");
          if (/^[a-zA-Z0-9_-]{1,100}$/.test(candidateId)) {
            let ownStore = null;
            let store = null;
            try {
              store = typeof getBotStore === "function"
                ? await getBotStore()
                : (ownStore = createBotStore({
                    dataDir: resolveBotDataDir({ config, homeDir: hub?.homeDir, env: hub?.env || process.env }),
                    deviceId: String(config?.state?.deviceId || "local"),
                  }));
              const bot = store.get(candidateId);
              if (bot && bot.runtimeKind === "external") {
                if (typeof getExternalBotAdapter !== "function") throw new Error("External bot service is unavailable.");
                const adapter = await getExternalBotAdapter();
                const dispatched = await sendExternalDirectMessage({
                  adapter,
                  store,
                  botId: bot.botId,
                  content: String(args.prompt || ""),
                  waitSeconds: args.wait_seconds,
                });
                try { onBotsChanged?.(); } catch {}
                const result = withTaskRemoteLinks(dispatched, { config, authContext, fallbackEngine: "external" });
                return okResult(JSON.stringify(result), result);
              }
              if (bot && bot.runtimeKind !== "external") {
                if (!bot.enabled) throw new Error("Bot is disabled.");
                const runtime = store.runtime(bot.botId);
                const hasSession = Boolean(runtime?.engine && runtime?.sessionId);
                const targetEngine = hasSession ? runtime.engine : String(bot.defaultEngine || args.engine || "").trim().toLowerCase();
                if (!targetEngine) throw new Error("Bot has no default engine configured.");
                const needsContext = !hasSession || runtime.contextRevision !== runtime.pointerRevision || runtime.injectedGeneration !== runtime.contextGeneration;
                const botContext = needsContext
                  ? [["SOUL.md", "SOUL"], ["MEMORY.md", "MEMORY"], ["AGENTS.md", "AGENTS"]]
                      .map(([file, label]) => {
                        const doc = store.readDocument(bot.botId, file);
                        return doc ? `[Bot ${label}]\n${doc}` : "";
                      })
                      .filter(Boolean)
                      .join("\n\n")
                  : "";
                const deliveryId = `mcp_${randomUUID().replace(/-/g, "").slice(0, 24)}`;
                const contentHash = createHash("sha256").update(String(args.prompt || ""), "utf8").digest("hex");
                const reservation = store.beginDelivery(bot.botId, {
                  deliveryId,
                  contentHash,
                  binding: {
                    intent: hasSession ? "message" : "create",
                    engine: targetEngine,
                    contextGeneration: runtime.contextGeneration,
                  },
                });
                const promptText = botContext ? `${botContext}\n\n${args.prompt}` : args.prompt;
                const mode = bot.permissions?.engineModes?.[targetEngine] || "";
                const raw = await hub.dispatchTask(
                  {
                    ...args,
                    target: hasSession ? `${runtime.engine}:${runtime.sessionId}` : targetEngine,
                    engine: targetEngine,
                    cwd: args.cwd || bot.defaultCwd || "",
                    model: args.model || bot.defaultModel || "",
                    effort: args.effort || bot.defaultEffort || "",
                    ...(mode ? { mode } : {}),
                    new_session: !hasSession,
                    prompt: promptText,
                  },
                  { caller: authContext?.caller }
                );
                const task = raw?.task || {};
                if (task.taskId) {
                  try { store.attachDeliveryTask(bot.botId, deliveryId, String(task.taskId)); } catch {}
                  try { store.recordInteraction(bot.botId); } catch {}
                  if (!hasSession && task.sessionId) {
                    try { store.bindCreatedTask(task); } catch {}
                  } else if (hasSession) {
                    try { store.markContextInjected(bot.botId, runtime.pointerRevision, runtime.contextGeneration); } catch {}
                  }
                  if (["completed", "failed", "cancelled"].includes(task.status)) {
                    try { store.completeDeliveryByTask(String(task.taskId), task.status); } catch {}
                  }
                } else if (reservation.inserted) {
                  try { store.failUnsentDelivery(bot.botId, deliveryId); } catch {}
                }
                try { onBotsChanged?.(); } catch {}
                const result = withTaskRemoteLinks(
                  { ...raw, botId: bot.botId, deliveryId, runtime: store.runtime(bot.botId) },
                  { config, authContext, fallbackEngine: targetEngine }
                );
                return okResult(JSON.stringify(result), result);
              }
            } finally {
              ownStore?.close?.();
            }
          }
        }
        const raw = await hub.dispatchTask(args, { caller: authContext?.caller });
        const result = withTaskRemoteLinks(raw, { config, authContext, fallbackEngine: args?.engine || "" });
        return okResult(JSON.stringify(result), result);
      },
    },
    {
      name: "agent_result",
      title: "Agent task result",
      description: "Query/cancel/report task; returns workbenchUrl, key-free sessionUrl.",
      inputSchema: {
        type: "object",
        properties: {
          task_id: { type: "string" },
          action: { type: "string", enum: ["get", "cancel", "complete", "fail", "input_required"] },
          message: { type: "string" },
          result_text: { type: "string" },
          output_cursor: { type: "integer", minimum: 0 },
          max_chars: { type: "integer", minimum: 200, maximum: 32000 },
          from_agent: { type: "string" },
          from_session: { type: "string" },
          control_pin: { type: "string" },
        },
        required: ["task_id"],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false, idempotentHint: false },
      _meta: toolMeta("Checking agent task result", "Agent task status ready", CONTROL_SECURITY_SCHEMES),
      async handler(args, { authContext }) {
        const action = typeof args?.action === "string" ? args.action.trim().toLowerCase() : "get";
        if (!action || action === "get") {
          requireAgentReadCapability(auth, config, authContext);
        } else {
          auth.requireCapability("ALLOW_AGENTS", config.state.allowAgents, args.control_pin, authContext);
        }
        const taskId = typeof args?.task_id === "string" ? args.task_id.trim() : "";
        if (taskId.startsWith("mcp_") && typeof getExternalBotAdapter === "function") {
          const adapter = await getExternalBotAdapter();
          const external = await readExternalDirectResult(adapter, { deliveryId: taskId });
          if (external) {
            if (action && action !== "get") throw new Error("External bot deliveries can only be queried.");
            const result = withTaskRemoteLinks(external, { config, authContext, fallbackEngine: "external" });
            return okResult(JSON.stringify(result), result);
          }
        }
        const hub = await resolveHub();
        try {
          const raw = await hub.getOrUpdateResult(args, { caller: authContext?.caller });
          const result = withTaskRemoteLinks(raw, { config, authContext });
          return okResult(JSON.stringify(result), result);
        } catch (error) {
          if (!/Task not found or expired/.test(String(error?.message || "")) || typeof getExternalBotAdapter !== "function") throw error;
          const adapter = await getExternalBotAdapter();
          const external = await readExternalDirectResult(adapter, { deliveryId: args.task_id });
          if (!external) throw error;
          if (action && action !== "get") throw new Error("External bot deliveries can only be queried.");
          const result = withTaskRemoteLinks(external, { config, authContext, fallbackEngine: "external" });
          return okResult(JSON.stringify(result), result);
        }
      },
    },
    {
      name: "agent_notify",
      title: "Notify agent or inbox",
      description: "Send/steer/interrupt agent, read inbox/session, ask_user, or manage reply_url tickets.",
      inputSchema: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["send", "steer", "interrupt", "inbox", "session_read", "room_read", "room_post", "ask_user", "create_reply_url", "list_reply_urls", "revoke_reply_url"] },
          to_agent: { type: "string" },
          engine: { type: "string" },
          message: { type: "string" },
          title: { type: "string" },
          cwd: { type: "string" },
          as_user: { type: "boolean" },
          delivery_mode: { type: "string", enum: ["auto", "steer", "queue", "interrupt"] },
          interrupt: { type: "boolean" },
          task_id: { type: "string" },
          from_agent: { type: "string" },
          from_session: { type: "string" },
          reply_to: { type: "string" },
          room_id: { type: "string" },
          anchor: { type: "string" },
          options: { type: "array", items: { type: "string" } },
          multi_select: { type: "boolean" },
          policy_ack: { type: "string" },
          mark_read: { type: "boolean" },
          include_read: { type: "boolean" },
          limit: { type: "integer", minimum: 1, maximum: 100 },
          ticket_id: { type: "string" },
          label: { type: "string" },
          ttl_minutes: { type: "integer", minimum: 5, maximum: 1440 },
          max_uses: { type: "integer", minimum: 1, maximum: 100 },
          require_hmac: { type: "boolean" },
          peer_reply_url: { type: "string" },
          control_pin: { type: "string" },
        },
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true, idempotentHint: false },
      _meta: toolMeta("Delivering agent notification", "Agent notification complete", CONTROL_SECURITY_SCHEMES),
      async handler(args, { authContext }) {
        const action = typeof args?.action === "string" ? args.action.trim().toLowerCase() : "";
        if (action === "create_reply_url") {
          auth.requireCapability("ALLOW_AGENTS", config.state.allowAgents, args.control_pin, authContext);
          if (authContext?.kind === "peer") {
            throw new Error("Reply tickets require owner authorization.");
          }
          const targetSession = String(args.to_agent || args.reply_to || args.from_session || "").trim();
          const created = ticketStore.createTicket({
            targetSession,
            engine: args.engine || "",
            label: args.label || args.from_agent || "External Peer",
            ttlMinutes: args.ttl_minutes,
            maxUses: args.max_uses,
            requireHmac: Boolean(args.require_hmac),
            peerReplyUrl: args.peer_reply_url || "",
          });
          const port = Number(config?.state?.port || 8787) || 8787;
          const localUrl = `http://127.0.0.1:${port}/r/${created.token}`;
          const publicOrigin = resolveReplyPublicOrigin(config);
          const tunnelOnline = Boolean(publicOrigin);
          const replyUrl = tunnelOnline ? `${publicOrigin}/r/${created.token}` : null;
          try {
            audit?.record?.({
              tool: "reply_ticket_create",
              ok: true,
              authKind: authContext?.kind || "owner",
              ticketId: created.ticket.ticketId,
              label: created.ticket.label,
            });
          } catch {}
          try {
            onReplyTicketsChanged?.({
              action: "created",
              ticketId: created.ticket.ticketId,
              sessionKey: created.ticket.targetSession.sessionKey,
            });
          } catch {}
          const payload = {
            ok: true,
            action: "create_reply_url",
            ticketId: created.ticket.ticketId,
            replyUrl,
            localUrl,
            tunnelOnline,
            ...(tunnelOnline
              ? {}
              : {
                  notice: "公网隧道未开启，当前仅返回本机回执地址 localUrl；开启公网隧道后重新签发即可获得公网 replyUrl。",
                }),
            targetSession: created.ticket.targetSession,
            label: created.ticket.label,
            expiresAt: created.ticket.expiresAt,
            ttlMinutes: created.ticket.ttlMinutes,
            maxUses: created.ticket.maxUses,
            requireHmac: created.ticket.requireHmac,
            peerReplyUrl: created.ticket.peerReplyUrl,
            ...(created.signingSecret
              ? {
                  signingSecret: created.signingSecret,
                  signatureHeader: REPLY_TICKET_SIGNATURE_HEADER,
                }
              : {}),
          };
          return okResult(JSON.stringify(payload), payload);
        }
        if (action === "list_reply_urls") {
          requireAgentReadCapability(auth, config, authContext);
          if (authContext?.kind === "peer") {
            throw new Error("Reply tickets require owner authorization.");
          }
          const sessionFilter = String(args.to_agent || args.reply_to || args.from_session || "").trim();
          const tickets = ticketStore.listTickets({
            sessionKey: sessionFilter,
            engine: args.engine || "",
            ticketId: args.ticket_id || "",
            includeMessages: true,
          });
          const maxItems = Math.max(1, Math.min(Number(args.limit) || 20, 100));
          const sliced = tickets.slice(0, maxItems);
          const payload = {
            ok: true,
            action: "list_reply_urls",
            count: sliced.length,
            total: tickets.length,
            tickets: sliced,
          };
          return okResult(JSON.stringify(payload), payload);
        }
        if (action === "revoke_reply_url") {
          auth.requireCapability("ALLOW_AGENTS", config.state.allowAgents, args.control_pin, authContext);
          if (authContext?.kind === "peer") {
            throw new Error("Reply tickets require owner authorization.");
          }
          const ticketId = String(args.ticket_id || "").trim();
          if (!ticketId) throw new Error("ticket_id is required to revoke a reply URL.");
          const revoked = ticketStore.revokeTicket(ticketId);
          if (!revoked) throw new Error(`Reply ticket not found: ${ticketId}`);
          try {
            audit?.record?.({
              tool: "reply_ticket_revoke",
              ok: true,
              authKind: authContext?.kind || "owner",
              ticketId: revoked.ticketId,
              label: revoked.label,
            });
          } catch {}
          try {
            onReplyTicketsChanged?.({
              action: "revoked",
              ticketId: revoked.ticketId,
              sessionKey: revoked.targetSession.sessionKey,
            });
          } catch {}
          const payload = {
            ok: true,
            action: "revoke_reply_url",
            ticket: revoked,
          };
          return okResult(JSON.stringify(payload), payload);
        }
        if (action === "ask_user") {
          auth.requireCapability("ALLOW_AGENTS", config.state.allowAgents, args.control_pin, authContext);
          const hub = await resolveHub();
          const rs = await resolveRoomService(hub);
          if (!rs) throw new Error("Room service is unavailable.");
          const res = await rs.createPendingQuestion({
            roomId: args.room_id || "",
            sessionKey: args.reply_to || args.from_session || "",
            callerAgent: args.from_agent || authContext?.caller?.id || "agent",
            engine: args.engine || "",
            title: args.title || args.message || "",
            contextSummary: args.message || "",
            options: Array.isArray(args.options) ? args.options : [],
            multiSelect: Boolean(args.multi_select),
          });
          return okResult(JSON.stringify(res), res);
        }
        if (action === "session_read") {
          requireAgentReadCapability(auth, config, authContext);
          const hub = await resolveHub();
          const res = await resolveAndReadSession({
            target: args.to_agent || "",
            engine: args.engine || "",
            limit: args.limit,
            anchor: args.anchor || "",
            agentHub: hub,
            getSessionController: () => resolveSessionController(hub),
            config,
            authContext,
          });
          return okResult(JSON.stringify(res), res);
        }
        if (action === "room_read") {
          requireAgentReadCapability(auth, config, authContext);
          const externalRoomRead = authContext?.kind === "peer" && authContext?.contactType === "contact" && authContext?.externalRoomPost === true;
          if (args?.anchor && isHandoffAnchorRef(args.anchor)) {
            if (externalRoomRead) throw new Error("Handoff snapshots are private.");
            const handoffDir = resolveDefaultHandoffDir(agentHub?.homeDir || config?.state?.homedir);
            const snap = readHandoffSnapshot(args.anchor, { handoffDir });
            if (!snap) throw new Error(`Handoff snapshot not found: ${args.anchor}`);
            const payload = { ok: true, kind: "handoff_snapshot", handoff: snap };
            return okResult(JSON.stringify(payload), payload);
          }
          throw new Error("Group rooms are disabled in this preview.");
        }
        if (action === "room_post") {
          throw new Error("Group rooms are disabled in this preview.");
        }
        if (action === "inbox" && !args?.mark_read) {
          requireAgentReadCapability(auth, config, authContext);
        } else {
          auth.requireCapability("ALLOW_AGENTS", config.state.allowAgents, args.control_pin, authContext);
        }
        const hub = await resolveHub();
        const notifyAction = String(args?.action || "").trim().toLowerCase() || ((args?.to_agent || args?.task_id) && (args?.message || args?.interrupt) ? "send" : "inbox");
        if (notifyAction === "send" && args?.to_agent && authContext?.kind !== "peer") {
          const candidateId = String(args.to_agent || "").trim().replace(/^bot:/i, "");
          if (/^[a-zA-Z0-9_-]{1,100}$/.test(candidateId)) {
            let ownStore = null;
            try {
              const store = typeof getBotStore === "function"
                ? await getBotStore()
                : (ownStore = createBotStore({
                    dataDir: resolveBotDataDir({ config, homeDir: hub?.homeDir, env: hub?.env || process.env }),
                    deviceId: String(config?.state?.deviceId || "local"),
                  }));
              const bot = store.get(candidateId);
              if (bot?.runtimeKind === "external") {
                if (typeof getExternalBotAdapter !== "function") throw new Error("External bot service is unavailable.");
                const adapter = await getExternalBotAdapter();
                const dispatched = await sendExternalDirectMessage({
                  adapter,
                  store,
                  botId: bot.botId,
                  content: String(args.message || ""),
                  waitSeconds: 0,
                });
                try { onBotsChanged?.(); } catch {}
                const result = { ...dispatched, action: "send" };
                return okResult(JSON.stringify(result), result);
              }
            } finally {
              ownStore?.close?.();
            }
          }
        }
        const result = await hub.notifyOrInbox(args, { caller: authContext?.caller });
        return okResult(JSON.stringify(result), result);
      },
    },
  ];
}
