import * as React from "react";
import { cn } from "@/lib/utils";

const Textarea = React.forwardRef<HTMLTextAreaElement, React.ComponentProps<"textarea">>(
  ({ className, ...props }, ref) => (
    <textarea
      className={cn(
        "border-border/65 bg-card/55 placeholder:text-muted-foreground/80 flex min-h-[88px] w-full rounded-xl border px-3.5 py-2.5 text-sm leading-relaxed shadow-[inset_0_1px_0_rgb(255_255_255/0.025),0_1px_2px_rgb(0_0_0/0.16)] transition-[border-color,background-color,box-shadow] focus-visible:border-primary/40 focus-visible:bg-card/75 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-primary/8 disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
      ref={ref}
      {...props}
    />
  ),
);
Textarea.displayName = "Textarea";

export { Textarea };
