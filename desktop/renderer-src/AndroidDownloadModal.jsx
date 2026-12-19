import React, { useEffect, useMemo, useState } from "react";
import { ArrowLeft, Copy, X } from "lucide-react";
import { androidDownloadOptions } from "../../src/ui/public/mobile-nav-helpers.js";
import { renderQrSvg } from "../../src/ui/qr.js";
import { Button } from "@/components/ui/button";

export function AndroidDownloadModal({ ui, locale, version, channel, api, onClose, onCopy, backLabel }) {
  const copy = ui.desktop.quickGuide.steps.mobile;
  const { sources, preview } = useMemo(() => androidDownloadOptions(locale, version, channel), [locale, version, channel]);
  const [manual, setManual] = useState("");
  const [healthy, setHealthy] = useState("");
  const active = sources.find((s) => s.id === (manual || healthy)) || sources[0];
  const qr = useMemo(() => "data:image/svg+xml;utf8," + encodeURIComponent(renderQrSvg(active.url, { margin: 4, size: 208 })), [active.url]);

  useEffect(() => {
    if (manual) return;
    let cancelled = false;
    async function probe() {
      for (const source of sources) {
        if (source.id === "github") break;
        const result = await api.invoke("probeAndroidMirror", { id: source.id, preview }).catch(() => null);
        if (cancelled || result == null) return;
        if (result.ok) {
          setHealthy(source.id);
          return;
        }
      }
      if (!cancelled) setHealthy("github");
    }
    void probe();
    return () => { cancelled = true; };
  }, [api, sources, preview, manual]);

  useEffect(() => {
    const escape = (event) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [onClose]);

  return (
    <div className="hg-modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={copy.download} data-android-download="true"
        className="hg-modal-card max-h-full w-full max-w-[584px] overflow-y-auto rounded-[3px] border border-border bg-popover text-popover-foreground"
        onClick={(event) => event.stopPropagation()}>
        <div className="hg-hatch flex items-center justify-between gap-2 border-b border-border px-5 py-3">
          <h2 className="text-[16px] font-semibold">{copy.download}</h2>
          <button type="button" autoFocus aria-label={ui.remoteModal.close} className="inline-flex size-8 items-center justify-center hover:bg-muted" onClick={onClose}><X size={18} /></button>
        </div>
        <div className="flex items-center gap-5 p-5">
          <img className="size-[208px] shrink-0" src={qr} alt={copy.download} draggable={false} />
          <div className="flex min-w-0 flex-col gap-3 text-[14px]">
            <strong>APK · {preview ? ui.desktop.about.channelPreview : ui.desktop.about.channelStable}</strong>
            <p>{copy.installHint}</p>
            <div className="flex flex-wrap gap-1" role="group" aria-label={copy.source}>
              {sources.map(({ id }) => (
                <Button key={id} type="button" size="xs" aria-pressed={id === active.id} data-apk-source={id}
                  variant={id === active.id ? "default" : "outline"} onClick={() => setManual(id)}>
                  {id === "github" ? "GitHub" : ui.remoteModal.androidSources[id]}
                </Button>
              ))}
            </div>
            <span className="truncate font-mono text-[13px] text-muted-foreground" title={active.url}>{new URL(active.url).hostname}</span>
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-5 py-3">
          <Button type="button" variant="outline" size="sm" onClick={onClose}><ArrowLeft size={16} />{backLabel}</Button>
          <Button type="button" className="hg-accent-btn" size="sm" onClick={() => onCopy(active.url)}><Copy size={16} />{copy.copyLink}</Button>
        </div>
      </div>
    </div>
  );
}
