import * as React from "react";
import { cn } from "@/lib/utils";

const Input = React.forwardRef<HTMLInputElement, React.ComponentProps<"input">>(
  ({ className, type, ...props }, ref) => (
    <input
      type={type}
      className={cn(
        "border-border/65 bg-card/55 placeholder:text-muted-foreground/80 flex h-10 w-full rounded-xl border px-3.5 py-2 text-sm shadow-[inset_0_1px_0_rgb(255_255_255/0.025),0_1px_2px_rgb(0_0_0/0.16)] transition-[border-color,background-color,box-shadow] focus-visible:border-primary/40 focus-visible:bg-card/75 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-primary/8 disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
      ref={ref}
      {...props}
    />
  ),
);
Input.displayName = "Input";

export { Input };
