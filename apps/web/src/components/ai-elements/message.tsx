// Adapted for Archer Agent from Vercel AI Elements (Apache-2.0).
"use client";

import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { UIMessage } from "ai";
import type { ComponentProps, HTMLAttributes } from "react";
import { Streamdown } from "streamdown";

type MessageProps = HTMLAttributes<HTMLDivElement> & {
  from: UIMessage["role"];
};

export const Message = ({ className, from, ...props }: MessageProps) => (
  <div
    className={cn("chat-row group", from === "user" ? "is-user" : "is-assistant", className)}
    {...props}
  />
);

type MessageContentProps = HTMLAttributes<HTMLDivElement>;

export const MessageContent = ({ children, className, ...props }: MessageContentProps) => (
  <div className={cn("message-content chat-bubble", className)} {...props}>
    {children}
  </div>
);

type MessageActionsProps = ComponentProps<"div">;

export const MessageActions = ({ className, children, ...props }: MessageActionsProps) => (
  <div
    className={cn(
      "flex items-center gap-1 opacity-70 transition-opacity duration-200 group-hover:opacity-100 group-focus-within:opacity-100",
      className,
    )}
    {...props}
  >
    {children}
  </div>
);

type MessageActionProps = ComponentProps<typeof Button> & {
  tooltip?: string;
  label?: string;
};

export const MessageAction = ({
  tooltip,
  children,
  label,
  variant = "ghost",
  size = "icon-sm",
  ...props
}: MessageActionProps) => {
  const button = (
    <Button size={size} type="button" variant={variant} {...props}>
      {children}
      <span className="sr-only">{label || tooltip}</span>
    </Button>
  );

  if (tooltip) {
    return (
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger render={button} />
          <TooltipContent>
            <p>{tooltip}</p>
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
    );
  }

  return button;
};

type MessageResponseProps = ComponentProps<typeof Streamdown>;

// Module-scope stable reference: Streamdown is memoized on `plugins` identity,
// so a per-render object literal would defeat the memo and re-parse every
// message's markdown on each streamed chunk.
const STREAMDOWN_EMPTY_PLUGINS = {};

export const MessageResponse = ({ className, ...props }: MessageResponseProps) => (
  <Streamdown
    className={cn("message-response size-full [&>*:first-child]:mt-0 [&>*:last-child]:mb-0", className)}
    plugins={STREAMDOWN_EMPTY_PLUGINS}
    {...props}
  />
);

MessageResponse.displayName = "MessageResponse";
