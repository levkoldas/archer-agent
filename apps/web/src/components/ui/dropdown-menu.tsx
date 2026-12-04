"use client";

import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import * as React from "react";
import { cn } from "@/lib/utils";

const DropdownMenu = MenuPrimitive.Root;
const DropdownMenuTrigger = MenuPrimitive.Trigger;

const DropdownMenuContent = React.forwardRef<
  HTMLDivElement,
  React.ComponentPropsWithoutRef<typeof MenuPrimitive.Portal> & { align?: "start" | "end" }
>(({ className, align = "start", ...props }, ref) => (
  <MenuPrimitive.Portal>
    <MenuPrimitive.Positioner align={align} sideOffset={8} className="z-50 outline-none">
      <MenuPrimitive.Popup
        ref={ref}
        className={cn(
          "ui-popup border-border/65 bg-popover/95 text-popover-foreground z-50 min-w-[10rem] overflow-hidden rounded-xl border p-1.5 shadow-[inset_0_1px_0_rgb(255_255_255/0.04),0_18px_55px_rgb(0_0_0/0.36)] backdrop-blur-xl",
          className,
        )}
        {...props}
      />
    </MenuPrimitive.Positioner>
  </MenuPrimitive.Portal>
));
DropdownMenuContent.displayName = "DropdownMenuContent";

const DropdownMenuItem = React.forwardRef<
  HTMLDivElement,
  React.ComponentPropsWithoutRef<typeof MenuPrimitive.Item> & { inset?: boolean }
>(({ className, inset, ...props }, ref) => (
  <MenuPrimitive.Item
    ref={ref}
    className={cn(
      "focus:bg-white/[0.055] focus:text-foreground relative flex cursor-default select-none items-center gap-2 rounded-lg px-2.5 py-2 text-sm outline-none transition-colors data-[disabled]:pointer-events-none data-[disabled]:opacity-45",
      inset && "pl-8",
      className,
    )}
    {...props}
  />
));
DropdownMenuItem.displayName = "DropdownMenuItem";

const DropdownMenuSeparator = React.forwardRef<
  HTMLDivElement,
  React.ComponentPropsWithoutRef<typeof MenuPrimitive.Separator>
>(({ className, ...props }, ref) => (
  <MenuPrimitive.Separator ref={ref} className={cn("bg-border/55 -mx-1 my-1.5 h-px", className)} {...props} />
));
DropdownMenuSeparator.displayName = "DropdownMenuSeparator";

export { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger };
