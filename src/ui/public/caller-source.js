import {
  ensureEngineIconSprite,
  getEngineIconSpec,
  renderEngineIconMarkup,
  resolveEngineIconId,
} from "./engine-icons.js";

const CUSTOM_CALLER_ICONS = Object.freeze({
  muse: {
    id: "muse",
    viewBox: "0 0 16 16",
    body: `<path d="M8 1.75c.4 2.75 1.8 4.65 4.25 5.45a.2.2 0 0 1 0 .38c-2.45.8-3.85 2.7-4.25 5.45a.2.2 0 0 1-.4 0c-.4-2.75-1.8-4.65-4.25-5.45a.2.2 0 0 1 0-.38c2.45-.8 3.85-2.7 4.25-5.45a.2.2 0 0 1 .4 0Z" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round"/><circle cx="12.6" cy="3.1" r="1" fill="currentColor"/>`,
  },
  mesh: {
    id: "mesh",
    viewBox: "0 0 16 16",
    body: `<path d="M4.2 11.2 8 3.6l3.8 7.6M4.7 11.6h6.6" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/><circle cx="8" cy="3.2" r="1.5" fill="currentColor"/><circle cx="3.6" cy="11.8" r="1.5" fill="currentColor"/><circle cx="12.4" cy="11.8" r="1.5" fill="currentColor"/>`,
  },
  bot: {
    id: "bot",
    viewBox: "0 0 16 16",
    body: `<path d="M8 2.2v2" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round"/><circle cx="8" cy="1.8" r="0.9" fill="currentColor"/><rect x="2.6" y="4.5" width="10.8" height="8.2" rx="2" fill="none" stroke="currentColor" stroke-width="1.35"/><circle cx="6.1" cy="8.6" r="1" fill="currentColor"/><circle cx="9.9" cy="8.6" r="1" fill="currentColor"/>`,
  },
  local: {
    id: "local",
    viewBox: "0 0 16 16",
    body: `<rect x="2" y="2.8" width="12" height="10.4" rx="1.8" fill="none" stroke="currentColor" stroke-width="1.35"/><path d="M4.8 6.4 7 8.1l-2.2 1.7M8.2 9.8h2.8" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/>`,
  },
  client: {
    id: "client",
    viewBox: "0 0 16 16",
    body: `<circle cx="4.2" cy="8" r="2.1" fill="none" stroke="currentColor" stroke-width="1.35"/><circle cx="11.8" cy="8" r="2.1" fill="none" stroke="currentColor" stroke-width="1.35"/><path d="M6.4 8h3.2" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round"/>`,
  },
  unknown: {
    id: "unknown",
    viewBox: "0 0 16 16",
    body: `<circle cx="8" cy="8" r="5.6" fill="none" stroke="currentColor" stroke-width="1.25" stroke-dasharray="2.2 2"/><circle cx="8" cy="8" r="1.2" fill="currentColor"/>`,
  },
});

const CANONICAL_LABELS = Object.freeze({
  gemini: "Gemini",
  codex: "Codex",
  cursor: "Cursor",
  antigravity: "Antigravity",
  claude: "Claude",
  opencode: "OpenCode",
  mimo: "MiMo",
  openclaw: "OpenClaw",
  hermes: "Hermes",
  workbuddy: "WorkBuddy",
  zcode: "ZCode",
  codebuddy: "CodeBuddy",
  windsurf: "Windsurf",
  copilot: "Copilot",
  kiro: "Kiro",
  trae: "Trae",
  kimi: "Kimi",
  qwen: "Qwen",
  qoder: "Qoder",
  factory: "Factory",
  grok: "Grok",
  dsh: "DSH",
  doubao: "Doubao",
  pi: "Pi",
  amp: "Amp",
  devin: "Devin",
  roocode: "Roo",
  kilocode: "Kilo",
  openhands: "OpenHands",
  mistral: "Mistral",
  muse: "Muse",
  mesh: "Mesh",
  bot: "Bot",
});

const LOOPBACK_RE = /^(?:loopback|localhost|127\.0\.0\.1|\[?::1\]?|local(?:[-_:]|$)|curl|node|python3?|pwsh|powershell|script|bash|sh|cli(?:-script)?)(?:[\s/:_-]|$)/i;

const KNOWN_PREFIX_RULES = Object.freeze([
  { re: /^(?:google[-_\s]?)?gemini(?:[\s/:_-]|$)/i, engineId: "gemini" },
  { re: /^(?:openai[-_\s]?)?codex(?:[\s/:_-]|$)/i, engineId: "codex" },
  { re: /^(?:cursor|grok[-_\s]?build)(?:[\s/:_-]|$)/i, engineId: "cursor" },
  { re: /^(?:antigravity|agy|ag)(?:[\s/:_-]|$)/i, engineId: "antigravity" },
  { re: /^(?:anthropic[-_\s]?)?claude(?:[\s/:_-]|$)/i, engineId: "claude" },
  { re: /^(?:xiaomi[-_\s]?)?mimo(?:[-_\s]?code)?(?:[\s/:_-]|$)/i, engineId: "mimo" },
  { re: /^(?:muse[-_\s]?custom[-_\s]?connector|muse)(?:[\s/:_-]|$)/i, customId: "muse" },
  { re: /^(?:localmcp[-_\s]?mesh|mesh)(?:[\s/:_-]|$)/i, customId: "mesh" },
  { re: /^(?:localmcp[-_\s]?bot|bot)(?:[\s/:_-]|$)/i, customId: "bot" },
]);

