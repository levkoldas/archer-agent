"use client";

import { Tooltip as TooltipPrimitive } from "@base-ui/react/tooltip";
import * as React from "react";
import { cn } from "@/lib/utils";

const TooltipProvider = TooltipPrimitive.Provider;
const Tooltip = TooltipPrimitive.Root;
const TooltipTrigger = TooltipPrimitive.Trigger;

const TooltipContent = React.forwardRef<HTMLDivElement, React.ComponentPropsWithoutRef<typeof TooltipPrimitive.Popup>>(
  ({ className, ...props }, ref) => (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Positioner sideOffset={7} className="z-50 outline-none">
        <TooltipPrimitive.Popup
          ref={ref}
          className={cn(
            "ui-popup border-border/60 bg-popover/95 text-popover-foreground overflow-hidden rounded-lg border px-2.5 py-1.5 text-xs font-medium shadow-[0_10px_30px_rgb(0_0_0/0.32)] backdrop-blur-lg",
            className,
          )}
          {...props}
        />
      </TooltipPrimitive.Positioner>
    </TooltipPrimitive.Portal>
  ),
);
TooltipContent.displayName = "TooltipContent";

export { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger };
