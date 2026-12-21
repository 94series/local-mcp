import React, { useEffect } from "react";
import { cn } from "@/lib/utils";
import { ensureEngineIconSprite } from "../../../src/ui/public/engine-icons.js";
import { getCallerIconRenderSpec, parseCallerSource } from "../../../src/ui/public/caller-source.js";

export function CallerSourceIcon({ source, caller, size = 13, className = "" }) {
  useEffect(() => {
    ensureEngineIconSprite();
  }, []);
  const info = source && typeof source === "object" && "iconKind" in source
    ? source
    : parseCallerSource(caller ?? source);
  const spec = getCallerIconRenderSpec(info);
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center justify-center leading-none",
        spec.isMuted ? "text-muted-foreground/70" : "text-foreground",
        className
      )}
      style={{ width: size, height: size }}
      data-caller-icon={spec.id}
      aria-hidden="true"
    >
      {spec.kind === "sprite" ? (
        <svg
          viewBox={spec.viewBox}
          width={size}
          height={size}
          focusable="false"
          aria-hidden="true"
          className="block h-full w-full shrink-0"
        >
          <use href={spec.href} />
        </svg>
      ) : (
        <svg
          viewBox={spec.viewBox}
          width={size}
          height={size}
          focusable="false"
          aria-hidden="true"
          className="block h-full w-full shrink-0"
          dangerouslySetInnerHTML={{ __html: spec.body }}
        />
      )}
    </span>
  );
}

export function CallerSourceBadge({
  source,
  caller,
  logsCopy,
  size = 13,
  compact = false,
  className = "",
}) {
  const info = source && typeof source === "object" && "iconKind" in source
    ? source
    : parseCallerSource(caller ?? source, logsCopy);
  const tooltip = info.title || info.label;
  return (
    <span
      className={cn(
        "inline-flex min-w-0 items-center gap-1.5 font-sans leading-none",
        info.isMuted ? "text-muted-foreground/75" : "text-foreground/90",
        compact ? "text-[13px]" : "text-[13px]",
        className
      )}
      title={tooltip}
      aria-label={tooltip}
      data-caller-source={info.key}
    >
      <CallerSourceIcon source={info} size={size} />
      <span className="truncate">{info.label}</span>
    </span>
  );
}
