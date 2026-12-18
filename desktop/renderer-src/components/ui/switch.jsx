import * as React from "react";
import { Switch as SwitchPrimitive } from "radix-ui";
import { cn } from "@/lib/utils";

function Switch({ className, size = "default", ...props }) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      data-size={size}
      className={cn(
        "peer group/switch relative inline-flex shrink-0 cursor-pointer items-center rounded-[3px] border border-border transition-colors duration-120 outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 data-[size=default]:h-[22px] data-[size=default]:w-[40px] data-[size=sm]:h-4 data-[size=sm]:w-7 data-[state=checked]:border-foreground data-[state=checked]:bg-foreground data-[state=unchecked]:bg-muted dark:data-[state=checked]:border-[var(--hg-accent)]/70 dark:data-[state=checked]:bg-[var(--hg-accent)]/22 dark:data-[state=unchecked]:bg-[#1f1d19]",
        className
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className="pointer-events-none block rounded-[2px] bg-muted-foreground transition-transform duration-120 group-data-[size=default]/switch:h-[16px] group-data-[size=default]/switch:w-[16px] group-data-[size=sm]/switch:size-3 group-data-[size=default]/switch:data-[state=checked]:translate-x-[20px] group-data-[size=sm]/switch:data-[state=checked]:translate-x-[13px] data-[state=unchecked]:translate-x-[2px] data-[state=checked]:bg-[var(--hg-accent)]"
      />
    </SwitchPrimitive.Root>
  );
}

export { Switch };
