import { randomUUID } from "node:crypto";

export const DIRECT_MEMBER_ID = "direct";
export const DIRECT_ROOM_PREFIX = "direct_";

export function directRoomId(botId) {
  const id = String(botId || "").trim();
  if (!/^[a-zA-Z0-9_-]{1,100}$/.test(id)) throw new Error("Invalid external bot identity");
  return `${DIRECT_ROOM_PREFIX}${id}`;
}

export function isDirectRoomId(roomId, botId = "") {
  const value = String(roomId || "");
  if (!value.startsWith(DIRECT_ROOM_PREFIX)) return false;
  if (!botId) return /^direct_[a-zA-Z0-9_-]{1,100}$/.test(value);
  return value === directRoomId(botId);
}

export function isDirectInboxTarget({ botId, roomId, memberId } = {}) {
  return isDirectRoomId(roomId, botId) && String(memberId || "") === DIRECT_MEMBER_ID;
}

export function mapInboxStatusToTaskStatus(status) {
  if (status === "done") return "completed";
  if (status === "failed") return "failed";
  if (["queued", "waking", "claimed", "running"].includes(status)) return "running";
  return status || "unknown";
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function botContextBlocks(store, botId) {
  if (!store || typeof store.readDocument !== "function") return "";
  return [["SOUL.md", "SOUL"], ["MEMORY.md", "MEMORY"], ["AGENTS.md", "AGENTS"]]
    .map(([file, label]) => {
      const content = store.readDocument(botId, file);
      return content ? `[Bot ${label}]\n${content}` : "";
    })
    .filter(Boolean)
    .join("\n\n");
}

export function formatDirectDispatchResult({ botId, deliveryId, snapshot, wake = null }) {
  const status = snapshot?.status || wake?.status || "queued";
  const taskStatus = mapInboxStatusToTaskStatus(status);
  const reply = snapshot?.reply || "";
  return {
    ok: !["failed"].includes(status) && wake?.ok !== false,
    botId,
    deliveryId,
    taskId: deliveryId,
    engine: "external",
    status: taskStatus,
    inboxStatus: status,
    ...(wake?.transport ? { transport: wake.transport } : {}),
    ...(reply ? { reply, result_text: reply } : {}),
    ...(snapshot?.replyStatus ? { replyStatus: snapshot.replyStatus } : {}),
    task: {
      taskId: deliveryId,
      engine: "external",
      status: taskStatus,
      ...(reply ? { result: { summary: reply.slice(0, 140), text: reply } } : {}),
    },
  };
}

export async function waitForDirectReply(adapter, botId, deliveryId, waitSeconds = 0) {
  const waitMs = Math.min(Math.max(Number(waitSeconds) || 0, 0), 20) * 1000;
  let snapshot = adapter.inboxStatus(botId, deliveryId);
  if (waitMs <= 0) return snapshot;
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline && snapshot && !["done", "failed"].includes(snapshot.status)) {
    await sleep(250);
    snapshot = adapter.inboxStatus(botId, deliveryId);
  }
  return snapshot;
}

export async function sendExternalDirectMessage({
  adapter,
  store = null,
  botId,
  content,
  deliveryId = "",
  waitSeconds = 0,
} = {}) {
  if (!adapter || typeof adapter.wakeInbox !== "function") throw new Error("External bot service is unavailable.");
  const id = String(botId || "").trim();
  const text = typeof content === "string" ? content.trim() : "";
  if (!text || text.length > 64000) throw new Error("Message content is required and must be at most 64000 characters.");
  const bot = store?.get?.(id);
  if (store && (!bot || bot.runtimeKind !== "external")) throw new Error("External bot not found");
  if (bot && bot.enabled === false) throw new Error("Bot is disabled.");
  const live = typeof adapter.status === "function" ? await adapter.status(id) : null;
  const paired = live?.bot?.status || live?.external?.status || "";
  if (paired && paired !== "active") throw new Error("External Bot must be paired first.");
  if (typeof adapter.ensureDirectMember === "function") adapter.ensureDirectMember(id);
  const requestedId = String(deliveryId || "").trim();
  const nextDeliveryId = requestedId || `mcp_${randomUUID().replace(/-/g, "").slice(0, 24)}`;
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(nextDeliveryId)) throw new Error("Valid deliveryId is required.");
  const context = botContextBlocks(store, id);
  const cwd = bot?.defaultCwd ? `[Bot CWD]\n${bot.defaultCwd}` : "";
  const payload = [context, cwd, text].filter(Boolean).join("\n\n");
  const wake = await adapter.wakeInbox({
    botId: id,
    roomId: directRoomId(id),
    memberId: DIRECT_MEMBER_ID,
    deliveryId: nextDeliveryId,
    content: payload,
  });
  const snapshot = await waitForDirectReply(adapter, id, nextDeliveryId, waitSeconds);
  return formatDirectDispatchResult({ botId: id, deliveryId: nextDeliveryId, snapshot, wake });
}

export async function readExternalDirectResult(adapter, { botId = "", deliveryId }) {
  if (!adapter || typeof adapter.inboxStatus !== "function") throw new Error("External bot service is unavailable.");
  const id = String(deliveryId || "").trim();
  if (!id) throw new Error("task_id is required.");
  let resolvedBotId = String(botId || "").trim();
  if (!resolvedBotId && typeof adapter.findInboxDelivery === "function") {
    resolvedBotId = adapter.findInboxDelivery(id)?.botId || "";
  }
  if (!resolvedBotId) return null;
  const snapshot = adapter.inboxStatus(resolvedBotId, id);
  if (!snapshot) return null;
  return formatDirectDispatchResult({ botId: resolvedBotId, deliveryId: id, snapshot });
}

export function inboxMemberChecker(authority, roomsMember = null) {
  return ({ botId, roomId, memberId }) => {
    if (isDirectInboxTarget({ botId, roomId, memberId })) {
      const current = authority?.member?.(roomId, botId);
      return Boolean(current && current.member_id === memberId);
    }
    return typeof roomsMember === "function" ? Boolean(roomsMember({ botId, roomId, memberId })) : false;
  };
}
