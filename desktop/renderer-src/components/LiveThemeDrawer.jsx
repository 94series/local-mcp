import React, { useEffect, useRef, useState } from "react";
import {
  Check,
  Eye,
  GripHorizontal,
  MessageSquare,
  Moon,
  Power,
  RotateCcw,
  Sun,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  BUILTIN_COLOR_SCHEMES,
  deriveSimpleCustomTokens,
  getLocalizedSchemeName,
  hexLuminance,
  resolveSchemeLocale,
} from "@/lib/color-schemes";

const COPY = {
  zh: {
    title: "自定义外观",
    close: "关闭自定义外观",
    connect: "接入",
    messages: "消息",
    toLight: "切浅色",
    toDark: "切深色",
    accent: "主色",
    customAccent: "自定义主色",
    warmth: "底色冷暖",
    cool: "冰冷",
    neutral: "中性",
    warm: "暖霜",
    lightness: "明暗层次",
    deep: "深雕塑",
    balanced: "平衡",
    airy: "轻透亮",
    ringStyle: "圆环质感",
    ringLiquid: "液态",
    ringPrecision: "精密",
    ringClassic: "原版",
    refraction: "折射强度",
    namePlaceholder: "方案名称",
    defaultName: "我的配色",
    saveBtn: "保存方案",
    holdCompare: "按住对比默认",
    comparing: "正在对照原版",
    reset: "恢复默认",
  },
  "zh-Hant": {
    title: "自訂外觀",
    close: "關閉自訂外觀",
    connect: "接入",
    messages: "訊息",
    toLight: "切淺色",
    toDark: "切深色",
    accent: "主色",
    customAccent: "自訂主色",
    warmth: "底色冷暖",
    cool: "冰冷",
    neutral: "中性",
    warm: "暖霜",
    lightness: "明暗層次",
    deep: "深雕塑",
    balanced: "平衡",
    airy: "輕透亮",
    ringStyle: "圓環質感",
    ringLiquid: "液態",
    ringPrecision: "精密",
    ringClassic: "原版",
    refraction: "折射強度",
    namePlaceholder: "方案名稱",
    defaultName: "我的配色",
    saveBtn: "儲存方案",
    holdCompare: "按住對比預設",
    comparing: "正在對照原版",
    reset: "恢復預設",
  },
  en: {
    title: "Customize Look",
    close: "Close theme customizer",
    connect: "Connect",
    messages: "Chats",
    toLight: "Light",
    toDark: "Dark",
    accent: "Accent",
    customAccent: "Custom accent",
    warmth: "Tone",
    cool: "Cool",
    neutral: "Neutral",
    warm: "Warm",
    lightness: "Depth",
    deep: "Deep",
    balanced: "Balanced",
    airy: "Airy",
    ringStyle: "Dial Ring",
    ringLiquid: "Liquid",
    ringPrecision: "Optical",
    ringClassic: "Classic",
    refraction: "Refraction",
    namePlaceholder: "Scheme name",
    defaultName: "My Theme",
    saveBtn: "Save",
    holdCompare: "Hold to compare",
    comparing: "Original",
    reset: "Reset",
  },
  ja: {
    title: "外観カスタマイズ",
    close: "外観設定を閉じる",
    connect: "接続",
    messages: "チャット",
    toLight: "ライト",
    toDark: "ダーク",
    accent: "主色",
    customAccent: "カスタム色",
    warmth: "色温度",
    cool: "寒色",
    neutral: "中立",
    warm: "暖色",
    lightness: "明暗",
    deep: "深め",
    balanced: "標準",
    airy: "明るめ",
    ringStyle: "リング",
    ringLiquid: "液体",
    ringPrecision: "光学",
    ringClassic: "標準",
    refraction: "屈折",
    namePlaceholder: "テーマ名",
    defaultName: "マイテーマ",
    saveBtn: "保存",
    holdCompare: "長押しで比較",
    comparing: "既定表示中",
    reset: "初期化",
  },
  es: {
    title: "Personalizar",
    close: "Cerrar",
    connect: "Conectar",
    messages: "Chats",
    toLight: "Claro",
    toDark: "Oscuro",
    accent: "Acento",
    customAccent: "Color propio",
    warmth: "Tono",
    cool: "Frío",
    neutral: "Neutro",
    warm: "Cálido",
    lightness: "Luz",
    deep: "Profundo",
    balanced: "Equilibrio",
    airy: "Claro",
    ringStyle: "Anillo",
    ringLiquid: "Líquido",
    ringPrecision: "Óptico",
    ringClassic: "Clásico",
    refraction: "Refracción",
    namePlaceholder: "Nombre",
    defaultName: "Mi tema",
    saveBtn: "Guardar",
    holdCompare: "Mantener: original",
    comparing: "Original",
    reset: "Restablecer",
  },
  ko: {
    title: "외관 맞춤 설정",
    close: "닫기",
    connect: "연결",
    messages: "대화",
    toLight: "라이트",
    toDark: "다크",
    accent: "강조색",
    customAccent: "직접 선택",
    warmth: "색온도",
    cool: "차가움",
    neutral: "중립",
    warm: "따뜻함",
    lightness: "명암",
    deep: "깊게",
    balanced: "균형",
    airy: "밝게",
    ringStyle: "링 스타일",
    ringLiquid: "리퀴드",
    ringPrecision: "광학",
    ringClassic: "기본",
    refraction: "굴절률",
    namePlaceholder: "테마 이름",
    defaultName: "내 테마",
    saveBtn: "저장",
    holdCompare: "눌러서 비교",
    comparing: "원본 보기",
    reset: "초기화",
  },
  fr: {
    title: "Personnaliser",
    close: "Fermer",
    connect: "Accès",
    messages: "Messages",
    toLight: "Clair",
    toDark: "Sombre",
    accent: "Accent",
    customAccent: "Couleur",
    warmth: "Teinte",
    cool: "Froid",
    neutral: "Neutre",
    warm: "Chaud",
    lightness: "Clarté",
    deep: "Profond",
    balanced: "Équilibré",
    airy: "Lumineux",
    ringStyle: "Anneau",
    ringLiquid: "Liquide",
    ringPrecision: "Optique",
    ringClassic: "Classique",
    refraction: "Réfraction",
    namePlaceholder: "Nom du thème",
    defaultName: "Mon thème",
    saveBtn: "Enregistrer",
    holdCompare: "Maintenir: défaut",
    comparing: "Défaut",
    reset: "Réinit.",
  },
  de: {
    title: "Anpassen",
    close: "Schließen",
    connect: "Zugang",
    messages: "Chats",
    toLight: "Hell",
    toDark: "Dunkel",
    accent: "Akzent",
    customAccent: "Eigene Farbe",
    warmth: "Farbton",
    cool: "Kühl",
    neutral: "Neutral",
    warm: "Warm",
    lightness: "Tiefe",
    deep: "Tief",
    balanced: "Ausgewogen",
    airy: "Hell",
    ringStyle: "Ring",
    ringLiquid: "Flüssig",
    ringPrecision: "Optisch",
    ringClassic: "Klassik",
    refraction: "Brechung",
    namePlaceholder: "Themenname",
    defaultName: "Mein Thema",
    saveBtn: "Speichern",
    holdCompare: "Halten: Standard",
    comparing: "Standard",
    reset: "Zurücksetzen",
  },
  pt: {
    title: "Personalizar",
    close: "Fechar",
    connect: "Conectar",
    messages: "Chats",
    toLight: "Claro",
    toDark: "Escuro",
    accent: "Destaque",
    customAccent: "Cor própria",
    warmth: "Tom",
    cool: "Frio",
    neutral: "Neutro",
    warm: "Quente",
    lightness: "Luz",
    deep: "Profundo",
    balanced: "Equilíbrio",
    airy: "Claro",
    ringStyle: "Anel",
    ringLiquid: "Líquido",
    ringPrecision: "Óptico",
    ringClassic: "Clássico",
    refraction: "Refração",
    namePlaceholder: "Nome do tema",
    defaultName: "Meu tema",
    saveBtn: "Salvar",
    holdCompare: "Segurar: padrão",
    comparing: "Padrão",
    reset: "Redefinir",
  },
};

