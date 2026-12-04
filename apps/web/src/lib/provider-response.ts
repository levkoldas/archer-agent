import "server-only";

import type { ResearchEnvelope } from "@robinhood-agent/shared";

export interface ProviderMetadata {
  dataVersion?: string;
  freshestSourceAt?: string;
  coverageTier?: string;
  stale?: boolean;
  sources?: unknown[];
  warnings?: string[];
}

export function providerResponse(data: unknown, metadata: ProviderMetadata = {}, requestId?: string): Response {
  return Response.json(
    {
      data,
      meta: {
        schemaVersion: 1,
        generatedAt: new Date().toISOString(),
        ...metadata,
      },
    },
    {
      headers: {
        "cache-control": "private, no-store",
        ...(requestId === undefined ? {} : { "x-request-id": requestId }),
      },
    },
  );
}

export function providerResearchResponse<T>(envelope: ResearchEnvelope<T>, requestId: string): Response {
  return providerResponse(
    envelope.data,
    {
      dataVersion: envelope.meta.dataVersion,
      ...(envelope.meta.freshestSourceAt == null ? {} : { freshestSourceAt: envelope.meta.freshestSourceAt }),
      coverageTier: envelope.meta.coverageTier,
      stale: envelope.meta.stale,
      sources: envelope.meta.sources,
      warnings: envelope.meta.warnings.map((warning) => `${warning.code}: ${warning.message}`),
    },
    requestId,
  );
}
