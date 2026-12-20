import { sanitizeSensitiveText } from "./store.js";

const QUOTA_PATTERN = /\b(?:429|resource_exhausted|rate[_ -]?limit(?:ed|[_ -](?:error|exceeded))?|too many requests|quota[_ -]?(?:exceeded|exhausted)|insufficient[_ -]?quota|usage[_ -]limit[_ -]reached|credit_balance_exhausted|(?:organization|project|api_key)_(?:spend|usage)_limit_exceeded)\b|额度(?:不足|耗尽|已用完)|请求(?:过于频繁|次数过多)/i;

export function detectQuotaSignal(raw, { engine = "", model = "", errorContext = false } = {}) {
  let value = raw;
  if (typeof value === "string") {
    try { value = JSON.parse(value); } catch {}
  }
  if (value && typeof value === "object") {
    if (/^(?:tool|tool_result|tool_call|tool_output)$/i.test(String(value.type || ""))) return null;
    const hasError = value.type === "error" || value.is_error === true || value.error != null ||
      value.status === 429 || value.statusCode === 429 || value.code === 429;
    if (!errorContext && !hasError) return null;
  } else if (!errorContext) {
    return null;
  }
  const rawText = typeof value === "string" ? value : JSON.stringify(value);
  if (!QUOTA_PATTERN.test(rawText || "")) return null;
  const error = value && typeof value === "object" ? (value.error || value) : {};
  const resetAt = String(error?.resetAt || error?.reset_at || error?.resetTime || value?.resetAt || value?.reset_at || "").trim();
  const signalModel = String(error?.model || value?.model || model || "").trim();
  return {
    type: "quota_exhausted",
    engine: String(engine || "unknown"),
    model: signalModel,
    remaining: null,
    resetAt,
    rawExcerpt: sanitizeSensitiveText(rawText).replace(/\s+/g, " ").slice(0, 300),
  };
}

export function formatQuotaSystemMessage(signal) {
  const subject = [signal?.engine || "引擎", signal?.model || "当前模型"].join(" ");
  const reset = signal?.resetAt ? `预计恢复时间：${signal.resetAt}。` : "恢复时间暂未提供。";
  const original = signal?.rawExcerpt ? `原始提示：${signal.rawExcerpt}` : "";
  return `${subject} 额度不足或请求受限。${reset}请更换模型或等待恢复后重试。${original}`;
}

export function formatUnverifiedResultMessage(engine) {
  return `${engine || "引擎"} 未返回可确认的结果，无法确认任务是否完成。请先检查执行记录，再决定是否重试。`;
}

export function isStderrErrorDiagnostic(line) {
  const text = String(line || "").trim();
  if (!text) return false;
  try {
    const obj = JSON.parse(text);
    return Boolean(obj && typeof obj === "object" && !/^(?:tool|tool_result|tool_call|tool_output)$/i.test(String(obj.type || "")) && (obj.type === "error" || obj.is_error === true || obj.error != null || obj.status === 429 || obj.statusCode === 429));
  } catch {}
  return /^(?:\[(?:error|fatal)\]\s*|(?:error|fatal)(?:\s*[:\-]|\s+)|http\s+429\b|429\b|not logged in\b|login_required\b|auth_unavailable\b)/i.test(text);
}

export function exhaustedQuotaForModel(quota, engine, model, now = Date.now()) {
  if (!model || quota?.status !== "ok" || !Array.isArray(quota.tiers)) return null;
  const updatedAt = Date.parse(quota.updatedAt || "");
  if (!Number.isFinite(updatedAt) || now - updatedAt > 60_000 || updatedAt > now + 30_000) return null;
  const needle = String(model).toLowerCase().replace(/[^a-z0-9]+/g, "");
  const matches = quota.tiers.filter((tier) => {
    const ids = Array.isArray(tier.modelIds) ? tier.modelIds : [tier.model || tier.modelId || tier.label || ""];
    return ids.some((id) => String(id).toLowerCase().replace(/[^a-z0-9]+/g, "") === needle);
  });
  const canMatchWindows = engine === "antigravity" && matches.every((tier) => Array.isArray(tier.modelIds) && tier.modelIds.length > 0);
  if (matches.length !== 1 && !canMatchWindows) return null;
  const tier = matches.find((candidate) => {
    if (typeof candidate.remainingPct !== "number" || candidate.remainingPct !== 0) return false;
    const resetMs = Date.parse(candidate.resetAt || "");
    return !Number.isFinite(resetMs) || resetMs > now;
  });
  if (!tier) return null;
  return { type: "quota_exhausted", engine, model, remaining: 0, resetAt: tier.resetAt || "", rawExcerpt: "" };
}
