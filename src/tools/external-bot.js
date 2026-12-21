import { createHash } from "node:crypto";
import { okResult } from "../core/protocol.js";

const result = (value) => okResult(JSON.stringify(value), value);

export function createExternalBotTools({ getExternalAuthority, projectBotReply, ensureRoomService }) {
  async function context(authContext, scope) {
    if (authContext?.kind !== "external-bot" || !authContext.scopes?.includes(scope) || typeof getExternalAuthority !== "function") throw new Error("Bot authorization required.");
    return { authority: await getExternalAuthority(), botId: authContext.botId, credentialHash: authContext.credentialHash };
  }
  const delivery = { type: "string", pattern: "^[a-zA-Z0-9_-]{1,128}$" };
  return [
    {
      name: "bot_inbox_claim", description: "Claim a pending delivery for this bot.",
      inputSchema: { type: "object", properties: { deliveryId: delivery, claimId: delivery }, additionalProperties: false },
      async handler({ deliveryId, claimId = "" }, { authContext }) {
        const { authority, botId, credentialHash } = await context(authContext, "bot_inbox_claim");
        const rooms = await ensureRoomService?.();
        if (!rooms?.isExternalBotMember) throw new Error("Room authorization is unavailable.");
        authority.bindRoomDb?.(rooms.uiDb);
        const item = authority.claimInboxHash(botId, credentialHash, deliveryId, rooms.isExternalBotMember, claimId);
        return result({ ok: Boolean(item), delivery: item });
      },
    },
    {
      name: "bot_reply", description: "Post a final reply for a claimed delivery.",
      inputSchema: { type: "object", properties: { deliveryId: delivery, content: { type: "string", minLength: 1, maxLength: 64000 }, status: { type: "string", enum: ["done", "failed"] } }, required: ["deliveryId", "content", "status"], additionalProperties: false },
      async handler({ deliveryId, content, status }, { authContext }) {
        const { authority, botId, credentialHash } = await context(authContext, "bot_reply");
        if (typeof projectBotReply !== "function") throw new Error("Bot reply projection is unavailable.");
        const rooms = await ensureRoomService?.();
        if (!rooms?.isExternalBotMember) throw new Error("Room authorization is unavailable.");
        authority.bindRoomDb?.(rooms.uiDb);
        const reply = authority.prepareInboxReply(botId, credentialHash, deliveryId, content, status, rooms.isExternalBotMember);
        if (!reply.projected) {
          const clientMsgId = `external_${createHash("sha256").update(JSON.stringify([botId, deliveryId])).digest("hex").slice(0, 48)}`;
          await projectBotReply({ botId, credentialHash, deliveryId, roomId: reply.roomId, memberId: reply.memberId, content: reply.content, status, clientMsgId });
          authority.finishInboxReply(botId, credentialHash, deliveryId, rooms.isExternalBotMember);
        }
        return result({ ok: true, deliveryId, status });
      },
    },
    {
      name: "bot_heartbeat", description: "Update this bot's online status.",
      inputSchema: { type: "object", properties: { deliveryId: delivery }, additionalProperties: false },
      async handler({ deliveryId = "" }, { authContext }) {
        const { authority, botId, credentialHash } = await context(authContext, "bot_heartbeat");
        const rooms = deliveryId ? await ensureRoomService?.() : null;
        if (deliveryId && !rooms?.isExternalBotMember) throw new Error("Room authorization is unavailable.");
        if (rooms?.uiDb) authority.bindRoomDb?.(rooms.uiDb);
        return result(authority.heartbeatBot(botId, credentialHash, deliveryId, rooms?.isExternalBotMember));
      },
    },
  ];
}

export function createOwnerBotTool({ getExternalBotAdapter, config }) {
  return {
    name: "bot_create", description: "Create a bot using JSON config such as {\"requestId\":\"id\",\"transports\":[{\"type\":\"signal_poll\"}]}.",
    inputSchema: { type: "object", properties: { config: { type: "string", maxLength: 32768 } }, required: ["config"], additionalProperties: false },
    async handler(args, { authContext }) {
      if (!["secret-key", "local"].includes(authContext?.kind) || typeof getExternalBotAdapter !== "function") throw new Error("Owner authorization required.");
      if (config?.state?.allowAgents === false) throw new Error("Agent capability is disabled.");
      let input;
      try { input = JSON.parse(args.config); } catch { throw new Error("Invalid bot configuration JSON."); }
      if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).some((key) => !["requestId", "name", "avatar", "description", "permissions", "transports"].includes(key))) throw new Error("Invalid bot configuration.");
      const adapter = await getExternalBotAdapter();
      const created = await adapter.createReferenceEnrollment(input);
      return result(created);
    },
  };
}