function escAttr(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function titleCaseToken(token) {
  const clean = String(token || "").trim();
  if (!clean) return "";
  if (clean.length <= 3) return clean.toUpperCase();
  return clean.charAt(0).toUpperCase() + clean.slice(1);
}

export function getCustomCallerIconSpec(customId) {
  return CUSTOM_CALLER_ICONS[customId] || CUSTOM_CALLER_ICONS.unknown;
}

export function parseCallerSource(rawCaller, logsCopy) {
  const raw = rawCaller == null ? "" : String(rawCaller).trim();
  const unknownLabel = logsCopy?.callerUnknown || "未知";
  const localLabel = logsCopy?.callerLocal || "本地";

  if (!raw) {
    return {
      key: "unknown",
      label: unknownLabel,
      raw: "",
      iconKind: "custom",
      engineId: "",
      customId: "unknown",
      isUnknown: true,
      isMuted: true,
      title: unknownLabel,
    };
  }

  for (const rule of KNOWN_PREFIX_RULES) {
    if (rule.re.test(raw)) {
      if (rule.engineId) {
        const label = CANONICAL_LABELS[rule.engineId] || titleCaseToken(rule.engineId);
        return {
          key: rule.engineId,
          label,
          raw,
          iconKind: "engine",
          engineId: rule.engineId,
          customId: "",
          isUnknown: false,
          isMuted: false,
          title: raw,
        };
      }
      const label = CANONICAL_LABELS[rule.customId] || titleCaseToken(rule.customId);
      return {
        key: rule.customId,
        label,
        raw,
        iconKind: "custom",
        engineId: "",
        customId: rule.customId,
        isUnknown: false,
        isMuted: false,
        title: raw,
      };
    }
  }

  if (LOOPBACK_RE.test(raw)) {
    return {
      key: "local",
      label: localLabel,
      raw,
      iconKind: "custom",
      engineId: "",
      customId: "local",
      isUnknown: false,
      isMuted: false,
      title: raw,
    };
  }

  const headToken = raw.split(/[\s/:@|()]+/)[0] || raw;
  const resolved = resolveEngineIconId(headToken);
  if (resolved !== "fallback") {
    return {
      key: resolved,
      label: CANONICAL_LABELS[resolved] || titleCaseToken(resolved),
      raw,
      iconKind: "engine",
      engineId: resolved,
      customId: "",
      isUnknown: false,
      isMuted: false,
      title: raw,
    };
  }

  const shortHead = headToken.length > 12 ? `${headToken.slice(0, 11)}…` : headToken;
  return {
    key: "client",
    label: shortHead || unknownLabel,
    raw,
    iconKind: "custom",
    engineId: "",
    customId: "client",
    isUnknown: false,
    isMuted: false,
    title: raw,
  };
}

export function renderCallerIconMarkup(source, { size = 13, className = "" } = {}) {
  const info =
    source && typeof source === "object" && "iconKind" in source
      ? source
      : parseCallerSource(source);
  if (info.iconKind === "engine" && info.engineId) {
    return renderEngineIconMarkup(info.engineId, { size, className });
  }
  const spec = getCustomCallerIconSpec(info.customId);
  const numSize = Number(size) || 13;
  const extraClass = className ? ` ${escAttr(className)}` : "";
  return `<span class="caller-source-icon${info.isMuted ? " is-muted" : ""}${extraClass}" data-caller-icon="${escAttr(spec.id)}" aria-hidden="true"><svg viewBox="${escAttr(spec.viewBox)}" width="${numSize}" height="${numSize}" focusable="false" aria-hidden="true">${spec.body}</svg></span>`;
}

export function getCallerIconRenderSpec(source) {
  const info =
    source && typeof source === "object" && "iconKind" in source
      ? source
      : parseCallerSource(source);
  if (info.iconKind === "engine" && info.engineId) {
    if (typeof document !== "undefined" && document.body) {
      ensureEngineIconSprite(document);
    }
    const spec = getEngineIconSpec(info.engineId);
    return {
      kind: "sprite",
      id: spec.id,
      viewBox: spec.viewBox,
      href: `#lmcp-eng-${spec.id}`,
      body: spec.body,
      isMuted: false,
    };
  }
  const spec = getCustomCallerIconSpec(info.customId);
  return {
    kind: "inline",
    id: spec.id,
    viewBox: spec.viewBox,
    href: "",
    body: spec.body,
    isMuted: Boolean(info.isMuted),
  };
}

export const RECOMMENDED_ACCESS_CLIENTS = Object.freeze([
  { id: "gemini", label: "Gemini" },
  { id: "cursor", label: "Cursor" },
  { id: "claude", label: "Claude" },
  { id: "codex", label: "Codex" },
  { id: "muse", label: "Muse" },
]);
