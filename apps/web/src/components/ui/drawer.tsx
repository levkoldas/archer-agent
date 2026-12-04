"use client";

import { Drawer as DrawerPrimitive } from "@base-ui/react/drawer";
import * as React from "react";
import { XIcon } from "lucide-react";
import { cn } from "@/lib/utils";

const Drawer = DrawerPrimitive.Root;

const DrawerOverlay = React.forwardRef<HTMLDivElement, React.ComponentPropsWithoutRef<typeof DrawerPrimitive.Backdrop>>(
  ({ className, ...props }, ref) => (
    <DrawerPrimitive.Backdrop
      ref={ref}
      className={cn("ui-overlay fixed inset-0 z-50 bg-black/65 backdrop-blur-md", className)}
      {...props}
    />
  ),
);
DrawerOverlay.displayName = "DrawerOverlay";

const DrawerContent = React.forwardRef<HTMLDivElement, React.ComponentPropsWithoutRef<typeof DrawerPrimitive.Popup>>(
  ({ className, ...props }, ref) => (
    <DrawerPrimitive.Portal>
      <DrawerPrimitive.Backdrop className="ui-overlay fixed inset-0 z-50 bg-black/65 backdrop-blur-md" />
      <DrawerPrimitive.Popup
        ref={ref}
        className={cn(
          "border-border/65 bg-card/95 fixed inset-x-0 bottom-0 z-50 mt-24 flex max-h-[92vh] flex-col rounded-t-2xl border shadow-[inset_0_1px_0_rgb(255_255_255/0.04),0_-20px_70px_rgb(0_0_0/0.38)] backdrop-blur-xl transition-[opacity,transform] duration-200 ease-out data-[starting-style]:translate-y-4 data-[starting-style]:opacity-0 data-[ending-style]:translate-y-4 data-[ending-style]:opacity-0",
          className,
        )}
        {...props}
      />
    </DrawerPrimitive.Portal>
  ),
);
DrawerContent.displayName = "DrawerContent";

const DrawerHeader = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
  ({ className, ...props }, ref) => (
    <div ref={ref} className={cn("grid gap-1.5 p-5 text-left sm:p-6 sm:text-left", className)} {...props} />
  ),
);
DrawerHeader.displayName = "DrawerHeader";

const DrawerTitle = React.forwardRef<HTMLHeadingElement, React.ComponentPropsWithoutRef<typeof DrawerPrimitive.Title>>(
  ({ className, ...props }, ref) => (
    <DrawerPrimitive.Title
      ref={ref}
      className={cn("text-lg font-semibold leading-none tracking-[-0.03em]", className)}
      {...props}
    />
  ),
);
DrawerTitle.displayName = "DrawerTitle";

const DrawerDescription = React.forwardRef<
  HTMLParagraphElement,
  React.ComponentPropsWithoutRef<typeof DrawerPrimitive.Description>
>(({ className, ...props }, ref) => (
  <DrawerPrimitive.Description
    ref={ref}
    className={cn("text-muted-foreground text-sm leading-relaxed", className)}
    {...props}
  />
));
DrawerDescription.displayName = "DrawerDescription";

const DrawerCloseButton = React.forwardRef<HTMLButtonElement, React.ComponentPropsWithoutRef<"button">>(
  ({ className, ...props }, ref) => (
    <DrawerPrimitive.Close
      ref={ref}
      className={cn(
        "text-muted-foreground absolute right-4 top-4 grid size-8 place-items-center rounded-lg border border-transparent transition-[color,background-color,border-color,transform] hover:border-border/55 hover:bg-white/[0.045] hover:text-foreground active:scale-95 focus:outline-none focus:ring-2 focus:ring-ring/30 disabled:pointer-events-none",
        className,
      )}
      {...props}
    >
      <XIcon className="size-4" />
      <span className="sr-only">Close</span>
    </DrawerPrimitive.Close>
  ),
);
DrawerCloseButton.displayName = "DrawerCloseButton";

const DrawerFooter = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
  ({ className, ...props }, ref) => (
    <div ref={ref} className={cn("mt-auto flex flex-col gap-2 p-5 sm:p-6", className)} {...props} />
  ),
);
DrawerFooter.displayName = "DrawerFooter";

export {
  Drawer,
  DrawerCloseButton,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
  };
