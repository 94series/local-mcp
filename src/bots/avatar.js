import { validateAvatar } from "../ui/public/bot-avatar-runtime.js";
import {
  BOT_AVATAR_MATERIALS,
  BOT_AVATAR_STATES,
  defaultColorForShape,
} from "../ui/public/bot-avatar-gallery.js";

const HEX_COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const LOCAL_AVATAR_PATH_RE = /^\/api\/ui\/bots\/avatars\/([a-f0-9]{16,64}\.(?:png|webp|jpg|jpeg))$/i;

export function normalizeHexColor(value, fallback = "") {
  const raw = String(value ?? "").trim();
  if (!raw) return fallback;
  if (!HEX_COLOR_RE.test(raw)) throw new Error("Invalid bot avatar color");
  return raw.toLowerCase();
}

export function normalizeBotAvatar(raw) {
  if (raw === undefined || raw === null || raw === "") return "";
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return "";
    if (trimmed.startsWith("{")) {
      let parsed;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        throw new Error("Invalid bot avatar");
      }
      return normalizeBotAvatar(parsed);
    }
    if (trimmed.length > 2048) throw new Error("Invalid bot avatar");
    if (LOCAL_AVATAR_PATH_RE.test(trimmed)) return trimmed;
    let url;
    try {
      url = new URL(trimmed);
    } catch {
      throw new Error("Invalid bot avatar");
    }
    if (url.protocol !== "https:" || url.username || url.password) {
      throw new Error("Invalid bot avatar");
    }
    return url.href;
  }
  if (typeof raw === "object" && !Array.isArray(raw)) {
    const defInput = raw.kind === "open-bot-avatar" ? raw.definition : raw;
    const validation = validateAvatar(defInput);
    if (!validation.ok) {
      throw new Error(`Invalid bot avatar: ${validation.errors.join("; ")}`);
    }
    const color = normalizeHexColor(raw.color, defaultColorForShape(validation.value.id));
    const material = raw.material === undefined ? "flat" : String(raw.material || "").trim();
    if (!BOT_AVATAR_MATERIALS.includes(material)) {
      throw new Error("Invalid bot avatar material");
    }
    return {
      kind: "open-bot-avatar",
      definition: validation.value,
      color,
      material,
    };
  }
  throw new Error("Invalid bot avatar");
}

export function mapBotRuntimeToAvatarState({
  bot = null,
  runtime = null,
  delivery = null,
  session = null,
  task = null,
  member = null,
  external = null,
  pendingStatus = "",
  permissionReady = true,
  now = Date.now(),
  doneWindowMs = 30000,
} = {}) {
  const deliveryStatus = String(delivery?.status || "").toLowerCase();
  const taskStatus = String(task?.status || "").toLowerCase();
  const sessionStatus = String(session?.status || "").toLowerCase();
  const memberStatus = String(member?.status || "").toLowerCase();
  const memberPhase = String(member?.telemetry?.phase || "").toLowerCase();
  const extStatus = String(external?.status || "").toLowerCase();
  const inboxState = String(external?.inboxState || "").toLowerCase();
  const distillStatus = String(runtime?.state?.memoryDistill?.status || "").toLowerCase();
  const privacyPending = Boolean(runtime?.state?.memoryDistill?.privacyPending);
  const pending = String(pendingStatus || "").toLowerCase();

  if (
    bot?.enabled === false ||
    extStatus === "revoked" ||
    extStatus === "disabled" ||
    deliveryStatus === "failed" ||
    deliveryStatus === "cancelled" ||
    taskStatus === "failed" ||
    taskStatus === "cancelled" ||
    sessionStatus === "error" ||
    sessionStatus === "failed" ||
    memberStatus === "error" ||
    memberStatus === "tripped" ||
    memberStatus === "killed" ||
    memberStatus === "offline" ||
    permissionReady === false
  ) {
    return "blocked";
  }

  if (
    taskStatus === "input_required" ||
    sessionStatus === "waiting" ||
    sessionStatus === "input_required" ||
    memberStatus === "waiting" ||
    deliveryStatus === "queued" ||
    (deliveryStatus === "running" && !delivery?.task_id) ||
    pending === "uncertain" ||
    privacyPending ||
    (bot?.runtimeKind === "external" &&
      (extStatus === "pending_enroll" ||
        extStatus === "pending_challenge" ||
        external?.online === false ||
        inboxState === "queued" ||
        inboxState === "waking"))
  ) {
    return "waiting";
  }

  if (
    memberPhase === "arbitrating" ||
    memberStatus === "arbitrating" ||
    distillStatus === "running" ||
    sessionStatus === "queued" ||
    inboxState === "claimed" ||
    pending === "thinking"
  ) {
    return "thinking";
  }

  if (
    (deliveryStatus === "running" && Boolean(delivery?.task_id)) ||
    taskStatus === "working" ||
    taskStatus === "running" ||
    sessionStatus === "running" ||
    sessionStatus === "busy" ||
    sessionStatus === "working" ||
    memberStatus === "running" ||
    memberStatus === "working" ||
    inboxState === "running" ||
    pending === "running"
  ) {
    return "working";
  }

  const updatedAt = Number(delivery?.updated_at || external?.inboxUpdatedAt || 0);
  if (
    taskStatus === "completed" ||
    sessionStatus === "done" ||
    sessionStatus === "completed" ||
    memberStatus === "done" ||
    memberStatus === "completed" ||
    inboxState === "done" ||
    (deliveryStatus === "completed" && (!updatedAt || now - updatedAt <= doneWindowMs))
  ) {
    return "done";
  }

  return "idle";
}

export function validateAvatarUpload({ dataBase64 = "", mimeType = "" } = {}) {
  const cleanB64 = String(dataBase64 || "").replace(/^data:[^;]+;base64,/i, "").replace(/\s+/g, "");
  if (!cleanB64 || cleanB64.length > 1500000) {
    throw new Error("Invalid avatar upload size.");
  }
  const buffer = Buffer.from(cleanB64, "base64");
  if (!buffer.length || buffer.length > 1024 * 1024) {
    throw new Error("Avatar image must be at most 1 MB.");
  }
  const isPng =
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a;
  const isJpeg = buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  const isWebp =
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
    buffer.subarray(8, 12).toString("ascii") === "WEBP";

  if (isPng) return { buffer, ext: "png", mimeType: "image/png" };
  if (isJpeg) return { buffer, ext: "jpg", mimeType: "image/jpeg" };
  if (isWebp) return { buffer, ext: "webp", mimeType: "image/webp" };
  throw new Error(`Unsupported avatar image format (${String(mimeType || "unknown")}).`);
}

export { BOT_AVATAR_STATES, LOCAL_AVATAR_PATH_RE };
