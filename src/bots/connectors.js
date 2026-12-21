// Copyright (c) 2026 Lovecast Inc. — Adapted from stablyai/orca (MIT License).
// See THIRD_PARTY_NOTICES.md for the full license text.
//
// Unified Bot connectors registry covering Telegram, Feishu/Lark, Slack, Discord, GitHub, Linear,
// Webhook, Email (existing LocalMCP wake transport), and Agent self-registration (existing bot_create).
// Secrets are never returned in plaintext from public views.

import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

export const CONNECTOR_KINDS = Object.freeze([
  "telegram",
  "feishu",
  "slack",
  "discord",
  "github",
  "linear",
  "webhook",
  "email",
  "agent_enroll",
]);

export const CONNECTOR_CATALOG = Object.freeze([
  { kind: "telegram", label: "Telegram", category: "chat", supportsEvents: true, requiresCredentials: true, builtin: false, note: "Requires BotFather token or Telegram app credentials." },
  { kind: "feishu", label: "Feishu / Lark", category: "chat", supportsEvents: true, requiresCredentials: true, builtin: false, note: "Requires Feishu/Lark App ID, secret, and event callback URL." },
  { kind: "slack", label: "Slack", category: "chat", supportsEvents: true, requiresCredentials: true, builtin: false, note: "Requires Slack App token / signing secret." },
  { kind: "discord", label: "Discord", category: "chat", supportsEvents: true, requiresCredentials: true, builtin: false, note: "Requires Discord bot token / public key." },
  { kind: "github", label: "GitHub", category: "dev", supportsEvents: true, requiresCredentials: true, builtin: false, note: "Supports issue/PR/CI webhook events with HMAC signature verification." },
  { kind: "linear", label: "Linear", category: "dev", supportsEvents: true, requiresCredentials: true, builtin: false, note: "Supports issue assigned/created/comment webhook events." },
  { kind: "webhook", label: "Webhook", category: "automation", supportsEvents: true, requiresCredentials: false, builtin: true, note: "Local inbound webhook with HMAC-SHA256 signing secret." },
  { kind: "email", label: "Email Wake", category: "builtin", supportsEvents: false, requiresCredentials: false, builtin: true, note: "Reuses existing LocalMCP email delivery wake (id or json format)." },
  { kind: "agent_enroll", label: "Agent Self-Enroll", category: "builtin", supportsEvents: false, requiresCredentials: false, builtin: true, note: "Reuses existing LocalMCP bot_create one-time enrollment flow." },
]);

function readJsonOptional(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (err) {
    if (err.code === "ENOENT") return null;
    return null;
  }
}

