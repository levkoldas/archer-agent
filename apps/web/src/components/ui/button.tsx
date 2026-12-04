import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-full border border-transparent text-sm font-medium tracking-[-0.011em] transition-[color,background-color,box-shadow] duration-150 ease-out focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-white/15 disabled:pointer-events-none disabled:opacity-45 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default: "bg-[#ededed] text-[#0a0a0a] hover:bg-white",
        destructive: "bg-destructive text-destructive-foreground hover:brightness-110",
        outline: "border-[#2e2e2e] bg-[#0a0a0a] text-foreground hover:border-[#444] hover:bg-[#111]",
        secondary: "border-[#2e2e2e] bg-[#0a0a0a] text-secondary-foreground hover:bg-[#111]",
        ghost: "text-[#888] hover:bg-[#111] hover:text-[#ededed]",
        link: "h-auto rounded-md p-0 text-[#ededed] shadow-none underline-offset-4 hover:underline",
      },
      size: {
        default: "h-9 px-3.5",
        sm: "h-8 px-3 text-xs",
        lg: "h-10 px-4 text-sm",
        icon: "size-9 p-0",
        "icon-sm": "size-8 p-0",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, type = "button", ...props }, ref) => (
    <button className={cn(buttonVariants({ variant, size, className }))} ref={ref} type={type} {...props} />
  ),
);
Button.displayName = "Button";

export { Button, buttonVariants };
