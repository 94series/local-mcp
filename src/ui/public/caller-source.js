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
    body: `<circle cx="8" cy="8" r="7.85" fill="#fff"/><path d="M4.06 4.19Q4.62 3.75 4.94 3.81Q5.25 3.88 5.41 4.12Q5.56 4.38 5.31 6.66Q5.06 8.94 6.16 6.91Q7.25 4.88 7.53 4.62Q7.81 4.38 8.09 4.38Q8.38 4.38 8.59 4.59Q8.81 4.81 8.72 6.94Q8.62 9.06 9.41 7.72Q10.19 6.38 10.56 6.03Q10.94 5.69 11.28 5.75Q11.62 5.81 11.75 6Q11.88 6.19 11.81 8.31Q11.75 10.44 12.53 9.28Q13.31 8.12 13.56 8.09Q13.81 8.06 13.97 8.19Q14.12 8.31 14.16 8.56Q14.19 8.81 14.03 9.19Q13.88 9.56 13 10.72Q12.12 11.88 11.66 12.03Q11.19 12.19 10.81 11.91Q10.44 11.62 10.5 9.84Q10.56 8.06 9.53 9.84Q8.5 11.62 8.25 11.84Q8 12.06 7.72 12.06Q7.44 12.06 7.28 11.91Q7.12 11.75 7.31 9.25Q7.5 6.75 6.28 9.16Q5.06 11.56 4.75 11.81Q4.44 12.06 4.16 12.06Q3.88 12.06 3.72 11.94Q3.56 11.81 3.5 11.31Q3.44 10.81 3.84 8.28Q4.25 5.75 3.41 6.88Q2.56 8 2.28 7.97Q2 7.94 1.88 7.59Q1.75 7.25 2.62 5.94Q3.5 4.62 4.06 4.19Z" fill="#016CEB"/>`,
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
