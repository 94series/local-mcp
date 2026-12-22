import { createHash, randomUUID } from "node:crypto";
import { okResult } from "../core/protocol.js";
import { normalizeBotAvatar } from "../bots/avatar.js";
import { seedBotAvatar } from "../ui/public/bot-avatar-gallery.js";
import { createBotStore } from "../bots/store.js";
import { resolveBotDataDir } from "../bots/catalog.js";
import { inboxMemberChecker, isDirectRoomId } from "../bots/direct-inbox.js";

const result = (value) => okResult(JSON.stringify(value), value);

export function createExternalBotTools({ getExternalAuthority, projectBotReply, ensureRoomService }) {
  async function context(authContext, scope) {
    if (authContext?.kind !== "external-bot" || !authContext.scopes?.includes(scope) || typeof getExternalAuthority !== "function") throw new Error("Bot authorization required.");
    return { authority: await getExternalAuthority(), botId: authContext.botId, credentialHash: authContext.credentialHash };
  }
  async function memberCheck(authority) {
    const rooms = typeof ensureRoomService === "function" ? await ensureRoomService().catch(() => null) : null;
    if (rooms?.uiDb) authority.bindRoomDb?.(rooms.uiDb);
    return { rooms, isCurrentMember: inboxMemberChecker(authority, rooms?.isExternalBotMember) };
  }
  const delivery = { type: "string", pattern: "^[a-zA-Z0-9_-]{1,128}$" };
  return [
    {
      name: "bot_inbox_claim", description: "Claim a pending delivery for this bot.",
      inputSchema: { type: "object", properties: { deliveryId: delivery, claimId: delivery }, additionalProperties: false },
      async handler({ deliveryId, claimId = "" }, { authContext }) {
        const { authority, botId, credentialHash } = await context(authContext, "bot_inbox_claim");
        const { isCurrentMember } = await memberCheck(authority);
        const item = authority.claimInboxHash(botId, credentialHash, deliveryId, isCurrentMember, claimId);
        return result({ ok: Boolean(item), delivery: item });
      },
    },
    {
      name: "bot_reply", description: "Post a final reply for a claimed delivery.",
      inputSchema: { type: "object", properties: { deliveryId: delivery, content: { type: "string", minLength: 1, maxLength: 64000 }, status: { type: "string", enum: ["done", "failed"] } }, required: ["deliveryId", "content", "status"], additionalProperties: false },
      async handler({ deliveryId, content, status }, { authContext }) {
        const { authority, botId, credentialHash } = await context(authContext, "bot_reply");
        const { isCurrentMember } = await memberCheck(authority);
        const reply = authority.prepareInboxReply(botId, credentialHash, deliveryId, content, status, isCurrentMember);
        if (!reply.projected) {
          const clientMsgId = `external_${createHash("sha256").update(JSON.stringify([botId, deliveryId])).digest("hex").slice(0, 48)}`;
          if (isDirectRoomId(reply.roomId, botId)) {
            authority.projectInboxReply({ botId, credentialHash, deliveryId, clientMsgId, isCurrentMember });
          } else {
            if (typeof projectBotReply !== "function") throw new Error("Bot reply projection is unavailable.");
            await projectBotReply({ botId, credentialHash, deliveryId, roomId: reply.roomId, memberId: reply.memberId, content: reply.content, status, clientMsgId });
          }
          authority.finishInboxReply(botId, credentialHash, deliveryId, isCurrentMember);
        }
        return result({ ok: true, deliveryId, status });
      },
    },
    {
      name: "bot_heartbeat", description: "Update this bot's online status.",
      inputSchema: { type: "object", properties: { deliveryId: delivery }, additionalProperties: false },
      async handler({ deliveryId = "" }, { authContext }) {
        const { authority, botId, credentialHash } = await context(authContext, "bot_heartbeat");
        const { isCurrentMember } = deliveryId ? await memberCheck(authority) : { isCurrentMember: null };
        return result(authority.heartbeatBot(botId, credentialHash, deliveryId, isCurrentMember));
      },
    },
  ];
}

const BOT_CREATE_JSON_KEYS = new Set([
  "requestId", "name", "avatar", "description", "permissions", "transports", "email",
  "engine", "defaultEngine", "cwd", "defaultCwd", "soul", "memory",
  "model", "defaultModel", "effort", "defaultEffort", "runtimeKind", "source",
]);

