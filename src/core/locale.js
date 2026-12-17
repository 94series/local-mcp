// Lightweight locale resolution shared by core modules and UI copy without pulling the full 9-language dictionary.

export const SUPPORTED_UI_LOCALES = Object.freeze(["zh", "zh-Hant", "en", "ja", "es", "ko", "fr", "de", "pt"]);

export function normalizeUiLocale(raw = "", fallback = "") {
  const clean = String(raw || "").trim().replace(/_/g, "-").toLowerCase();
  if (!clean || clean === "auto") return fallback;
  if (clean.startsWith("zh-hant") || /^zh-(?:tw|hk|mo)(?:-|$)/.test(clean)) return "zh-Hant";
  if (/^zh(?:-|$)/.test(clean)) return "zh";
  if (/^ja(?:-|$)/.test(clean)) return "ja";
  if (/^es(?:-|$)/.test(clean)) return "es";
  if (/^ko(?:-|$)/.test(clean)) return "ko";
  if (/^fr(?:-|$)/.test(clean)) return "fr";
  if (/^de(?:-|$)/.test(clean)) return "de";
  if (/^pt(?:-|$)/.test(clean)) return "pt";
  if (/^en(?:-|$)/.test(clean)) return "en";
  return fallback;
}

export function resolveUiLocale(pref = "auto", systemLocale = "") {
  const cleanPref = String(pref || "auto").trim();
  const explicit = normalizeUiLocale(cleanPref, "");
  if (explicit) return explicit;

  const rawSys =
    String(systemLocale || "").trim() ||
    (typeof navigator !== "undefined" && navigator.language ? String(navigator.language) : "");
  const cleanSys = rawSys.trim();
  if (!cleanSys) return "zh";
  return normalizeUiLocale(cleanSys, "en");
}

export function detectSystemLocale() {
  try {
    if (typeof process !== "undefined" && process.env) {
      const explicit = String(process.env.LOCAL_MCP_SYSTEM_LOCALE || "").trim();
      if (explicit && !/^(?:c|posix)(?:\.|$)/i.test(explicit)) return explicit;
    }
  } catch {}
  try {
    if (
      typeof window !== "undefined" &&
      typeof document !== "undefined" &&
      typeof navigator !== "undefined" &&
      navigator.language
    ) {
      return String(navigator.language);
    }
  } catch {}
  try {
    if (typeof process !== "undefined" && process.env) {
      const envLang = process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || "";
      if (envLang && !/^(?:c|posix)(?:\.|$)/i.test(envLang)) return String(envLang);
    }
  } catch {}
  try {
    const resolved = Intl.DateTimeFormat().resolvedOptions().locale;
    if (resolved) return String(resolved);
  } catch {}
  return "zh-CN";
}

export function resolveRuntimeLocale(pref = "auto", explicitSystemLocale = "") {
  return resolveUiLocale(pref, explicitSystemLocale || detectSystemLocale());
}
