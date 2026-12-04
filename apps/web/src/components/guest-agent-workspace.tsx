"use client";

import { AgentChat } from "./agent-chat";

export function GuestAgentWorkspace({
  initialPrompt,
  resetToken,
}: {
  initialPrompt?: string;
  resetToken?: string;
}) {
  const conversationId = `guest-${resetToken ?? "new"}`;

  return (
    <div className="agent-workspace guest-agent-workspace">
      <div className="agent-chat-column">
        <AgentChat
          key={conversationId}
          conversationId={conversationId}
          initialMessages={[]}
          mode="guest"
          {...(initialPrompt ? { initialPrompt } : {})}
        />
      </div>
    </div>
  );
}