export function createOwnerBotTool({ getExternalBotAdapter, getBotStore = null, getSessionController = null, getAgentHub = null, agentHub = null, getOwnerId = null, onBotsChanged = null, config }) {
  return {
    name: "bot_create",
    description: "Create local/external bot (owner auth) with engine/cwd/avatar/SOUL/MEMORY; returns botId, guide, expiresAt.",
    inputSchema: {
      type: "object",
      properties: {
        config: { type: "string", maxLength: 32768, description: "JSON config; external transports support webhook, email(format?:'id'|'json'), or signal_poll." },
        name: { type: "string", maxLength: 100 },
        engine: { type: "string", maxLength: 64 },
        cwd: { type: "string", maxLength: 1024 },
        soul: { type: "string", maxLength: 64000 },
        memory: { type: "string", maxLength: 8000 },
        avatar: { type: "string", maxLength: 2048 },
        email: { type: "string", maxLength: 254 },
        model: { type: "string", maxLength: 200 },
        effort: { type: "string", maxLength: 64 },
        requestId: { type: "string", maxLength: 128 },
      },
      additionalProperties: false,
    },
    async handler(args = {}, { authContext }) {
      if (!["secret-key", "local"].includes(authContext?.kind)) throw new Error("Owner authorization required.");
      if (config?.state?.allowAgents === false) throw new Error("Agent capability is disabled.");
      let parsedConfig = {};
      if (args.config !== undefined) {
        try { parsedConfig = JSON.parse(args.config); } catch { throw new Error("Invalid bot configuration JSON."); }
        if (!parsedConfig || typeof parsedConfig !== "object" || Array.isArray(parsedConfig) || Object.keys(parsedConfig).some((key) => !BOT_CREATE_JSON_KEYS.has(key))) {
          throw new Error("Invalid bot configuration.");
        }
      }
      const input = { ...parsedConfig };
      for (const key of ["name", "engine", "cwd", "soul", "memory", "avatar", "email", "model", "effort", "requestId"]) {
        if (args[key] !== undefined) input[key] = args[key];
      }
      if (!Array.isArray(input.transports) && typeof input.email === "string" && input.email.trim()) {
        input.transports = [{ type: "email", address: input.email.trim() }];
      }
      const hasTransports = Array.isArray(input.transports) && input.transports.length > 0;
      const rawEngine = String(input.engine ?? input.defaultEngine ?? "").trim().toLowerCase();
      const wantsExternal = hasTransports || rawEngine === "external" || input.runtimeKind === "external";
      if (wantsExternal) {
        if (typeof getExternalBotAdapter !== "function") throw new Error("External bot service is unavailable.");
        const extPayload = {
          requestId: String(input.requestId || `bot_${randomUUID().replace(/-/g, "").slice(0, 20)}`),
          name: String(input.name || "External Bot").trim(),
          ...(input.avatar !== undefined && input.avatar !== "" ? { avatar: input.avatar } : { avatar: seedBotAvatar(String(input.name || "External Bot").trim()) }),
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.permissions !== undefined ? { permissions: input.permissions } : {}),
          ...(input.cwd ?? input.defaultCwd ? { defaultCwd: String(input.cwd ?? input.defaultCwd ?? "").trim() } : {}),
          ...(input.soul !== undefined ? { soul: String(input.soul) } : {}),
          ...(input.memory !== undefined ? { memory: String(input.memory) } : {}),
          ...(typeof input.source === "string" && input.source.trim() ? { source: input.source.trim() } : {}),
          transports: hasTransports ? input.transports : [{ type: "signal_poll" }],
        };
        if (extPayload.defaultCwd && typeof config?.resolveAllowedPath === "function") {
          extPayload.defaultCwd = await config.resolveAllowedPath(extPayload.defaultCwd, { mustExist: true });
        }
        const adapter = await getExternalBotAdapter();
        const created = await adapter.createReferenceEnrollment(extPayload);
        try { onBotsChanged?.(); } catch {}
        return result({
          ...created,
          botId: created?.bot?.botId || "",
          avatar: created?.bot?.avatar ?? extPayload.avatar,
        });
      }

      const name = String(input.name || "").trim();
      if (!name || name.length > 100) throw new Error("Bot name is required.");
      const requestId = input.requestId ? String(input.requestId).trim() : "";
      if (requestId && !/^[a-zA-Z0-9_-]{1,128}$/.test(requestId)) throw new Error("Invalid requestId.");

      const rawCwd = String(input.cwd ?? input.defaultCwd ?? "").trim();
      const resolvedCwd = rawCwd && typeof config?.resolveAllowedPath === "function"
        ? await config.resolveAllowedPath(rawCwd, { mustExist: true })
        : rawCwd;
      const soul = String(input.soul ?? "");
      const memory = String(input.memory ?? "");
      if (soul.length > 64000 || memory.length > 8000) throw new Error("Invalid bot document size.");
      const avatar = input.avatar !== undefined && input.avatar !== ""
        ? normalizeBotAvatar(input.avatar)
        : seedBotAvatar(name);

      const hub = typeof getAgentHub === "function" ? await getAgentHub().catch(() => null) : agentHub;
      const sessionCtl = typeof getSessionController === "function" ? await getSessionController().catch(() => null) : null;
      let engine = rawEngine;
      if (!engine || engine === "auto") {
        const probes = typeof hub?.probeEngines === "function" ? hub.probeEngines() : [];
        const ready = probes.find((p) => p?.engine && (p.available || p.cliReady || p.installed));
        engine = String(ready?.engine || "codex").toLowerCase();
      }
      let defaultModel = String(input.model ?? input.defaultModel ?? "").trim();
      let defaultEffort = String(input.effort ?? input.defaultEffort ?? "").trim();
      let permissions = input.permissions;
      if (sessionCtl) {
        if (!defaultModel || !defaultEffort) {
          try {
            const catalog = await sessionCtl.getModelsCatalog?.({ refresh: false });
            const engCat = catalog?.[engine];
            if (!defaultModel && engCat?.defaultModel) defaultModel = String(engCat.defaultModel);
            if (!defaultEffort && engCat?.defaultEffort) defaultEffort = String(engCat.defaultEffort);
          } catch {}
        }
        if (!permissions && typeof sessionCtl.getPermissionMode === "function") {
          try {
            const perm = await sessionCtl.getPermissionMode({ engine });
            const defaultMode = perm?.available ? (perm.mode || perm.options?.[0]?.id || "") : "";
            if (defaultMode) permissions = { engineModes: { [engine]: defaultMode } };
          } catch {}
        }
      }
      if (!permissions) permissions = { engineModes: {} };

      let ownStore = null;
      const store = typeof getBotStore === "function"
        ? await getBotStore()
        : (ownStore = createBotStore({
            dataDir: resolveBotDataDir({ config, homeDir: hub?.homeDir, env: hub?.env || process.env }),
            deviceId: String(config?.state?.deviceId || "local"),
          }));
      try {
        const configHash = createHash("sha256").update(JSON.stringify({
          name, engine, defaultModel, defaultEffort, defaultCwd: resolvedCwd, soul, memory, avatar, permissions,
        })).digest("hex");
        if (requestId) {
          const existing = store.findByRequestId(requestId, configHash);
          if (existing) {
            return result({
              ok: true,
              recovered: true,
              botId: existing.botId,
              avatar: existing.avatar,
              bot: existing,
              runtime: store.runtime(existing.botId),
            });
          }
        }
        const ownerId = String(getOwnerId?.() || config?.state?.ownerId || config?.state?.deviceId || "local").trim() || "local";
        const bot = store.create({
          ownerId,
          name,
          avatar,
          description: String(input.description || ""),
          defaultEngine: engine,
          defaultModel,
          defaultEffort,
          defaultCwd: resolvedCwd,
          permissions,
          requestId,
          configHash,
        });
        if (soul) store.writeDocument(bot.botId, "SOUL.md", soul);
        if (memory) store.writeDocument(bot.botId, "MEMORY.md", memory);
        try { onBotsChanged?.(); } catch {}
        return result({
          ok: true,
          botId: bot.botId,
          avatar: bot.avatar,
          bot,
          runtime: store.runtime(bot.botId),
        });
      } finally {
        ownStore?.close?.();
      }
    },
  };
}