function atomicWriteJson(file, data) {
  const tmp = `${file}.${Date.now()}-${Math.random().toString(16).slice(2)}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { encoding: "utf8", mode: 0o600, flag: "wx" });
    renameSync(tmp, file);
  } finally {
    try {
      unlinkSync(tmp);
    } catch {}
  }
}

function hashSecret(secret) {
  return createHash("sha256").update(String(secret), "utf8").digest("hex");
}

export function verifyWebhookSignature({ rawBody, secret, headerValue }) {
  const sig = String(headerValue || "").trim();
  if (!secret || !sig) return false;
  const clean = sig.startsWith("sha256=") ? sig.slice(7) : sig;
  const expected = createHmac("sha256", String(secret)).update(rawBody || "", "utf8").digest("hex");
  try {
    const a = Buffer.from(clean, "hex");
    const b = Buffer.from(expected, "hex");
    return a.length === b.length && a.length > 0 && timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

export function parseConnectorEvent(kind, headers = {}, payload = {}) {
  const h = Object.fromEntries(Object.entries(headers || {}).map(([k, v]) => [k.toLowerCase(), String(v || "")]));
  if (kind === "github") {
    const event = h["x-github-event"] || String(payload?.event || "unknown");
    const action = String(payload?.action || "");
    const normalized = event === "pull_request" && action === "review_requested"
      ? "review_requested"
      : event === "pull_request" && action === "closed" && payload?.pull_request?.merged
      ? "pr_merged"
      : event === "issues" && action === "opened"
      ? "issue_opened"
      : event === "check_run" && payload?.check_run?.conclusion === "failure"
      ? "ci_failed"
      : event;
    return { source: "github", event: normalized, summary: `${event}${action ? `.${action}` : ""}` };
  }
  if (kind === "linear") {
    const type = String(payload?.type || "Issue").toLowerCase();
    const action = String(payload?.action || "update").toLowerCase();
    const normalized = type === "issue" && action === "create" ? "issue_created" : action === "assign" ? "assigned" : `${type}_${action}`;
    return { source: "linear", event: normalized, summary: `${type}.${action}` };
  }
  if (kind === "slack" || kind === "discord" || kind === "telegram" || kind === "feishu") {
    return {
      source: kind,
      event: String(payload?.event?.type || payload?.type || "message"),
      summary: String(payload?.text || payload?.event?.text || payload?.message?.text || `${kind} event`).slice(0, 200),
    };
  }
  return { source: "webhook", event: String(payload?.event || "call"), summary: String(payload?.summary || "webhook call").slice(0, 200) };
}

function publicConnectorView(item) {
  const meta = CONNECTOR_CATALOG.find((c) => c.kind === item.kind) || null;
  const hasSecret = Boolean(item.secretHash);
  let status = "disabled";
  if (item.enabled) {
    if (meta?.requiresCredentials && !item.configured) status = "needs_credentials";
    else status = "ready";
  }
  return {
    kind: item.kind,
    label: meta?.label || item.kind,
    category: meta?.category || "chat",
    builtin: Boolean(meta?.builtin),
    enabled: Boolean(item.enabled),
    configured: Boolean(item.configured),
    hasSecret,
    status,
    whoCanAsk: Array.isArray(item.whoCanAsk) ? item.whoCanAsk : ["owner"],
    handle: item.handle || "",
    note: meta?.note || "",
    updatedAt: item.updatedAt || 0,
  };
}

export function createBotConnectorStore({ dataDir, now = () => Date.now() }) {
  function fileFor(botId) {
    const dir = path.join(dataDir, "bots", botId);
    mkdirSync(dir, { recursive: true });
    return path.join(dir, "connectors.json");
  }

  function loadRaw(botId) {
    const raw = readJsonOptional(fileFor(botId));
    const list = Array.isArray(raw?.connectors) ? raw.connectors : [];
    return list;
  }

  function saveRaw(botId, list) {
    atomicWriteJson(fileFor(botId), { version: 1, connectors: list });
  }

  function list(botId) {
    const existing = new Map(loadRaw(botId).map((c) => [c.kind, c]));
    return CONNECTOR_CATALOG.map((meta) => {
      const saved = existing.get(meta.kind);
      if (saved) return publicConnectorView(saved);
      return publicConnectorView({
        kind: meta.kind,
        enabled: meta.kind === "agent_enroll",
        configured: meta.builtin,
        secretHash: "",
        whoCanAsk: ["owner"],
        handle: "",
        updatedAt: 0,
      });
    });
  }

  function upsert(botId, { kind, enabled, whoCanAsk, handle, configured, rotateSecret = false, webhookSecret = "" }) {
    const cleanKind = String(kind || "").trim().toLowerCase();
    if (!CONNECTOR_KINDS.includes(cleanKind)) throw new Error("Unsupported connector kind");
    const items = loadRaw(botId);
    const idx = items.findIndex((c) => c.kind === cleanKind);
    const cur = idx >= 0 ? items[idx] : { kind: cleanKind, enabled: false, configured: false, secretHash: "", whoCanAsk: ["owner"], handle: "" };
    const next = { ...cur };
    if (typeof enabled === "boolean") next.enabled = enabled;
    if (typeof configured === "boolean") next.configured = configured;
    if (typeof handle === "string") next.handle = handle.trim().slice(0, 80);
    if (Array.isArray(whoCanAsk)) {
      next.whoCanAsk = [...new Set(whoCanAsk.map((x) => String(x || "").trim().slice(0, 120)).filter(Boolean))].slice(0, 50);
      if (!next.whoCanAsk.length) next.whoCanAsk = ["owner"];
    }
    let issuedSecret = "";
    if (rotateSecret) {
      issuedSecret = `whsec_${randomBytes(24).toString("base64url")}`;
      next.secretHash = hashSecret(issuedSecret);
      next.configured = true;
    } else if (typeof webhookSecret === "string" && webhookSecret.trim()) {
      next.secretHash = hashSecret(webhookSecret.trim());
      next.configured = true;
    }
    next.updatedAt = now();
    if (idx >= 0) items[idx] = next;
    else items.push(next);
    saveRaw(botId, items);
    return { connector: publicConnectorView(next), ...(issuedSecret ? { secret: issuedSecret } : {}) };
  }

  function verifySecretHash(botId, kind, rawBody, headerValue, secretPlain) {
    const item = loadRaw(botId).find((c) => c.kind === kind);
    if (!item || !item.enabled) return false;
    if (!item.secretHash) return true;
    if (!secretPlain) return false;
    try {
      const a = Buffer.from(hashSecret(secretPlain), "hex");
      const b = Buffer.from(String(item.secretHash), "hex");
      if (a.length !== b.length || a.length === 0 || !timingSafeEqual(a, b)) return false;
    } catch {
      return false;
    }
    return headerValue ? verifyWebhookSignature({ rawBody, secret: secretPlain, headerValue }) : true;
  }

  return { list, upsert, verifySecretHash, catalog: CONNECTOR_CATALOG };
}
