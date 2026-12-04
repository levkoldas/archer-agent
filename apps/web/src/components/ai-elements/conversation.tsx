// Adapted for Archer Agent from Vercel AI Elements (Apache-2.0).
"use client";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { ArrowDownIcon } from "lucide-react";
import type { ComponentProps } from "react";
import { StickToBottom, useStickToBottomContext } from "use-stick-to-bottom";

type ConversationProps = ComponentProps<typeof StickToBottom>;

export const Conversation = ({ className, ...props }: ConversationProps) => (
  <StickToBottom
    className={cn("relative flex-1 overflow-y-hidden", className)}
    initial="smooth"
    // Instant resize during streaming: the smooth spring animates a rAF
    // scroll loop on every chunk and never settles while tokens arrive faster
    // than the animation duration, forcing layout reads/writes per frame.
    resize="instant"
    role="log"
    {...props}
  />
);

type ConversationContentProps = ComponentProps<typeof StickToBottom.Content>;

export const ConversationContent = ({ className, ...props }: ConversationContentProps) => (
  <StickToBottom.Content className={cn("flex flex-col gap-3 p-4", className)} {...props} />
);

type ConversationScrollButtonProps = ComponentProps<typeof Button>;

export const ConversationScrollButton = ({ className, ...props }: ConversationScrollButtonProps) => {
  const { isAtBottom, scrollToBottom } = useStickToBottomContext();

  return (
    !isAtBottom && (
      <Button
        className={cn(
          "absolute bottom-4 left-1/2 -translate-x-1/2 rounded-full border-border/65 bg-card/90 text-muted-foreground shadow-[0_10px_34px_rgb(0_0_0/0.28)] backdrop-blur-xl hover:bg-card hover:text-foreground",
          className,
        )}
        onClick={() => void scrollToBottom()}
        size="icon"
        type="button"
        variant="outline"
        {...props}
      >
        <ArrowDownIcon className="size-4" />
      </Button>
    )
  );
};