const ACCENT_SWATCHES = [
  { hex: "#eab308", name: "Solar Yellow" },
  { hex: "#e0ac42", name: "Warm Gold" },
  { hex: "#d4a046", name: "Champagne" },
  { hex: "#2f6feb", name: "Cobalt" },
  { hex: "#1d9a78", name: "Jade" },
  { hex: "#18181b", name: "Ink" },
];

function clamp(v, min, max) {
  const n = Number(v);
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, n));
}

function inferDraft(config, isDark) {
  const m = (isDark ? config?.dark : config?.light) || {};
  const temp = Number(m.gradeTemp) || 0;
  const warmth = clamp(Number((temp / 0.035).toFixed(2)), -1, 1);
  const bright = Number(m.gradeBright) || 1;
  const lightness = clamp(Number(((bright - 1) / 0.035).toFixed(2)), -1, 1);
  const ior = Number(m.bezelIor) || 1.56;
  const refraction = clamp(Number(((ior - 1.22) / 0.52).toFixed(2)), 0, 1);
  const ringStyle =
    m.cometStyle === "solid"
      ? "classic"
      : Number(m.caliperOpacity) > 0.1
      ? "precision"
      : "liquid";
  return {
    accent: m.accent || (isDark ? "#dfb053" : "#eab308"),
    warmth,
    lightness,
    ringStyle,
    refraction,
  };
}

