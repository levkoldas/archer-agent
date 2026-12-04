"use client";

import { Switch as SwitchPrimitive } from "@base-ui/react/switch";
import * as React from "react";
import { cn } from "@/lib/utils";

const Switch = React.forwardRef<HTMLButtonElement, React.ComponentPropsWithoutRef<typeof SwitchPrimitive.Root>>(
  ({ className, ...props }, ref) => (
    <SwitchPrimitive.Root
      ref={ref}
      className={cn(
        "focus-visible:ring-primary/15 data-[checked]:border-primary/45 data-[checked]:bg-primary/90 peer inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border border-border/65 bg-secondary shadow-[inset_0_1px_2px_rgb(0_0_0/0.18),0_1px_0_rgb(255_255_255/0.035)] transition-[background-color,border-color,box-shadow] focus-visible:outline-none focus-visible:ring-[3px] disabled:cursor-not-allowed disabled:opacity-45",
        className,
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        className={cn(
          "bg-foreground pointer-events-none block size-5 rounded-full shadow-[0_2px_8px_rgb(0_0_0/0.34)] ring-0 transition-transform duration-200 ease-out data-[checked]:translate-x-5 data-[unchecked]:translate-x-0",
        )}
      />
    </SwitchPrimitive.Root>
  ),
);
Switch.displayName = "Switch";

export { Switch };
