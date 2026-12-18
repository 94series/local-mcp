import React, { useMemo } from "react";
import { Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { BUILTIN_COLOR_SCHEMES, getLocalizedSchemeName, resolveSchemeLocale } from "@/lib/color-schemes";

const COPY = {
  zh: { auto: "自动", light: "浅色", dark: "深色", custom: "自定义", deletePrefix: "删除" },
  "zh-Hant": { auto: "自動", light: "淺色", dark: "深色", custom: "自訂", deletePrefix: "刪除" },
  en: { auto: "Auto", light: "Light", dark: "Dark", custom: "Custom", deletePrefix: "Delete" },
  ja: { auto: "自動", light: "ライト", dark: "ダーク", custom: "カスタム", deletePrefix: "削除" },
  es: { auto: "Auto", light: "Claro", dark: "Oscuro", custom: "Propio", deletePrefix: "Eliminar" },
  ko: { auto: "자동", light: "라이트", dark: "다크", custom: "커스텀", deletePrefix: "삭제" },
  fr: { auto: "Auto", light: "Clair", dark: "Sombre", custom: "Perso", deletePrefix: "Supprimer" },
  de: { auto: "Auto", light: "Hell", dark: "Dunkel", custom: "Eigen", deletePrefix: "Löschen" },
  pt: { auto: "Auto", light: "Claro", dark: "Escuro", custom: "Próprio", deletePrefix: "Excluir" },
};

function MiniStageThumb({ colors, isDark }) {
  const [bgA, bgB, accent, core] = colors || ["#e6e6e2", "#b3b3ad", "#eab308", "#0b0b0c"];
  return (
    <div
      className="relative h-[34px] w-full overflow-hidden rounded-[2px]"
      style={{
        backgroundImage: `repeating-linear-gradient(116deg, rgba(255,255,255,${isDark ? "0.05" : "0.26"}) 0px, rgba(255,255,255,0) 4px, rgba(0,0,0,${isDark ? "0.14" : "0.05"}) 7px, rgba(255,255,255,0) 10px), linear-gradient(135deg, ${bgA} 0%, ${bgB} 100%)`,
      }}
      aria-hidden="true"
    >
      <span
        className="absolute top-1/2 left-[18%] flex size-[18px] -translate-y-1/2 items-center justify-center rounded-full border"
        style={{
          backgroundColor: core,
          borderColor: accent,
          boxShadow: `0 0 0 2px ${isDark ? "rgba(255,255,255,0.12)" : "rgba(255,255,255,0.68)"}`,
        }}
      >
        <span className="size-[4px] rounded-full" style={{ backgroundColor: accent }} />
      </span>
      <span
        className="absolute top-1/2 right-[12%] flex h-[18px] w-[28px] -translate-y-1/2 flex-col justify-center gap-[3px] rounded-[1.5px] border px-[3px]"
        style={{
          backgroundColor: isDark ? "rgba(20,20,18,0.68)" : "rgba(255,255,255,0.72)",
          borderColor: isDark ? "rgba(255,255,255,0.16)" : "rgba(255,255,255,0.92)",
        }}
      >
        <span className="h-[3.5px] w-full rounded-[1px]" style={{ backgroundColor: accent }} />
        <span
          className="h-[2px] w-3/4 rounded-[1px]"
          style={{ backgroundColor: isDark ? "rgba(255,255,255,0.3)" : "rgba(17,17,17,0.28)" }}
        />
      </span>
    </div>
  );
}

export function ColorSchemePicker({
  lang = "auto",
  themeSetting = "auto",
  onChangeThemeSetting,
  isDark,
  activeSchemeId,
  customSchemes = [],
  onSelectScheme,
  onDeleteScheme,
  onOpenCustomize,
  sectionLabel = "界面外观",
}) {
  const locale = resolveSchemeLocale(lang);
  const t = COPY[locale] || COPY.en;
  const allSchemes = useMemo(
    () => [...BUILTIN_COLOR_SCHEMES, ...customSchemes],
    [customSchemes]
  );

  return (
    <div className="flex flex-col pb-3.5" data-appearance-picker="true">
      <div className="flex h-12 items-center justify-between gap-3">
        <span className="text-[14px] text-foreground">{sectionLabel}</span>
        <div className="inline-grid h-8 shrink-0 grid-flow-col auto-cols-[minmax(64px,1fr)] items-center rounded-[2px] border border-border bg-muted/40 p-0.5">
          {[
            { id: "auto", label: t.auto },
            { id: "light", label: t.light },
            { id: "dark", label: t.dark },
          ].map((item) => (
            <Button
              key={item.id}
              type="button"
              variant={themeSetting === item.id ? "default" : "ghost"}
              size="xs"
              className="h-full w-full px-1.5"
              onClick={() => onChangeThemeSetting?.(item.id)}
            >
              {item.label}
            </Button>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap items-stretch gap-2 pt-0.5">
        {allSchemes.map((scheme) => {
          const selected = activeSchemeId === scheme.id;
          const displayName = getLocalizedSchemeName(scheme, isDark, locale);
          const colors = isDark
            ? scheme.previewDark || [
                scheme.dark?.darkBaseA || "#070707",
                scheme.dark?.darkBaseB || "#1a1712",
                scheme.dark?.accent || "#dfb053",
                scheme.dark?.coreActiveBg || "#0a0a0a",
              ]
            : scheme.previewLight || [
                scheme.light?.lightBaseA || "#e6e6e2",
                scheme.light?.lightBaseB || "#b3b3ad",
                scheme.light?.accent || "#eab308",
                scheme.light?.coreActiveBg || "#0b0b0c",
              ];

          return (
            <div key={scheme.id} className="group relative">
              <button
                type="button"
                data-scheme-id={scheme.id}
                aria-pressed={selected}
                onClick={() => onSelectScheme?.(scheme.id)}
                className={`flex w-[92px] cursor-pointer flex-col gap-1.5 rounded-[3px] border p-1.5 text-center transition-colors ${
                  selected
                    ? "border-[var(--hg-accent)] bg-[var(--hg-accent-dim)] text-foreground"
                    : "border-border bg-background/60 text-muted-foreground hover:border-foreground/30 hover:text-foreground"
                }`}
              >
                <MiniStageThumb colors={colors} isDark={isDark} />
                <span className="w-full truncate text-[13px] leading-tight font-medium">
                  {displayName}
                </span>
              </button>
              {!scheme.builtin && (
                <button
                  type="button"
                  title={`${t.deletePrefix} ${displayName}`}
                  aria-label={`${t.deletePrefix} ${displayName}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onDeleteScheme?.(scheme.id);
                  }}
                  className="absolute -top-1.5 -right-1.5 hidden size-5 cursor-pointer items-center justify-center rounded-[2px] border border-border bg-popover text-muted-foreground shadow-sm hover:border-destructive hover:text-destructive group-hover:inline-flex"
                >
                  <X size={12} />
                </button>
              )}
            </div>
          );
        })}

        <button
          type="button"
          data-scheme-customize="true"
          onClick={() => onOpenCustomize?.()}
          className="flex w-[92px] cursor-pointer flex-col items-center justify-center gap-1 rounded-[3px] border border-dashed border-border bg-muted/20 p-1.5 text-muted-foreground transition-colors hover:border-[var(--hg-accent)] hover:bg-[var(--hg-accent-dim)] hover:text-foreground"
        >
          <span className="flex h-[34px] items-center justify-center">
            <Plus size={16} />
          </span>
          <span className="text-[13px] leading-tight font-medium">{t.custom}</span>
        </button>
      </div>
    </div>
  );
}
