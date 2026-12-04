"use client";

import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import * as React from "react";
import { XIcon } from "lucide-react";
import { cn } from "@/lib/utils";

const Dialog = DialogPrimitive.Root;
const DialogClose = DialogPrimitive.Close;

const DialogBackdrop = React.forwardRef<
  HTMLDivElement,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Backdrop>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Backdrop
    ref={ref}
    className={cn("ui-overlay fixed inset-0 z-50 bg-black/65 backdrop-blur-md", className)}
    {...props}
  />
));
DialogBackdrop.displayName = "DialogBackdrop";

const DialogPopup = React.forwardRef<HTMLDivElement, React.ComponentPropsWithoutRef<typeof DialogPrimitive.Popup>>(
  ({ className, ...props }, ref) => (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Backdrop className="ui-overlay fixed inset-0 z-50 bg-black/65 backdrop-blur-md" />
      <DialogPrimitive.Popup
        ref={ref}
        className={cn(
          "ui-dialog-popup border-border/65 bg-card/95 fixed left-1/2 top-1/2 z-50 grid w-[calc(100%_-_2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 gap-4 rounded-2xl border p-5 shadow-[inset_0_1px_0_rgb(255_255_255/0.04),0_30px_90px_rgb(0_0_0/0.48)] backdrop-blur-xl sm:p-6",
          className,
        )}
        {...props}
      />
    </DialogPrimitive.Portal>
  ),
);
DialogPopup.displayName = "DialogPopup";

const DialogTitle = React.forwardRef<HTMLHeadingElement, React.ComponentPropsWithoutRef<typeof DialogPrimitive.Title>>(
  ({ className, ...props }, ref) => (
    <DialogPrimitive.Title
      ref={ref}
      className={cn("text-lg font-semibold leading-none tracking-[-0.03em]", className)}
      {...props}
    />
  ),
);
DialogTitle.displayName = "DialogTitle";

const DialogDescription = React.forwardRef<
  HTMLParagraphElement,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Description>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Description
    ref={ref}
    className={cn("text-muted-foreground text-sm leading-relaxed", className)}
    {...props}
  />
));
DialogDescription.displayName = "DialogDescription";

const DialogCloseButton = React.forwardRef<HTMLButtonElement, React.ComponentPropsWithoutRef<"button">>(
  ({ className, ...props }, ref) => (
    <DialogPrimitive.Close
      ref={ref}
      className={cn(
        "text-muted-foreground absolute right-4 top-4 grid size-8 place-items-center rounded-lg border border-transparent transition-[color,background-color,border-color,transform] hover:border-border/55 hover:bg-white/[0.045] hover:text-foreground active:scale-95 focus:outline-none focus:ring-2 focus:ring-ring/30 disabled:pointer-events-none",
        className,
      )}
      {...props}
    >
      <XIcon className="size-4" />
      <span className="sr-only">Close</span>
    </DialogPrimitive.Close>
  ),
);
DialogCloseButton.displayName = "DialogCloseButton";

export {
  Dialog,
  DialogClose,
  DialogCloseButton,
  DialogDescription,
  DialogPopup,
  DialogTitle,
  };
