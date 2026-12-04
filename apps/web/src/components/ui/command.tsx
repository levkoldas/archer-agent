"use client";

import * as React from "react";
import { SearchIcon } from "lucide-react";
import { Dialog, DialogPopup } from "@/components/ui/dialog";
import {
  Combobox,
  ComboboxContent,
  ComboboxInput,
  ComboboxItem,
  ComboboxTrigger,
  ComboboxValue,
} from "@/components/ui/combobox";
import { cn } from "@/lib/utils";

/**
 * Command palette primitive: a keyboard-searchable list inside a dialog
 * (§17.5). Built on Base UI Combobox + Dialog rather than a second
 * implementation of the same control.
 */
const Command = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
  ({ className, ...props }, ref) => (
    <div ref={ref} className={cn("flex h-full w-full flex-col overflow-hidden rounded-[inherit]", className)} {...props} />
  ),
);
Command.displayName = "Command";

const CommandInput = React.forwardRef<
  React.ComponentRef<typeof ComboboxInput>,
  React.ComponentPropsWithoutRef<typeof ComboboxInput>
>(({ className, ...props }, ref) => (
  <div className="border-border/55 flex items-center border-b px-3.5">
    <SearchIcon className="text-muted-foreground mr-2 size-4 shrink-0" />
    <ComboboxInput ref={ref} className={cn("h-12 rounded-none border-0 bg-transparent px-0 shadow-none focus-visible:bg-transparent focus-visible:ring-0", className)} {...props} />
  </div>
));
CommandInput.displayName = "CommandInput";

const CommandList = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
  ({ className, ...props }, ref) => (
    <div ref={ref} className={cn("max-h-[320px] overflow-y-auto overflow-x-hidden p-1", className)} {...props} />
  ),
);
CommandList.displayName = "CommandList";

const CommandEmpty = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
  ({ className, ...props }, ref) => (
    <div ref={ref} className={cn("text-muted-foreground py-8 text-center text-sm", className)} {...props} />
  ),
);
CommandEmpty.displayName = "CommandEmpty";

const CommandGroup = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
  ({ className, ...props }, ref) => (
    <div ref={ref} className={cn("text-foreground overflow-hidden p-0.5", className)} {...props} />
  ),
);
CommandGroup.displayName = "CommandGroup";

const CommandItem = React.forwardRef<
  React.ComponentRef<typeof ComboboxItem>,
  React.ComponentPropsWithoutRef<typeof ComboboxItem>
>(({ className, ...props }, ref) => <ComboboxItem ref={ref} className={cn("gap-2", className)} {...props} />);
CommandItem.displayName = "CommandItem";

export {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandList,
  Combobox,
  ComboboxContent,
  ComboboxInput,
  ComboboxItem,
  ComboboxTrigger,
  ComboboxValue,
  Dialog,
  DialogPopup,
};
