export const SCHEME_STORAGE_KEY = "localmcp.colorSchemes.v2";
export const ACTIVE_SCHEME_KEY = "localmcp.activeColorScheme.v2";

function clamp(v, min, max) {
  const n = Number(v);
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, n));
}

export function hexToRgb255(hex) {
  const s = String(hex || "").trim().replace(/^#/, "");
  if (s.length === 3) {
    return [
      parseInt(s[0] + s[0], 16) || 0,
      parseInt(s[1] + s[1], 16) || 0,
      parseInt(s[2] + s[2], 16) || 0,
    ];
  }
  if (s.length === 6) {
    return [
      parseInt(s.slice(0, 2), 16) || 0,
      parseInt(s.slice(2, 4), 16) || 0,
      parseInt(s.slice(4, 6), 16) || 0,
    ];
  }
  return [224, 172, 66];
}

export function hexToVec3(hex) {
  const [r, g, b] = hexToRgb255(hex);
  return [
    Number((r / 255).toFixed(4)),
    Number((g / 255).toFixed(4)),
    Number((b / 255).toFixed(4)),
  ];
}

export function rgb255ToHex(r, g, b) {
  const to2 = (n) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, "0");
  return `#${to2(r)}${to2(g)}${to2(b)}`;
}

export function mixHex(hexA, hexB, t) {
  const [r1, g1, b1] = hexToRgb255(hexA);
  const [r2, g2, b2] = hexToRgb255(hexB);
  const k = clamp(t, 0, 1);
  return rgb255ToHex(r1 + (r2 - r1) * k, g1 + (g2 - g1) * k, b1 + (b2 - b1) * k);
}

export function rgbaStr(hex, alpha) {
  const [r, g, b] = hexToRgb255(hex);
  return `rgba(${r}, ${g}, ${b}, ${clamp(alpha, 0, 1).toFixed(2)})`;
}

export function deriveDarkerAccent(hex, factor = 0.74) {
  const [r, g, b] = hexToRgb255(hex);
  return rgb255ToHex(r * factor, g * factor, b * factor);
}

