import { Suspense } from "react";
import { ResearchNotes } from "@/components/research/research-notes";
import { equityResearchReads, equityResearchRepository } from "@/lib/equity-research";
import { requirePageSession } from "@/lib/page-session";

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default function ResearchNotesPage({
  params,
  searchParams,
}: {
  params: Promise<{ securityId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return (
    <Suspense fallback={<div className="h-96 animate-pulse rounded-xl bg-white/[0.02]" />}>
      <NotesContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function NotesContent({
  params,
  searchParams,
}: {
  params: Promise<{ securityId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { securityId } = await params;
  const query = await searchParams;
  const requestedChunkId = first(query["chunkId"]);
  const requestedSourceId = first(query["sourceId"])?.slice(0, 200);
  const chunkId =
    requestedChunkId &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestedChunkId)
      ? requestedChunkId
      : undefined;
  const session = await requirePageSession(`/research/${securityId}/notes`);
  const security = await equityResearchReads.overview(securityId);
  const [notes, sources] = await Promise.all([
    equityResearchRepository.listNotes(session.user.id, security.data.security.id),
    equityResearchReads.sources(security.data.security.id),
  ]);
  const sourceId =
    requestedSourceId && sources.data.some((source) => source.id === requestedSourceId) ? requestedSourceId : undefined;
  return (
    <ResearchNotes
      securityId={security.data.security.id}
      initialNotes={notes.map((note) => ({ ...note, securityId: security.data.security.id }))}
      sources={sources.data}
      initialCitation={{ ...(sourceId ? { sourceId } : {}), ...(chunkId ? { chunkId } : {}) }}
    />
  );
}
