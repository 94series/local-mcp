import React, { useEffect, useState } from "react";
import { ArrowUpRight, Copy, Download, QrCode, Shield, Smartphone, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ICON_CLS, ICON_SIZE, ICON_STROKE } from "@/lib/icons";
import { CallerSourceBadge, CallerSourceIcon } from "@/components/CallerSourceBadge";
import { RECOMMENDED_ACCESS_CLIENTS } from "../../src/ui/public/caller-source.js";

const TUTORIAL_STEP_IDS = ["connect", "domain", "mobile", "context"];
const TUTORIAL_LANG_SLUGS = {
  zh: "zh",
  "zh-Hant": "zh-hant",
  en: "en",
  ja: "ja",
  es: "es",
  ko: "ko",
  fr: "fr",
  de: "de",
  pt: "pt",
};
const TUTORIAL_ASSET_REV = "20261219v3";
const TUTORIAL_BASE_URLS = [
  "https://cdn.jsdelivr.net/gh/ssesweb/local-mcp@assets/tutorials",
  "https://raw.githubusercontent.com/ssesweb/local-mcp/assets/tutorials",
];

function FallbackSchematic({ stepId }) {
  if (stepId === "mobile") {
    return (
      <div className="flex items-center gap-6 text-[var(--hg-accent)]" aria-hidden="true">
        <QrCode size={76} strokeWidth={1.5} />
        <Smartphone size={92} strokeWidth={1.25} />
      </div>
    );
  }
  if (stepId === "domain") {
    return (
      <div className="grid w-full max-w-[264px] gap-3 font-mono text-[14px] text-white">
        {["Cloudflare", "Tailscale Funnel", "FRP"].map((name) => (
          <div key={name} className="rounded-[2px] border border-white/20 bg-white/5 px-3 py-2">{name}</div>
        ))}
      </div>
    );
  }
  if (stepId === "context") {
    return (
      <div className="flex w-full max-w-[264px] flex-col gap-2.5 rounded-[2px] border border-white/12 bg-[#181714] p-4 font-mono text-[13px] text-[#f2efe9]">
        <div className="flex items-center justify-between border-b border-white/10 pb-2">
          <span className="text-[#9e988e]">05 // GUIDE</span>
          <span className="text-[var(--hg-accent)]">AGENTS.md</span>
        </div>
        <div className="flex items-center justify-between">
          <span>localmcp-mesh</span>
          <span className="size-2 rounded-full bg-[var(--hg-accent)]" />
        </div>
        <div className="flex items-center justify-between">
          <span>localmcp-calendar</span>
          <span className="size-2 rounded-full bg-[var(--hg-accent)]" />
        </div>
        <div className="flex items-center justify-between text-[#9e988e]">
          <span>PINNED TOP 10</span>
          <span>&lt; 16 KB</span>
        </div>
      </div>
    );
  }
  return (
    <div className="flex w-full max-w-[264px] flex-col items-center gap-3 rounded-[2px] border border-white/12 bg-[#181714] p-4 font-mono text-[13px] text-[#f2efe9]">
      <div className="flex size-16 items-center justify-center rounded-full border border-[var(--hg-accent)]/60 bg-[#111110] text-[15px] font-semibold text-[var(--hg-accent)]">
        00:08
      </div>
      <div className="w-full truncate rounded-[2px] border border-white/10 bg-[#111110] px-2.5 py-1.5 text-center text-[#9e988e]">
        https://demo.trycloudflare.com/mcp?secret-key=••••••
      </div>
      <div className="flex w-full items-center justify-center gap-1.5 rounded-[2px] bg-[var(--hg-accent)] px-2 py-1.5 font-sans text-[13px] font-semibold text-[var(--hg-accent-ink)]">
        <span>URL →</span>
        <span className="inline-flex items-center gap-1">
          <CallerSourceIcon caller="gemini" size={12} className="text-[var(--hg-accent-ink)]" />
          <span>Gemini</span>
        </span>
        <span className="opacity-60">/</span>
        <span className="inline-flex items-center gap-1">
          <CallerSourceIcon caller="cursor" size={12} className="text-[var(--hg-accent-ink)]" />
          <span>Cursor</span>
        </span>
        <span className="opacity-60">/</span>
        <span className="inline-flex items-center gap-1">
          <CallerSourceIcon caller="claude" size={12} className="text-[var(--hg-accent-ink)]" />
          <span>Claude</span>
        </span>
      </div>
    </div>
  );
}