export function hexLuminance(hex) {
  const [r, g, b] = hexToRgb255(hex).map((v) => v / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

// Calibrated optical ring profiles: crisp sapphire refraction without creamy vortex distortion
export const RING_STYLE_PATCHES = {
  liquid: {
    bezelIor: 1.56,
    bezelFluteWarp: 0.92,
    bezelCurve: 0.82,
    bezelDispersion: 1.32,
    bezelSpecular: 1.26,
    bezelEdgeShade: 0.30,
    bezelOuterR: 0.952,
    bezelCaustic: 1.28,
    bezelBlur: 0.6,
    bezelSat: 1.26,
    bezelRimAlpha: 0.50,
    bezelGloss: 0.34,
    discBorderW: 2.0,
    cometStyle: "gradient",
    cometOpacity: 0.94,
    outerRingOpacity: 0.28,
    crosshairOpacity: 0.0,
    vernierOpacity: 0.16,
    caliperOpacity: 0.0,
    gimbalStyle: "dot",
    gimbalOpacity: 0.88,
  },
  precision: {
    bezelIor: 1.52,
    bezelFluteWarp: 0.88,
    bezelCurve: 0.84,
    bezelDispersion: 1.12,
    bezelSpecular: 1.16,
    bezelEdgeShade: 0.42,
    bezelOuterR: 0.948,
    bezelCaustic: 1.10,
    bezelBlur: 1.0,
    bezelSat: 1.20,
    bezelRimAlpha: 0.66,
    bezelGloss: 0.42,
    discBorderW: 2.2,
    cometStyle: "gradient",
    cometOpacity: 0.92,
    outerRingOpacity: 0.52,
    crosshairOpacity: 0.0,
    vernierOpacity: 0.40,
    caliperOpacity: 0.24,
    gimbalStyle: "dot",
    gimbalOpacity: 0.92,
  },
  classic: {
    bezelIor: 1.45,
    bezelFluteWarp: 1.0,
    bezelCurve: 0.86,
    bezelDispersion: 1.0,
    bezelSpecular: 1.0,
    bezelEdgeShade: 1.0,
    bezelOuterR: 0.945,
    bezelCaustic: 1.0,
    bezelBlur: 1.5,
    bezelSat: 1.16,
    bezelRimAlpha: 1.0,
    bezelGloss: 0.52,
    discBorderW: 2.5,
    cometStyle: "solid",
    cometOpacity: 0.92,
    outerRingOpacity: 1.0,
    crosshairOpacity: 1.0,
    vernierOpacity: 1.0,
    caliperOpacity: 1.0,
    gimbalStyle: "arrow",
    gimbalOpacity: 1.0,
  },
};

export const DEFAULT_LIGHT_TOKENS = {
  accent: "#e0ac42",
  accentText: "#b8821e",
  accentTextAuto: true,
  accentInk: "#16130d",
  primary: "#11151c",
  primaryFg: "#f8fafc",
  coreActiveBg: "#111419",
  coreActiveFg: "#f8fafc",
  coreBg: "#ffffff",
  foreground: "#11151c",
  mutedForeground: "#525c6a",
  panelTint: "#f4f9ff",
  panelAlpha: 0.45,
  panelBlur: 10,
  panelSat: 1.55,
  chromeTint: "#fcfdff",
  chromeAlpha: 0.62,
  railAlpha: 0.56,
  wbBg: "#f5f4f1",
  wbRail: "#ffffff",
  wbCard: "#ffffff",
  wbElevated: "#eeece6",
  wbCodeBg: "#f0eee8",
  lightBaseA: "#cdd3db",
  lightBaseB: "#8e98a7",
  lightShadow: "#778596",
  lightSky: "#afcef1",
  lightPeak: "#f6fafe",
  lightWarm: "#e9b64c",
  gradeHue: 0,
  gradeTemp: 0,
  gradeTint: 0,
  gradeSat: 1,
  gradeBright: 1,
  gradeContrast: 1,
  fluteScale: 1,
  fluteDepthScale: 1,
  angleDeg: 26,
  ...RING_STYLE_PATCHES.classic,
};

export const DEFAULT_DARK_TOKENS = {
  accent: "#dfb053",
  accentText: "#dfb053",
  accentTextAuto: true,
  accentInk: "#16130d",
  primary: "#dfb053",
  primaryFg: "#16130d",
  coreActiveBg: "#0e0d0b",
  coreActiveFg: "#f5f3ee",
  coreBg: "#13120f",
  foreground: "#f5f3ee",
  mutedForeground: "#a8a296",
  panelTint: "#181510",
  panelAlpha: 0.48,
  panelBlur: 11,
  panelSat: 1.55,
  chromeTint: "#0d0c0a",
  chromeAlpha: 0.54,
  railAlpha: 0.48,
  wbBg: "#111110",
  wbRail: "#151412",
  wbCard: "#191815",
  wbElevated: "#22201c",
  wbCodeBg: "#141311",
  darkBaseA: "#070606",
  darkBaseB: "#1b130a",
  darkGold: "#e8a73e",
  darkChampagne: "#fbdf9e",
  gradeHue: 0,
  gradeTemp: 0,
  gradeTint: 0,
  gradeSat: 1,
  gradeBright: 1,
  gradeContrast: 1,
  fluteScale: 1,
  fluteDepthScale: 1,
  angleDeg: 26,
  ...RING_STYLE_PATCHES.classic,
  bezelSat: 1.24,
  discBorderW: 2.0,
};

export const BUILTIN_COLOR_SCHEMES = [
  {
    id: "default",
    name: "极昼",
    darkName: "曜黑",
    builtin: true,
    // Preview colors: [bgStart, bgEnd, accent, coreDisc]
    previewLight: ["#d4dbe5", "#99a5b6", "#e0ac42", "#111419"],
    previewDark: ["#0a0908", "#231a0d", "#dfb053", "#0e0d0b"],
    light: { ...DEFAULT_LIGHT_TOKENS },
    dark: { ...DEFAULT_DARK_TOKENS },
  },
  {
    id: "corona",
    name: "日冕",
    darkName: "日冕",
    builtin: true,
    previewLight: ["#ecece8", "#b9b9b2", "#eab308", "#0c0c0d"],
    previewDark: ["#070707", "#1e1b11", "#f0be2e", "#0a0a0a"],
    light: {
      ...DEFAULT_LIGHT_TOKENS,
      // Strict White / Daylight Yellow / Ink Black triad with rich non-clipped sculptural depth
      accent: "#eab308",
      accentText: "#9a6b00",
      accentTextAuto: false,
      accentInk: "#111111",
      primary: "#111111",
      primaryFg: "#ffffff",
      coreActiveBg: "#0b0b0c",
      coreActiveFg: "#ffffff",
      coreBg: "#ffffff",
      foreground: "#111111",
      mutedForeground: "#595955",
      // Frosted white glass floats sharply over sculptural silver-white fluted backdrop
      panelTint: "#ffffff",
      panelAlpha: 0.56,
      panelBlur: 12,
      panelSat: 1.28,
      chromeTint: "#ffffff",
      chromeAlpha: 0.78,
      railAlpha: 0.80,
      wbBg: "#f4f4f1",
      wbRail: "#ffffff",
      wbCard: "#ffffff",
      wbElevated: "#ecece8",
      wbCodeBg: "#f0f0ec",
      // Sculpted mica white + pure neutral slate relief + warm sunlight sheen (zero blue cast, zero whiteout)
      lightBaseA: "#e6e6e2",
      lightBaseB: "#b3b3ad",
      lightShadow: "#91918a",
      lightSky: "#fff3cf",
      lightPeak: "#ffffff",
      lightWarm: "#f2b91e",
      gradeTemp: 0.0,
      gradeTint: 0.0,
      gradeSat: 1.0,
      gradeBright: 1.0,
      gradeContrast: 1.06,
      fluteDepthScale: 1.12,
      ...RING_STYLE_PATCHES.liquid,
    },
    dark: {
      ...DEFAULT_DARK_TOKENS,
      accent: "#f0be2e",
      accentText: "#f0be2e",
      accentTextAuto: true,
      accentInk: "#111111",
      primary: "#f0be2e",
      primaryFg: "#111111",
      coreActiveBg: "#090909",
      coreActiveFg: "#ffffff",
      coreBg: "#121212",
      foreground: "#f7f7f5",
      mutedForeground: "#a3a39e",
      panelTint: "#141414",
      panelAlpha: 0.54,
      chromeTint: "#0c0c0c",
      chromeAlpha: 0.66,
      railAlpha: 0.70,
      wbBg: "#0e0e0e",
      wbRail: "#131313",
      wbCard: "#181818",
      wbElevated: "#212121",
      wbCodeBg: "#121212",
      darkBaseA: "#050505",
      darkBaseB: "#191812",
      darkGold: "#eab308",
      darkChampagne: "#fff1c2",
      ...RING_STYLE_PATCHES.liquid,
      bezelSat: 1.24,
    },
  },
  {
    id: "champagne",
    name: "暖霜",
    darkName: "古铜",
    builtin: true,
    previewLight: ["#e2dcd1", "#a9a194", "#d4a046", "#14120f"],
    previewDark: ["#0a0807", "#241a10", "#c9954c", "#0e0c0a"],
    light: {
      ...DEFAULT_LIGHT_TOKENS,
      accent: "#d4a046",
      accentText: "#9c6f20",
      accentTextAuto: false,
      accentInk: "#16130d",
      primary: "#191612",
      primaryFg: "#faf8f4",
      coreActiveBg: "#14120f",
      coreActiveFg: "#faf8f4",
      foreground: "#191612",
      mutedForeground: "#665f55",
      panelTint: "#fbf8f2",
      panelAlpha: 0.58,
      panelBlur: 11,
      panelSat: 1.38,
      chromeTint: "#faf7f2",
      chromeAlpha: 0.76,
      railAlpha: 0.78,
      wbBg: "#efe9dd",
      wbRail: "#f8f4eb",
      wbCard: "#fdfaf3",
      wbElevated: "#e6dfd2",
      wbCodeBg: "#ece5d8",
      lightBaseA: "#ded9d0",
      lightBaseB: "#a59f93",
      lightShadow: "#878176",
      lightSky: "#ede2ce",
      lightPeak: "#fdfbf6",
      lightWarm: "#e5b254",
      gradeTemp: 0.04,
      gradeBright: 1.02,
      ...RING_STYLE_PATCHES.liquid,
    },
    dark: {
      ...DEFAULT_DARK_TOKENS,
      accent: "#c9954c",
      accentText: "#c9954c",
      primary: "#c9954c",
      primaryFg: "#16130d",
      wbBg: "#12100d",
      wbRail: "#171410",
      wbCard: "#1d1914",
      wbElevated: "#26211b",
      wbCodeBg: "#15120e",
      darkBaseA: "#090807",
      darkBaseB: "#1c150f",
      darkGold: "#c98b3e",
      darkChampagne: "#ebd2a8",
      gradeSat: 0.88,
      ...RING_STYLE_PATCHES.liquid,
      bezelSat: 1.24,
    },
  },
  {
    id: "glacier",
    name: "冰钛",
    darkName: "深海",
    builtin: true,
    previewLight: ["#d2dce8", "#8da0b8", "#2f6feb", "#0f1724"],
    previewDark: ["#060a12", "#122139", "#5ea3ff", "#0a101b"],
    light: {
      ...DEFAULT_LIGHT_TOKENS,
      accent: "#2f6feb",
      accentText: "#1f56c6",
      accentTextAuto: false,
      accentInk: "#ffffff",
      primary: "#101826",
      primaryFg: "#f8fbff",
      coreActiveBg: "#0f1724",
      coreActiveFg: "#f5f9ff",
      foreground: "#101826",
      mutedForeground: "#526074",
      panelTint: "#f4f8ff",
      panelAlpha: 0.56,
      panelBlur: 11,
      panelSat: 1.42,
      chromeTint: "#f7faff",
      chromeAlpha: 0.74,
      railAlpha: 0.78,
      wbBg: "#eaf0f8",
      wbRail: "#f3f7fc",
      wbCard: "#fbfdff",
      wbElevated: "#e0e8f4",
      wbCodeBg: "#e6edf7",
      lightBaseA: "#d2dce8",
      lightBaseB: "#8c9fb8",
      lightShadow: "#6f85a1",
      lightSky: "#a6d0fa",
      lightPeak: "#f5faff",
      lightWarm: "#5ca0f2",
      gradeTemp: -0.03,
      ...RING_STYLE_PATCHES.liquid,
    },
    dark: {
      ...DEFAULT_DARK_TOKENS,
      accent: "#5ea3ff",
      accentText: "#5ea3ff",
      accentInk: "#091321",
      primary: "#5ea3ff",
      primaryFg: "#091321",
      coreActiveBg: "#0a101b",
      coreActiveFg: "#f2f7ff",
      wbBg: "#0c1018",
      wbRail: "#101622",
      wbCard: "#151d2c",
      wbElevated: "#1d273a",
      wbCodeBg: "#0e131e",
      darkBaseA: "#05080f",
      darkBaseB: "#0f1c30",
      darkGold: "#3f84eb",
      darkChampagne: "#b4d6ff",
      ...RING_STYLE_PATCHES.liquid,
      bezelSat: 1.24,
    },
  },
];

export function loadCustomSchemes() {
  try {
    const raw = window.localStorage.getItem(SCHEME_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((s) => s && typeof s.id === "string" && typeof s.name === "string")
      .map((s) => ({
        ...s,
        builtin: false,
        light: { ...DEFAULT_LIGHT_TOKENS, ...(s.light || {}) },
        dark: { ...DEFAULT_DARK_TOKENS, ...(s.dark || {}) },
      }));
  } catch {
    return [];
  }
}

export function saveCustomSchemes(list) {
  try {
    window.localStorage.setItem(SCHEME_STORAGE_KEY, JSON.stringify(list));
  } catch {}
}

export function resolveSchemeLocale(langPref) {
  const raw = String(langPref || "auto").trim().toLowerCase().replace(/_/g, "-");
  const check =
    raw === "auto"
      ? String((typeof navigator !== "undefined" && navigator.language) || "zh").trim().toLowerCase().replace(/_/g, "-")
      : raw;
  if (check.startsWith("zh-hant") || /^zh-(?:tw|hk|mo)(?:-|$)/.test(check)) return "zh-Hant";
  if (check.startsWith("zh")) return "zh";
  if (check.startsWith("ja")) return "ja";
  if (check.startsWith("es")) return "es";
  if (check.startsWith("ko")) return "ko";
  if (check.startsWith("fr")) return "fr";
  if (check.startsWith("de")) return "de";
  if (check.startsWith("pt")) return "pt";
  return "en";
}

const BUILTIN_I18N_NAMES = {
  default: {
    zh: ["极昼", "曜黑"],
    "zh-Hant": ["極晝", "曜黑"],
    en: ["Zenith", "Eclipse"],
    ja: ["白昼", "蝕黒"],
    es: ["Zenith", "Eclipse"],
    ko: ["제니스", "이클립스"],
    fr: ["Zénith", "Éclipse"],
    de: ["Zenith", "Eclipse"],
    pt: ["Zênite", "Eclipse"],
  },
  corona: {
    zh: ["日冕", "日冕"],
    "zh-Hant": ["日冕", "日冕"],
    en: ["Corona", "Corona"],
    ja: ["コロナ", "コロナ"],
    es: ["Corona", "Corona"],
    ko: ["코로나", "코로나"],
    fr: ["Corona", "Corona"],
    de: ["Korona", "Korona"],
    pt: ["Coroa", "Coroa"],
  },
  champagne: {
    zh: ["暖霜", "古铜"],
    "zh-Hant": ["暖霜", "古銅"],
    en: ["Ivory", "Bronze"],
    ja: ["暖霜", "ブロンズ"],
    es: ["Marfil", "Bronce"],
    ko: ["아이보리", "브론즈"],
    fr: ["Ivoire", "Bronze"],
    de: ["Elfenbein", "Bronze"],
    pt: ["Marfim", "Bronze"],
  },
  glacier: {
    zh: ["冰钛", "深海"],
    "zh-Hant": ["冰鈦", "深海"],
    en: ["Glacier", "Abyss"],
    ja: ["氷チタン", "深海"],
    es: ["Glaciar", "Abismo"],
    ko: ["글레이셔", "딥블루"],
    fr: ["Glacier", "Abysse"],
    de: ["Gletscher", "Tiefsee"],
    pt: ["Glacial", "Abismo"],
  },
};

export function getLocalizedSchemeName(scheme, isDark, locale = "zh") {
  if (!scheme) return "";
  if (scheme.builtin && BUILTIN_I18N_NAMES[scheme.id]) {
    const pair = BUILTIN_I18N_NAMES[scheme.id][locale] || BUILTIN_I18N_NAMES[scheme.id].en;
    return isDark ? pair[1] : pair[0];
  }
  return isDark && scheme.darkName ? scheme.darkName : scheme.name || "";
}

export function loadActiveSchemeId() {
  try {
    return window.localStorage.getItem(ACTIVE_SCHEME_KEY) || "default";
  } catch {
    return "default";
  }
}

export function saveActiveSchemeId(id) {
  try {
    window.localStorage.setItem(ACTIVE_SCHEME_KEY, String(id || "default"));
  } catch {}
}

export function getAllSchemes(customSchemes = loadCustomSchemes()) {
  return [...BUILTIN_COLOR_SCHEMES, ...customSchemes];
}

export function buildShaderPayloadFromConfig(config) {
  const L = { ...DEFAULT_LIGHT_TOKENS, ...(config?.light || {}) };
  const D = { ...DEFAULT_DARK_TOKENS, ...(config?.dark || {}) };
  return {
    lightBaseA: hexToVec3(L.lightBaseA),
    lightBaseB: hexToVec3(L.lightBaseB),
    lightShadow: hexToVec3(L.lightShadow),
    lightSky: hexToVec3(L.lightSky),
    lightPeak: hexToVec3(L.lightPeak),
    lightWarm: hexToVec3(L.lightWarm),
    darkBaseA: hexToVec3(D.darkBaseA),
    darkBaseB: hexToVec3(D.darkBaseB),
    darkGold: hexToVec3(D.darkGold),
    darkChampagne: hexToVec3(D.darkChampagne),
    lightGrade: {
      hue: (Number(L.gradeHue) * Math.PI) / 180,
      sat: Number(L.gradeSat),
      bright: Number(L.gradeBright),
      contrast: Number(L.gradeContrast),
      temp: Number(L.gradeTemp),
      tint: Number(L.gradeTint),
      fluteScale: Number(L.fluteScale),
      fluteDepthScale: Number(L.fluteDepthScale),
      angleRad: (Number(L.angleDeg) * Math.PI) / 180,
      bezelIor: Number(L.bezelIor),
      bezelFluteWarp: Number(L.bezelFluteWarp),
      bezelCurve: Number(L.bezelCurve),
      bezelDispersion: Number(L.bezelDispersion),
      bezelSpecular: Number(L.bezelSpecular),
      bezelEdgeShade: Number(L.bezelEdgeShade),
      bezelOuterR: Number(L.bezelOuterR),
      bezelCaustic: Number(L.bezelCaustic),
    },
    darkGrade: {
      hue: (Number(D.gradeHue) * Math.PI) / 180,
      sat: Number(D.gradeSat),
      bright: Number(D.gradeBright),
      contrast: Number(D.gradeContrast),
      temp: Number(D.gradeTemp),
      tint: Number(D.gradeTint),
      fluteScale: Number(D.fluteScale),
      fluteDepthScale: Number(D.fluteDepthScale),
      angleRad: (Number(D.angleDeg) * Math.PI) / 180,
      bezelIor: Number(D.bezelIor),
      bezelFluteWarp: Number(D.bezelFluteWarp),
      bezelCurve: Number(D.bezelCurve),
      bezelDispersion: Number(D.bezelDispersion),
      bezelSpecular: Number(D.bezelSpecular),
      bezelEdgeShade: Number(D.bezelEdgeShade),
      bezelOuterR: Number(D.bezelOuterR),
      bezelCaustic: Number(D.bezelCaustic),
    },
  };
}

export function buildWorkbenchVars(modeConfig, isDark) {
  const c = { ...(isDark ? DEFAULT_DARK_TOKENS : DEFAULT_LIGHT_TOKENS), ...(modeConfig || {}) };
  const goldHover = isDark ? mixHex(c.accent, "#ffffff", 0.12) : deriveDarkerAccent(c.accent, 0.9);
  const borderBase = c.foreground;
  return {
    "--bg": c.wbBg || (isDark ? "#111110" : "#f5f4f1"),
    "--rail": c.wbRail || (isDark ? "#151412" : "#ffffff"),
    "--card": c.wbCard || (isDark ? "#191815" : "#ffffff"),
    "--elevated": c.wbElevated || (isDark ? "#22201c" : "#eeece6"),
    "--code-bg": c.wbCodeBg || (isDark ? "#141311" : "#f0eee8"),
    "--fg": c.foreground,
    "--muted": c.mutedForeground,
    "--border": rgbaStr(borderBase, isDark ? 0.1 : 0.12),
    "--border-strong": rgbaStr(borderBase, isDark ? 0.22 : 0.26),
    "--gold": c.accent,
    "--gold-hover": goldHover,
    "--gold-ink": c.accentInk,
    "--gold-soft": rgbaStr(c.accent, isDark ? 0.15 : 0.14),
    "--gold-subtle": rgbaStr(c.accent, isDark ? 0.1 : 0.08),
    "--gold-border": rgbaStr(c.accent, isDark ? 0.45 : 0.45),
    "--accent": c.accent,
    "--grid-line": rgbaStr(borderBase, isDark ? 0.022 : 0.028),
    "--hatch-line": rgbaStr(borderBase, isDark ? 0.04 : 0.04),
  };
}

export function applyFullColorConfig(config, isDark) {
  const modeKey = isDark ? "dark" : "light";
  const defaults = isDark ? DEFAULT_DARK_TOKENS : DEFAULT_LIGHT_TOKENS;
  const c = { ...defaults, ...(config?.[modeKey] || {}) };
  const root = document.documentElement;
  const accentText = c.accentTextAuto
    ? isDark
      ? c.accent
      : deriveDarkerAccent(c.accent, 0.74)
    : c.accentText;

  const [pr, pg, pb] = hexToRgb255(c.panelTint);
  const topA = clamp(c.panelAlpha + 0.12, 0.08, 0.98).toFixed(2);
  const midA = clamp(c.panelAlpha - 0.12, 0.05, 0.95).toFixed(2);
  const botA = clamp(c.panelAlpha + 0.01, 0.06, 0.97).toFixed(2);
  const panelBg = `linear-gradient(152deg, rgba(${pr}, ${pg}, ${pb}, ${topA}) 0%, rgba(${pr}, ${pg}, ${pb}, ${midA}) 46%, rgba(${pr}, ${pg}, ${pb}, ${botA}) 100%)`;

  const wbVars = buildWorkbenchVars(c, isDark);

  const vars = {
    "--background": wbVars["--bg"],
    "--rail-bg": wbVars["--rail"],
    "--wb-chrome-bg": wbVars["--rail"],
    "--wb-header-bg": wbVars["--rail"],
    "--card": wbVars["--card"],
    "--popover": wbVars["--card"],
    "--muted": wbVars["--elevated"],
    "--accent": wbVars["--elevated"],
    "--hg-accent": c.accent,
    "--hg-accent-text": accentText,
    "--hg-accent-ink": c.accentInk,
    "--hg-accent-dim": rgbaStr(c.accent, isDark ? 0.16 : 0.16),
    "--ring": isDark ? rgbaStr(c.accent, 0.58) : deriveDarkerAccent(c.accent, 0.88),
    "--crosshair-line": isDark ? rgbaStr(c.accent, 0.09) : rgbaStr(c.foreground, 0.07),
    "--stage-glow": rgbaStr(c.accent, 0.14),
    "--primary": c.primary,
    "--primary-foreground": c.primaryFg,
    "--core-active-bg": c.coreActiveBg,
    "--core-active-fg": c.coreActiveFg,
    "--core-bg": c.coreBg,
    "--foreground": c.foreground,
    "--card-foreground": c.foreground,
    "--popover-foreground": c.foreground,
    "--muted-foreground": c.mutedForeground,
    "--border": wbVars["--border"],
    "--border-strong": wbVars["--border-strong"],
    "--chrome-glass": rgbaStr(c.chromeTint, c.chromeAlpha),
    "--chrome-glass-rail": rgbaStr(c.chromeTint, c.railAlpha),
    "--panel-glass": rgbaStr(c.panelTint, clamp(c.panelAlpha + 0.28, 0.25, 0.96)),
    "--tuner-panel-bg": panelBg,
    "--tuner-panel-backdrop": `blur(${Number(c.panelBlur).toFixed(1)}px) saturate(${Number(c.panelSat).toFixed(2)}) brightness(1.03)`,
    "--tuner-bezel-blur": `${Number(c.bezelBlur).toFixed(1)}px`,
    "--tuner-bezel-sat": Number(c.bezelSat).toFixed(2),
    "--tuner-bezel-inset": `${clamp((1.0 - Number(c.bezelOuterR)) * 63.6, 0.4, 9.5).toFixed(2)}%`,
    "--tuner-bezel-rim-alpha": Number(c.bezelRimAlpha).toFixed(2),
    "--tuner-bezel-gloss": Number(c.bezelGloss).toFixed(2),
    "--tuner-disc-border-w": `${Number(c.discBorderW).toFixed(1)}px`,
    "--tuner-comet-opacity": Number(c.cometOpacity).toFixed(2),
    "--tuner-comet-solid": c.cometStyle === "solid" ? "1" : "0",
    "--tuner-comet-grad": c.cometStyle === "gradient" ? "1" : "0",
    "--tuner-outer-ring-opacity": Number(c.outerRingOpacity).toFixed(2),
    "--tuner-crosshair-opacity": Number(c.crosshairOpacity).toFixed(2),
    "--tuner-vernier-opacity": Number(c.vernierOpacity).toFixed(2),
    "--tuner-caliper-opacity": Number(c.caliperOpacity).toFixed(2),
    "--tuner-gimbal-opacity": c.gimbalStyle === "hidden" ? "0" : Number(c.gimbalOpacity).toFixed(2),
    "--tuner-gimbal-arrow": c.gimbalStyle === "arrow" ? "1" : "0",
    "--tuner-gimbal-dot": c.gimbalStyle === "dot" ? "1" : "0",
  };

  for (const [k, v] of Object.entries(vars)) {
    root.style.setProperty(k, v);
  }

  const shaderPayload = buildShaderPayloadFromConfig(config);
  window.__localMcpColorTunerShader = shaderPayload;
  window.__localMcpWorkbenchThemeVars = wbVars;
  window.dispatchEvent(new CustomEvent("localmcp:color-tuner-shader", { detail: shaderPayload }));
  window.dispatchEvent(new CustomEvent("localmcp:workbench-theme-vars", { detail: wbVars }));
  return { shaderPayload, wbVars };
}

/**
 * Consumer-grade restrained customization helper:
 * Always keeps sculptural contrast in safe range so glass never clips to flat whiteout or milky swirl.
 */
export function deriveSimpleCustomTokens(baseConfig, isDark, { accent, warmth, lightness, ringStyle, refraction }) {
  const modeKey = isDark ? "dark" : "light";
  const base = { ...(isDark ? DEFAULT_DARK_TOKENS : DEFAULT_LIGHT_TOKENS), ...(baseConfig?.[modeKey] || {}) };
  const nextAccent = /^#[0-9a-fA-F]{6}$/.test(accent || "") ? accent : base.accent;
  const accentInk = hexLuminance(nextAccent) > 0.48 ? "#111111" : "#ffffff";
  const accentText = isDark ? nextAccent : deriveDarkerAccent(nextAccent, 0.72);
  const w = clamp(warmth ?? 0, -1, 1); // -1 cool glacier, 0 neutral mica white, +1 warm champagne
  const l = clamp(lightness ?? 0, -1, 1); // -1 deeper relief, 0 balanced sculpture, +1 airy bright
  const rFactor = clamp(refraction ?? 0.5, 0, 1);
  const ringBase = RING_STYLE_PATCHES[ringStyle] || RING_STYLE_PATCHES.liquid;

  // Bounded refraction curve: crisp glass bend (1.20 .. 1.72), never milky swirl
  const ringPatch = {
    ...ringBase,
    bezelIor: Number((1.22 + rFactor * 0.52).toFixed(2)),
    bezelFluteWarp: Number((0.45 + rFactor * 0.75).toFixed(2)),
    bezelDispersion: Number((0.25 + rFactor * 1.45).toFixed(2)),
    bezelSpecular: Number((0.88 + rFactor * 0.56).toFixed(2)),
  };

  if (!isDark) {
    const coolA = "#cfd9e6";
    const neutA = "#e6e6e2";
    const warmA = "#e0d9ce";
    const baseA0 = w < 0 ? mixHex(neutA, coolA, -w) : mixHex(neutA, warmA, w);
    const lightBaseA = l >= 0 ? mixHex(baseA0, "#f2f2ef", l * 0.55) : mixHex(baseA0, "#c2c5cb", -l * 0.45);
    const lightBaseB = mixHex(lightBaseA, w < 0 ? "#7a8fa9" : w > 0 ? "#958c7e" : "#9e9e97", 0.52 - l * 0.12);
    const lightShadow = mixHex(lightBaseB, w < 0 ? "#5c728d" : w > 0 ? "#776e61" : "#7e7e77", 0.34);
    const lightSky =
      w < -0.15
        ? mixHex("#eef6ff", "#a4cff9", -w)
        : w > 0.15
        ? mixHex("#fff6df", "#eedec2", w)
        : mixHex("#ffffff", nextAccent, 0.12);
    const wbRail = w < -0.15 ? mixHex("#ffffff", "#f6f9ff", -w) : w > 0.15 ? mixHex("#ffffff", "#faf6ef", w) : "#ffffff";
    const wbBg = mixHex(wbRail, w < 0 ? "#e7eef7" : w > 0 ? "#e8e0d2" : "#e9e9e5", 0.38 - l * 0.10);
    const wbElevated = mixHex(wbBg, "#000000", 0.04);

    return {
      ...baseConfig,
      light: {
        ...base,
        accent: nextAccent,
        accentText,
        accentTextAuto: false,
        accentInk,
        primary: w < -0.3 ? "#101826" : w > 0.3 ? "#191612" : "#111111",
        primaryFg: "#ffffff",
        coreActiveBg: w < -0.3 ? "#0f1724" : w > 0.3 ? "#14120f" : "#0b0b0c",
        foreground: w < -0.3 ? "#101826" : w > 0.3 ? "#191612" : "#111111",
        mutedForeground: w < -0.3 ? "#526074" : w > 0.3 ? "#665f55" : "#595955",
        panelTint: wbRail,
        panelAlpha: Number((0.56 + l * 0.08).toFixed(2)),
        panelBlur: 12,
        panelSat: 1.32,
        chromeTint: wbRail,
        chromeAlpha: 0.78,
        railAlpha: 0.80,
        wbBg,
        wbRail,
        wbCard: mixHex(wbRail, "#ffffff", 0.7),
        wbElevated,
        wbCodeBg: mixHex(wbBg, wbElevated, 0.5),
        lightBaseA,
        lightBaseB,
        lightShadow,
        lightSky,
        lightPeak: "#ffffff",
        lightWarm: nextAccent,
        gradeTemp: Number((w * 0.035).toFixed(2)),
        gradeTint: 0,
        gradeSat: Number((0.98 + Math.abs(w) * 0.08).toFixed(2)),
        gradeBright: Number((1.0 + l * 0.035).toFixed(2)),
        gradeContrast: 1.05,
        fluteDepthScale: 1.08,
        ...ringPatch,
      },
    };
  }

  const darkBaseA = w < -0.15 ? "#060910" : w > 0.15 ? "#090806" : "#050505";
  const darkBaseB = w < -0.15 ? "#101c30" : w > 0.15 ? "#1e160d" : "#181712";
  const wbRail = w < -0.15 ? "#101622" : w > 0.15 ? "#171410" : "#131313";
  const wbBg = mixHex(wbRail, "#000000", 0.24);
  return {
    ...baseConfig,
    dark: {
      ...base,
      accent: nextAccent,
      accentText: nextAccent,
      accentTextAuto: true,
      accentInk,
      primary: nextAccent,
      primaryFg: accentInk,
      coreActiveBg: darkBaseA,
      wbBg,
      wbRail,
      wbCard: mixHex(wbRail, "#ffffff", 0.03),
      wbElevated: mixHex(wbRail, "#ffffff", 0.07),
      wbCodeBg: wbBg,
      darkBaseA,
      darkBaseB,
      darkGold: nextAccent,
      darkChampagne: mixHex(nextAccent, "#ffffff", 0.52),
      gradeTemp: Number((w * 0.03).toFixed(2)),
      gradeBright: Number((1.0 + l * 0.05).toFixed(2)),
      ...ringPatch,
      bezelSat: 1.24,
    },
  };
}