export function LiveThemeDrawer({
  lang = "auto",
  open,
  isDark,
  activeView,
  activeSchemeId,
  currentConfig,
  onSelectThemeMode,
  onSwitchPreviewView,
  onSelectBuiltinScheme,
  onLivePreviewConfig,
  onSaveNewScheme,
  onHoldOriginalChange,
  onResetDefault,
  onClose,
}) {
  const locale = resolveSchemeLocale(lang);
  const t = COPY[locale] || COPY.en;
  const [draft, setDraft] = useState(() => inferDraft(currentConfig, isDark));
  const [schemeName, setSchemeName] = useState("");
  const [holdingOriginal, setHoldingOriginal] = useState(false);
  const [pos, setPos] = useState({ x: 88, y: 52 });
  const dragRef = useRef(null);

  useEffect(() => {
    if (open) {
      setDraft(inferDraft(currentConfig, isDark));
      const vw = document.documentElement.clientWidth || window.innerWidth || 1000;
      const vh = document.documentElement.clientHeight || window.innerHeight || 680;
      setPos((p) => ({
        x: clamp(p.x, 88, Math.max(88, vw - 304)),
        y: clamp(p.y, 48, Math.max(48, vh - 120)),
      }));
    }
  }, [open, activeSchemeId, isDark]);

  useEffect(() => {
    onHoldOriginalChange?.(holdingOriginal);
    return () => onHoldOriginalChange?.(false);
  }, [holdingOriginal, onHoldOriginalChange]);

  if (!open) return null;

  const ringModes = [
    { id: "liquid", label: t.ringLiquid },
    { id: "precision", label: t.ringPrecision },
    { id: "classic", label: t.ringClassic },
  ];

  const applyDraft = (patch) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    onLivePreviewConfig?.(deriveSimpleCustomTokens(currentConfig, isDark, next));
  };

  const handleSave = () => {
    const name = schemeName.trim() || t.defaultName;
    onSaveNewScheme?.({
      name,
      previewLight: [
        currentConfig?.light?.lightBaseA || "#e6e6e2",
        currentConfig?.light?.lightBaseB || "#b3b3ad",
        currentConfig?.light?.accent || draft.accent,
        currentConfig?.light?.coreActiveBg || "#0b0b0c",
      ],
      previewDark: [
        currentConfig?.dark?.darkBaseA || "#070707",
        currentConfig?.dark?.darkBaseB || "#1a1712",
        currentConfig?.dark?.accent || draft.accent,
        currentConfig?.dark?.coreActiveBg || "#0a0a0a",
      ],
      light: currentConfig?.light,
      dark: currentConfig?.dark,
    });
    setSchemeName("");
    onClose?.({ returnToSettings: true });
  };

  const onDragStart = (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    dragRef.current = { startX: e.clientX, startY: e.clientY, origX: pos.x, origY: pos.y };
    const onMove = (ev) => {
      if (!dragRef.current) return;
      const vw = document.documentElement.clientWidth || window.innerWidth || 1000;
      const vh = document.documentElement.clientHeight || window.innerHeight || 680;
      setPos({
        x: clamp(dragRef.current.origX + (ev.clientX - dragRef.current.startX), 12, Math.max(12, vw - 300)),
        y: clamp(dragRef.current.origY + (ev.clientY - dragRef.current.startY), 44, Math.max(44, vh - 80)),
      });
    };
    const onUp = () => {
      dragRef.current = null;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  return (
    <aside
      data-live-theme-drawer="true"
      className="hg-color-tuner fixed z-[90] flex w-[292px] flex-col overflow-hidden rounded-[3px] border border-border bg-popover/92 text-popover-foreground shadow-xl backdrop-blur-xl select-none"
      style={{ left: pos.x, top: pos.y }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div
        onPointerDown={onDragStart}
        className="flex cursor-grab items-center justify-between gap-2 border-b border-border px-3 py-2 active:cursor-grabbing"
      >
        <div className="flex items-center gap-1.5 text-[13.5px] font-semibold text-foreground">
          <GripHorizontal size={14} className="text-muted-foreground" />
          <span>{t.title}</span>
        </div>
        <button
          type="button"
          aria-label={t.close}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => onClose?.({ returnToSettings: true })}
          className="inline-flex size-6 cursor-pointer items-center justify-center rounded-[2px] text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <X size={14} />
        </button>
      </div>

      <div className="flex flex-col gap-3 p-3">
        <div className="grid grid-cols-2 gap-1.5">
          <div className="inline-grid h-8 grid-cols-2 rounded-[2px] border border-border bg-muted/50 p-0.5">
            <Button
              type="button"
              size="xs"
              variant={activeView === "connect" ? "default" : "ghost"}
              className="h-full gap-1 px-1.5 text-[13px]"
              onClick={() => onSwitchPreviewView?.("connect")}
            >
              <Power size={12} />
              <span>{t.connect}</span>
            </Button>
            <Button
              type="button"
              size="xs"
              variant={activeView === "messages" ? "default" : "ghost"}
              className="h-full gap-1 px-1.5 text-[13px]"
              onClick={() => onSwitchPreviewView?.("messages")}
            >
              <MessageSquare size={12} />
              <span>{t.messages}</span>
            </Button>
          </div>
          <Button
            type="button"
            size="xs"
            variant="outline"
            className="h-8 gap-1.5 text-[13px]"
            onClick={() => onSelectThemeMode?.(isDark ? "light" : "dark")}
          >
            {isDark ? <Sun size={13} /> : <Moon size={13} />}
            <span>{isDark ? t.toLight : t.toDark}</span>
          </Button>
        </div>

        <div className="grid grid-cols-4 gap-1">
          {BUILTIN_COLOR_SCHEMES.map((s) => {
            const active = activeSchemeId === s.id;
            const name = getLocalizedSchemeName(s, isDark, locale);
            return (
              <button
                key={s.id}
                type="button"
                onClick={() => {
                  onSelectBuiltinScheme?.(s.id);
                  setDraft(inferDraft({ light: s.light, dark: s.dark }, isDark));
                }}
                className={`h-7 cursor-pointer truncate rounded-[2px] border px-1 text-[13px] font-medium transition-colors ${
                  active
                    ? "border-[var(--hg-accent)] bg-[var(--hg-accent-dim)] text-foreground"
                    : "border-border bg-background/60 text-muted-foreground hover:text-foreground"
                }`}
              >
                {name}
              </button>
            );
          })}
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-border pt-2.5">
          <span className="shrink-0 text-[13px] font-medium text-foreground">{t.accent}</span>
          <div className="flex items-center gap-1.5">
            {ACCENT_SWATCHES.map((sw) => {
              const active = draft.accent.toLowerCase() === sw.hex.toLowerCase();
              return (
                <button
                  key={sw.hex}
                  type="button"
                  title={sw.name}
                  aria-label={sw.name}
                  onClick={() => applyDraft({ accent: sw.hex })}
                  className={`flex size-6 cursor-pointer items-center justify-center rounded-[2px] border transition-transform hover:scale-105 ${
                    active ? "border-foreground ring-1 ring-foreground/40" : "border-border"
                  }`}
                  style={{ backgroundColor: sw.hex }}
                >
                  {active && (
                    <Check size={12} color={hexLuminance(sw.hex) > 0.48 ? "#111111" : "#ffffff"} />
                  )}
                </button>
              );
            })}
            <label
              title={t.customAccent}
              className="relative flex size-6 cursor-pointer overflow-hidden rounded-[2px] border border-border"
              style={{
                background: "conic-gradient(#eab308, #2f6feb, #1d9a78, #d4a046, #eab308)",
              }}
            >
              <input
                type="color"
                aria-label={t.customAccent}
                value={/^#[0-9a-fA-F]{6}$/.test(draft.accent) ? draft.accent : "#eab308"}
                onChange={(e) => applyDraft({ accent: e.target.value })}
                className="absolute inset-0 cursor-pointer opacity-0"
              />
            </label>
          </div>
        </div>

        <div className="flex flex-col gap-2">
          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between text-[13px]">
              <span className="text-foreground">{t.warmth}</span>
              <span className="font-mono text-[13px] text-muted-foreground">
                {draft.warmth < -0.15 ? t.cool : draft.warmth > 0.15 ? t.warm : t.neutral}
              </span>
            </div>
            <input
              type="range"
              aria-label={t.warmth}
              min={-1}
              max={1}
              step={0.05}
              value={draft.warmth}
              onChange={(e) => applyDraft({ warmth: Number(e.target.value) })}
              className="h-1.5 w-full cursor-pointer accent-[var(--hg-accent)]"
            />
          </div>
          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between text-[13px]">
              <span className="text-foreground">{t.lightness}</span>
              <span className="font-mono text-[13px] text-muted-foreground">
                {draft.lightness > 0.25 ? t.airy : draft.lightness < -0.25 ? t.deep : t.balanced}
              </span>
            </div>
            <input
              type="range"
              aria-label={t.lightness}
              min={-1}
              max={1}
              step={0.05}
              value={draft.lightness}
              onChange={(e) => applyDraft({ lightness: Number(e.target.value) })}
              className="h-1.5 w-full cursor-pointer accent-[var(--hg-accent)]"
            />
          </div>
        </div>

        <div className="flex flex-col gap-2 border-t border-border pt-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[13px] text-foreground">{t.ringStyle}</span>
            <div className="inline-grid h-7 grid-cols-3 rounded-[2px] border border-border bg-muted/50 p-0.5">
              {ringModes.map((m) => (
                <Button
                  key={m.id}
                  type="button"
                  variant={draft.ringStyle === m.id ? "default" : "ghost"}
                  size="xs"
                  className="h-full px-2 text-[13px]"
                  onClick={() => applyDraft({ ringStyle: m.id })}
                >
                  {m.label}
                </Button>
              ))}
            </div>
          </div>
          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between text-[13px]">
              <span className="text-foreground">{t.refraction}</span>
              <span className="font-mono text-[13px] text-muted-foreground">
                {Math.round(draft.refraction * 100)}%
              </span>
            </div>
            <input
              type="range"
              aria-label={t.refraction}
              min={0}
              max={1}
              step={0.05}
              value={draft.refraction}
              onChange={(e) => applyDraft({ refraction: Number(e.target.value) })}
              className="h-1.5 w-full cursor-pointer accent-[var(--hg-accent)]"
            />
          </div>
        </div>

        <div className="flex items-center gap-1.5 border-t border-border pt-2.5">
          <input
            type="text"
            value={schemeName}
            onChange={(e) => setSchemeName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") handleSave();
            }}
            placeholder={t.namePlaceholder}
            maxLength={12}
            className="h-8 min-w-0 flex-1 rounded-[2px] border border-input bg-background px-2 text-[13px] text-foreground outline-none focus:border-[var(--hg-accent)]"
          />
          <Button
            type="button"
            size="xs"
            className="hg-accent-btn h-8 shrink-0 px-3 text-[13px] font-semibold"
            onClick={handleSave}
          >
            {t.saveBtn}
          </Button>
        </div>

        <div className="flex items-center justify-between text-[13px] text-muted-foreground">
          <button
            type="button"
            onPointerDown={() => setHoldingOriginal(true)}
            onPointerUp={() => setHoldingOriginal(false)}
            onPointerLeave={() => setHoldingOriginal(false)}
            onPointerCancel={() => setHoldingOriginal(false)}
            className="inline-flex cursor-pointer items-center gap-1 hover:text-foreground"
          >
            <Eye size={13} />
            <span>{holdingOriginal ? t.comparing : t.holdCompare}</span>
          </button>
          <button
            type="button"
            onClick={() => onResetDefault?.()}
            className="inline-flex cursor-pointer items-center gap-1 hover:text-foreground"
          >
            <RotateCcw size={13} />
            <span>{t.reset}</span>
          </button>
        </div>
      </div>
    </aside>
  );
}
