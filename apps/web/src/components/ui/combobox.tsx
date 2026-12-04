"use client";

import { Combobox as ComboboxPrimitive } from "@base-ui/react/combobox";
import * as React from "react";
import { CheckIcon, ChevronsUpDownIcon } from "lucide-react";
import { cn } from "@/lib/utils";

const Combobox = ComboboxPrimitive.Root;

const ComboboxInput = React.forwardRef<
  HTMLInputElement,
  React.ComponentPropsWithoutRef<typeof ComboboxPrimitive.Input>
>(({ className, ...props }, ref) => (
  <ComboboxPrimitive.Input
    ref={ref}
    className={cn(
      "border-border/65 bg-card/55 placeholder:text-muted-foreground/80 flex h-10 w-full rounded-xl border px-3.5 py-2 text-sm shadow-[inset_0_1px_0_rgb(255_255_255/0.025),0_1px_2px_rgb(0_0_0/0.16)] transition-[border-color,background-color,box-shadow] focus-visible:border-primary/40 focus-visible:bg-card/75 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-primary/8 disabled:cursor-not-allowed disabled:opacity-50",
      className,
    )}
    {...props}
  />
));
ComboboxInput.displayName = "ComboboxInput";

const ComboboxTrigger = React.forwardRef<
  HTMLButtonElement,
  React.ComponentPropsWithoutRef<typeof ComboboxPrimitive.Trigger>
>(({ className, children, ...props }, ref) => (
  <ComboboxPrimitive.Trigger
    ref={ref}
    className={cn(
      "border-border/65 bg-card/55 focus:ring-primary/8 flex h-10 w-full items-center justify-between whitespace-nowrap rounded-xl border px-3.5 py-2 text-sm shadow-[inset_0_1px_0_rgb(255_255_255/0.025),0_1px_2px_rgb(0_0_0/0.16)] transition-[border-color,background-color,box-shadow] focus:border-primary/40 focus:bg-card/75 focus:outline-none focus:ring-[3px] disabled:cursor-not-allowed disabled:opacity-50",
      className,
    )}
    {...props}
  >
    {children}
    <ChevronsUpDownIcon className="text-muted-foreground size-4" />
  </ComboboxPrimitive.Trigger>
));
ComboboxTrigger.displayName = "ComboboxTrigger";

const ComboboxValue = (props: React.ComponentPropsWithoutRef<typeof ComboboxPrimitive.Value>) => (
  <ComboboxPrimitive.Value {...props} />
);
ComboboxValue.displayName = "ComboboxValue";

const ComboboxContent = React.forwardRef<
  HTMLDivElement,
  React.ComponentPropsWithoutRef<typeof ComboboxPrimitive.Portal>
>(({ className, ...props }, ref) => (
  <ComboboxPrimitive.Portal>
    <ComboboxPrimitive.Positioner sideOffset={8} className="z-50 outline-none">
      <ComboboxPrimitive.Popup
        ref={ref}
        className={cn(
          "ui-popup border-border/65 bg-popover/95 text-popover-foreground relative z-50 max-h-[min(18rem,var(--available-height))] min-w-[var(--anchor-width)] overflow-y-auto rounded-xl border p-1.5 shadow-[inset_0_1px_0_rgb(255_255_255/0.04),0_18px_55px_rgb(0_0_0/0.36)] backdrop-blur-xl",
          className,
        )}
        {...props}
      />
    </ComboboxPrimitive.Positioner>
  </ComboboxPrimitive.Portal>
));
ComboboxContent.displayName = "ComboboxContent";

const ComboboxItem = React.forwardRef<HTMLDivElement, React.ComponentPropsWithoutRef<typeof ComboboxPrimitive.Item>>(
  ({ className, children, ...props }, ref) => (
    <ComboboxPrimitive.Item
      ref={ref}
      className={cn(
        "focus:bg-white/[0.055] focus:text-foreground data-[selected]:bg-primary/8 data-[selected]:text-foreground relative flex w-full cursor-default select-none items-center rounded-lg py-2 pl-2.5 pr-8 text-sm outline-none transition-colors data-[disabled]:pointer-events-none data-[disabled]:opacity-45",
        className,
      )}
      {...props}
    >
      <span className="absolute right-2.5 flex size-3.5 items-center justify-center">
        <ComboboxPrimitive.ItemIndicator>
          <CheckIcon className="text-primary size-4" />
        </ComboboxPrimitive.ItemIndicator>
      </span>
      {children}
    </ComboboxPrimitive.Item>
  ),
);
ComboboxItem.displayName = "ComboboxItem";

export { Combobox, ComboboxContent, ComboboxInput, ComboboxItem, ComboboxTrigger, ComboboxValue };