export function QuickGuideModal({
  open,
  copy,
  resolvedLang = "zh",
  initialStep = "connect",
  onCloseOnly,
  onAckAndClose,
  onNavigate,
  onCopySetup,
  copiedLabel,
  onDownload,
  canOpenWorkbench,
  canChooseTunnel,
}) {
  const resolveIdx = (step) => {
    const idx = TUTORIAL_STEP_IDS.indexOf(step);
    return idx >= 0 ? idx : 0;
  };
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return undefined;
    const timer = setTimeout(() => setCopied(false), 2400);
    return () => clearTimeout(timer);
  }, [copied]);
  const [activeIdx, setActiveIdx] = useState(() => resolveIdx(initialStep));
  const [mirrorIdxByKey, setMirrorIdxByKey] = useState({});
  const [loadedByKey, setLoadedByKey] = useState({});

  const lang = TUTORIAL_LANG_SLUGS[resolvedLang] || "en";
  const stepId = TUTORIAL_STEP_IDS[activeIdx] || "connect";
  const isLastStep = activeIdx >= TUTORIAL_STEP_IDS.length - 1;
  const mediaKey = `${stepId}-${lang}`;
  const mirrorIdx = mirrorIdxByKey[mediaKey] || 0;
  const hasRemoteUrl = mirrorIdx < TUTORIAL_BASE_URLS.length;
  const activeImgUrl = hasRemoteUrl
    ? `${TUTORIAL_BASE_URLS[mirrorIdx]}/${stepId}-${lang}.webp?v=${TUTORIAL_ASSET_REV}`
    : "";
  const isImgLoaded = Boolean(loadedByKey[`${mediaKey}@${mirrorIdx}`]);

  useEffect(() => {
    setActiveIdx(resolveIdx(initialStep));
  }, [initialStep]);

  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onCloseOnly?.();
      } else if (e.key === "ArrowDown" || e.key === "ArrowRight") {
        e.preventDefault();
        setActiveIdx((i) => Math.min(TUTORIAL_STEP_IDS.length - 1, i + 1));
      } else if (e.key === "ArrowUp" || e.key === "ArrowLeft") {
        e.preventDefault();
        setActiveIdx((i) => Math.max(0, i - 1));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, lang, onCloseOnly]);

  if (!copy || !open) return null;
  const activeStep = copy.steps[stepId];
  const needsConnect = (stepId === "mobile" && !canOpenWorkbench) || (stepId === "domain" && !canChooseTunnel);

  return (
    <div
      className="hg-modal-backdrop fixed inset-0 z-40 flex items-center justify-center bg-black/65 p-4"
      onClick={() => onCloseOnly?.()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={copy.title}
        className="hg-modal-card h-[min(560px,calc(100vh-36px))] max-h-[calc(100vh-36px)] w-[min(92vw,900px)] overflow-hidden rounded-[3px] border border-border bg-popover text-popover-foreground shadow-[0_18px_40px_-14px_rgba(0,0,0,0.62)]"
        onClick={(e) => e.stopPropagation()}
      >
            <span className="block h-px w-full bg-[var(--hg-accent)]/70" />

            <div className="grid h-full min-h-0 grid-cols-[minmax(240px,51%)_minmax(0,1fr)]">
              <div className="hg-stage relative flex min-w-0 flex-col items-center justify-between border-r border-border bg-[#121110] p-4">
                <div className="relative flex min-h-0 w-full flex-1 items-center justify-center overflow-hidden">
                  {(!hasRemoteUrl || !isImgLoaded) && (
                    <div className="relative flex aspect-[4/3] max-h-[min(54vh,380px)] w-full items-center justify-center overflow-hidden rounded-[2px] border border-white/10 bg-[#151412] p-3 shadow-md">
                      <FallbackSchematic stepId={stepId} />
                    </div>
                  )}
                  {hasRemoteUrl && (
                    <img
                      key={`${mediaKey}@${mirrorIdx}`}
                      src={activeImgUrl}
                      alt={copy.steps?.[stepId]?.title || stepId}
                      onLoad={() =>
                        setLoadedByKey((prev) => ({
                          ...prev,
                          [`${mediaKey}@${mirrorIdx}`]: true,
                        }))
                      }
                      onError={() =>
                        setMirrorIdxByKey((prev) => ({
                          ...prev,
                          [mediaKey]: (prev[mediaKey] || 0) + 1,
                        }))
                      }
                      className={
                        isImgLoaded
                          ? "block aspect-[4/3] h-auto max-h-[min(54vh,380px)] w-full max-w-full select-none rounded-[2px] border border-white/10 bg-[#151412] object-contain opacity-100 shadow-md transition-opacity duration-150"
                          : "pointer-events-none absolute h-0 w-0 opacity-0"
                      }
                      draggable={false}
                    />
                  )}
                </div>

                <div className="mt-3 flex items-center justify-center gap-1.5">
                  {TUTORIAL_STEP_IDS.map((id, idx) => (
                    <button
                      key={id}
                      type="button"
                      aria-label={copy.steps?.[id]?.title || id}
                      aria-pressed={activeIdx === idx}
                      onClick={() => setActiveIdx(idx)}
                      className={`h-1 cursor-pointer rounded-[1px] transition-colors duration-150 ${
                        idx === activeIdx
                          ? "w-8 bg-[var(--hg-accent)]"
                          : "w-5 bg-white/20 hover:bg-white/40"
                      }`}
                    />
                  ))}
                </div>
              </div>

              <div className="flex min-h-0 min-w-0 flex-col justify-between px-5 py-4">
                <div className="flex items-center justify-between gap-3">
                  <h2 className="text-[16px] font-semibold tracking-tight text-foreground">
                    {copy.title}
                  </h2>
                  <button
                    type="button"
                    aria-label={copy.close}
                    title={copy.close}
                    className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-[2px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                    onClick={() => onCloseOnly?.()}
                  >
                    <X size={ICON_SIZE.md} strokeWidth={ICON_STROKE} className={ICON_CLS.md} />
                  </button>
                </div>

                <div className="my-3 min-h-0 flex-1 overflow-y-auto">
                  <div className="grid gap-1">
                    {TUTORIAL_STEP_IDS.map((id, idx) => (
                      <button
                        key={id}
                        type="button"
                        data-guide-step={id}
                        aria-pressed={id === stepId}
                        className={`flex min-h-8 items-center gap-3 rounded-[2px] border px-2.5 text-left text-[14px] font-medium transition-colors ${
                          id === stepId
                            ? "border-[var(--hg-accent)] bg-[var(--hg-accent)]/10"
                            : "border-transparent hover:bg-muted"
                        }`}
                        onClick={() => setActiveIdx(idx)}
                      >
                        <span className="font-mono text-[13px] text-[var(--hg-accent-text)]">0{idx + 1}</span>
                        {copy.steps[id].title}
                      </button>
                    ))}
                  </div>
                  <div className="mt-3 flex flex-col gap-3 border-t border-border pt-3 text-[14px] leading-snug">
                    <p>{activeStep.desc}</p>
                    {stepId === "connect" && (
                      <div className="flex flex-wrap items-center gap-1.5" data-guide-clients="true">
                        {RECOMMENDED_ACCESS_CLIENTS.map((client) => (
                          <span
                            key={client.id}
                            className="inline-flex items-center rounded-[2px] border border-border bg-muted/45 px-2 py-1"
                          >
                            <CallerSourceBadge caller={client.id} size={12} compact />
                          </span>
                        ))}
                      </div>
                    )}
                    {stepId === "domain" && (
                      <>
                        <dl className="grid grid-cols-[1fr_auto] gap-x-2 gap-y-1 text-[13px]">
                          {["Cloudflare", "Tailscale Funnel", "FRP"].map((name, i) => (
                            <React.Fragment key={name}>
                              <dt className="text-muted-foreground">{activeStep.keywords[i]}</dt>
                              <dd className="font-medium">{name}</dd>
                            </React.Fragment>
                          ))}
                        </dl>
                        <p className="text-[13px] text-muted-foreground">{activeStep.agentHint}</p>
                      </>
                    )}
                    <div className="flex flex-wrap gap-2">
                      {stepId === "domain" && (
                        <Button type="button" size="sm" variant="outline" data-guide-copy="true" onClick={async () => setCopied(Boolean(await onCopySetup()))}>
                          <Copy size={ICON_SIZE.sm} />
                          <span className="grid" aria-live="polite">
                            <span className={copied ? "invisible col-start-1 row-start-1" : "col-start-1 row-start-1"}>{activeStep.keywords[3]}</span>
                            {copied && <span className="col-start-1 row-start-1">{copiedLabel}</span>}
                          </span>
                        </Button>
                      )}
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        data-guide-action="primary"
                        onClick={() => onNavigate(needsConnect ? "connect" : stepId, "primary")}
                      >
                        {needsConnect ? copy.steps.connect.actionLabel : activeStep.actionLabel}
                        <ArrowUpRight size={ICON_SIZE.sm} />
                      </Button>
                      {stepId === "mobile" && (
                        <Button type="button" size="sm" variant="outline" data-guide-download="true" onClick={onDownload}>
                          <Download size={ICON_SIZE.sm} />{activeStep.download}
                        </Button>
                      )}
                      {activeStep.secondActionLabel && (
                        <Button type="button" size="sm" variant="outline" onClick={() => onNavigate(stepId, "secondary")}>
                          {activeStep.secondActionLabel}
                        </Button>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex shrink-0 items-center justify-between gap-1 border-t border-border/60 pt-3">
                  <div className="flex items-center gap-3">
                    <span className="font-mono text-[13px] text-muted-foreground tabular-nums">
                      {`0${activeIdx + 1} / 0${TUTORIAL_STEP_IDS.length}`}
                    </span>
                    {!isLastStep && copy.skipBtn && (
                      <button
                        type="button"
                        className="cursor-pointer text-[13px] text-muted-foreground transition-colors hover:text-foreground"
                        onClick={() => onAckAndClose?.()}
                      >
                        {copy.skipBtn}
                      </button>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={activeIdx === 0}
                      tabIndex={activeIdx === 0 ? -1 : 0}
                      aria-hidden={activeIdx === 0 ? true : undefined}
                      className={`min-w-[64px] justify-center px-2 ${activeIdx === 0 ? "invisible pointer-events-none" : ""}`}
                      onClick={() => setActiveIdx((i) => Math.max(0, i - 1))}
                    >
                      {copy.prevBtn}
                    </Button>
                    {isLastStep ? (
                      <Button
                        type="button"
                        size="sm"
                        className="hg-accent-btn w-[112px] justify-center px-1 border border-foreground/15 font-medium"
                        onClick={() => onAckAndClose?.()}
                      >
                        {copy.doneBtn}
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        size="sm"
                        className="hg-accent-btn w-[112px] justify-center px-1 border border-foreground/15 font-medium"
                        onClick={() =>
                          setActiveIdx((i) => Math.min(TUTORIAL_STEP_IDS.length - 1, i + 1))
                        }
                      >
                        {copy.nextBtn}
                      </Button>
                    )}
                  </div>
                </div>
              </div>
            </div>
      </div>
    </div>
  );
}

export function CopySecurityModal({ open, copy, isFixedEndpoint, onCloseOnly, onAckAndCopy }) {
  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onCloseOnly?.();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onCloseOnly]);

  if (!copy || !open) return null;
  return (
    <div
      className="hg-modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
      onClick={() => onCloseOnly?.()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={copy.ariaLabel}
        className="hg-modal-card w-full max-w-[436px] overflow-hidden rounded-[3px] border border-border bg-popover text-popover-foreground shadow-[0_18px_40px_-14px_rgba(0,0,0,0.62)]"
        onClick={(e) => e.stopPropagation()}
      >
            <span className="block h-[2px] w-full bg-[var(--hg-accent)]" />
            <div className="flex items-center justify-between gap-3 px-6 pt-5 pb-2">
              <div className="flex items-center gap-2">
                <Shield
                  size={ICON_SIZE.md}
                  strokeWidth={ICON_STROKE}
                  className={`${ICON_CLS.md} text-[var(--hg-accent-text)]`}
                />
                <h3 className="text-[15px] font-semibold tracking-tight text-foreground">
                  {copy.title}
                </h3>
              </div>
              <button
                type="button"
                aria-label={copy.close}
                title={copy.close}
                className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-[2px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                onClick={() => onCloseOnly?.()}
              >
                <X size={ICON_SIZE.md} strokeWidth={ICON_STROKE} className={ICON_CLS.md} />
              </button>
            </div>

            <p className="px-6 py-2 text-[13.5px] leading-[1.65] text-muted-foreground">
              {isFixedEndpoint ? copy.descFixed : copy.descTemp}
            </p>

            <div className="flex items-center justify-end px-6 pt-3 pb-5">
              <Button
                type="button"
                size="sm"
                className="hg-accent-btn min-w-[112px] border border-foreground/15 font-semibold"
                onClick={() => onAckAndCopy?.()}
              >
                {copy.confirmBtn}
              </Button>
            </div>
      </div>
    </div>
  );
}
