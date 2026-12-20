export const DEFAULT_ISSUE_BASE_URL = "https://github.com/ssesweb/local-mcp/issues/new";

const PLACEHOLDER_HOST_RE = /(?:^|\.)(?:example\.com|example\.org|example\.net|placeholder\.local|invalid|test)$/i;

export function sanitizeDiagnosticText(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return '';
  if (/timeout|timed out|超时/i.test(text)) return 'timeout';
  if (/unauthorized|authentication|认证失败|未授权/i.test(text)) return 'authentication error';
  if (/permission denied|forbidden|权限不足/i.test(text)) return 'permission error';
  if (/network|connection|连接失败|网络/i.test(text)) return 'connection error';
  return 'error';
}

export function normalizeDiagnosticPlatform(raw) {
  const value = String(raw || "").trim().toLowerCase();
  if (value === "desktop" || value === "electron") return "desktop";
  if (value === "android" || value === "mobile") return "android";
  return "web";
}

export function normalizeDiagnosticChannel(raw, version = "") {
  const value = String(raw || "").trim().toLowerCase();
  if (value === "preview" || value === "beta" || value === "canary" || value === "alpha" || value === "rc") {
    return "preview";
  }
  if (value === "stable") return "stable";
  return /-(?:alpha|beta|rc|preview)\./i.test(String(version || "")) ? "preview" : "stable";
}

export function normalizeDiagnosticTransport(raw) {
  const value = String(raw || "").trim().toLowerCase();
  if (!value) return "unknown";
  if (value.includes("p2p") || value.includes("udp") || value.includes("webrtc") || value.includes("direct")) {
    return "p2p";
  }
  if (value.includes("relay") || value.includes("tunnel") || value.includes("proxy") || value.includes("frp")) {
    return "relay";
  }
  if (value.includes("local")) return "local";
  return "unknown";
}

export function formatDiagnosticLatency(latencyMs) {
  if (typeof latencyMs === "number" && Number.isFinite(latencyMs) && latencyMs >= 0) {
    return `${Math.round(latencyMs)}ms`;
  }
  const text = String(latencyMs ?? "").trim();
  const match = text.match(/(\d+(?:\.\d+)?)\s*ms/i);
  if (match) return `${Math.round(Number(match[1]))}ms`;
  return "--";
}

export function buildSanitizedDiagnostics({
  version = "",
  platform = "web",
  channel = "",
  transport = "",
  latencyMs = null,
  lang = "en",
  errors = [],
} = {}) {
  const versionValue = String(version || '').trim().replace(/^v/i, '');
  const cleanVer = /^\d+\.\d+\.\d+(?:-(?:alpha|beta|rc)\.\d+)?$/.test(versionValue) ? versionValue : '';
  const cleanPlatform = normalizeDiagnosticPlatform(platform);
  const cleanChannel = normalizeDiagnosticChannel(channel, cleanVer);
  const cleanTransport = normalizeDiagnosticTransport(transport);
  const cleanLatency = formatDiagnosticLatency(latencyMs);
  const langValue = String(lang || '').trim();
  const cleanLang = ['zh', 'zh-Hant', 'en', 'ja', 'es', 'ko', 'fr', 'de', 'pt'].includes(langValue) ? langValue : 'en';

  const errorItems = Array.isArray(errors) ? errors : errors ? [errors] : [];
  const cleanErrors = errorItems
    .map((item) => sanitizeDiagnosticText(item, { maxLength: 140 }))
    .filter(Boolean)
    .slice(0, 2);

  const lines = [
    "LocalMCP Diagnostics",
    `- Version: ${cleanVer ? `v${cleanVer}` : "unknown"}`,
    `- Platform: ${cleanPlatform}`,
    `- Channel: ${cleanChannel}`,
    `- Transport: ${cleanTransport}`,
    `- Latency: ${cleanLatency}`,
    `- Lang: ${cleanLang}`,
    cleanErrors.length > 0 ? `- Errors: ${cleanErrors.join(" | ")}` : "- Errors: none",
  ];
  return lines.join("\n");
}

export function buildReportIssueUrl(diagnosticsText, baseUrl = DEFAULT_ISSUE_BASE_URL) {
  const safeBase =
    typeof baseUrl === "string" && /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/issues\/new\/?$/i.test(baseUrl.trim())
      ? baseUrl.trim()
      : DEFAULT_ISSUE_BASE_URL;
  const body = String(diagnosticsText || "").trim();
  const params = new URLSearchParams();
  if (body) params.set("body", body);
  const qs = params.toString();
  return qs ? `${safeBase}?${qs}` : safeBase;
}

export function resolveCommunityLink(rawUrl) {
  const candidate = String(rawUrl ?? "").trim();
  if (!candidate || candidate === "#") return "";
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "https:") return "";
    if (!parsed.hostname || PLACEHOLDER_HOST_RE.test(parsed.hostname)) return "";
    return parsed.toString();
  } catch {
    return "";
  }
}
