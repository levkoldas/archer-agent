import { z } from "zod";
import { tokenAnalysisServices } from "@robinhood-agent/chain-service";
import { Suspense } from "react";
import { dehydrate, HydrationBoundary, QueryClient } from "@tanstack/react-query";
import { redirect } from "next/navigation";
import { listConversations } from "@robinhood-agent/conversations";
import { AgentWorkspace } from "@/components/agent-workspace";
import { GuestAgentWorkspace } from "@/components/guest-agent-workspace";
import { getPageSession, sanitizePageReturnTo } from "@/lib/page-session";
import { sessionNeedsSecondFactor } from "@/lib/session";
import { createQueryKeys } from "@/lib/query-keys";
import { getUserQueryScope } from "@/lib/page-query-scope";

export default async function AgentPage({
  searchParams,
}: {
  searchParams: Promise<{ prompt?: string; conversation?: string; new?: string; analysis?: string; revision?: string }>;
}) {
  const params = await searchParams;
  const prompt = typeof params.prompt === "string" && params.prompt.trim() ? params.prompt.trim() : undefined;
  const conversation =
    typeof params.conversation === "string" && params.conversation.trim() ? params.conversation.trim() : undefined;
  const resetToken = typeof params.new === "string" && params.new.trim() ? params.new.trim() : undefined;
  const session = await getPageSession();

  if (!session?.user) {
    const guestToken = resetToken ?? "initial";
    return (
      <GuestAgentWorkspace
        key={`${guestToken}:${prompt ?? ""}`}
        resetToken={guestToken}
        {...(prompt ? { initialPrompt: prompt } : {})}
      />
    );
  }

  if (sessionNeedsSecondFactor(session)) {
    const targetParams = new URLSearchParams();
    if (prompt) targetParams.set("prompt", prompt);
    if (conversation) targetParams.set("conversation", conversation);
    if (resetToken) targetParams.set("new", resetToken);
    if (params.analysis) targetParams.set("analysis", params.analysis);
    if (params.revision) targetParams.set("revision", params.revision);
    const target = sanitizePageReturnTo(`/agent${targetParams.size > 0 ? `?${targetParams.toString()}` : ""}`);
    redirect(`/two-factor?next=${encodeURIComponent(target)}`);
  }

  const reference = z.object({ analysisId: z.string().uuid(), revision: z.coerce.number().int().positive() }).safeParse({ analysisId: params.analysis, revision: params.revision });
  const report = reference.success ? await tokenAnalysisServices().reads.summary(session.user.id, reference.data.analysisId, reference.data.revision) : null;
  const analysisReference = report?.revision ? { analysisId: report.analysisId, revision: report.revision } : undefined;
  const initialDraft = report ? `Explain the findings and coverage gaps in token analysis ${report.analysisId}, revision ${report.revision}, for contract ${report.target.address} on Robinhood Chain 4663. Cite the saved evidence and distinguish token market prices from issuer reference values.` : undefined;
  const workspaceKey = `${resetToken ? `new:${resetToken}` : (conversation ?? "latest")}:${prompt ?? ""}`;
  return (
    // The shell streams immediately; the conversation-list prefetch runs in a
    // suspended server component so navigation is never blocked by it.
    <Suspense fallback={<AgentWorkspaceSkeleton />}>
      <AgentWorkspaceContent
        key={workspaceKey}
        prompt={report ? undefined : prompt}
        initialDraft={initialDraft}
        analysisReference={analysisReference}
        conversation={conversation}
        resetToken={resetToken}
        userId={session.user.id}
      />
    </Suspense>
  );
}

async function AgentWorkspaceContent({
  prompt,
  initialDraft,
  analysisReference,
  conversation,
  resetToken,
  userId,
}: {
  prompt: string | undefined;
  initialDraft: string | undefined;
  analysisReference: { analysisId: string; revision: number } | undefined;
  conversation: string | undefined;
  resetToken: string | undefined;
  userId: string;
}) {
  const queryKeys = createQueryKeys(await getUserQueryScope(userId));
  const queryClient = new QueryClient();
  try {
    await queryClient.prefetchQuery({
      queryKey: queryKeys.conversationsSearch(""),
      queryFn: async () => ({ conversations: await listConversations(userId) }),
      staleTime: 15_000,
    });
  } catch {
    // The client query owns the visible fallback if prefetching is unavailable.
  }

  return (
    <HydrationBoundary state={dehydrate(queryClient)}>
      <AgentWorkspace
        {...(prompt ? { initialPrompt: prompt } : {})}
        {...(initialDraft ? { initialDraft } : {})}
        {...(analysisReference ? { analysisReference } : {})}
        {...(!resetToken && conversation ? { initialConversationId: conversation } : {})}
        initialNewChat={Boolean(resetToken)}
      />
    </HydrationBoundary>
  );
}

function AgentWorkspaceSkeleton() {
  return (
    <div className="flex h-full flex-col gap-4 p-4" aria-hidden>
      <div className="h-64 animate-pulse rounded-xl bg-white/[0.02]" />
      <div className="h-40 animate-pulse rounded-xl bg-white/[0.02]" />
    </div>
  );
}
