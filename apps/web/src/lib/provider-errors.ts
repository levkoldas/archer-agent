import "server-only";

import { apiError } from "@/lib/api-errors";

export class ProviderHttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: "provider_unauthorized" | "provider_forbidden" | "provider_rate_limited",
    message: string,
  ) {
    super(message);
    this.name = "ProviderHttpError";
  }
}

export function providerError(error: unknown, requestId: string): Response {
  if (error instanceof ProviderHttpError) {
    return Response.json(
      { error: { code: error.code, message: error.message, requestId } },
      { status: error.status, headers: { "cache-control": "private, no-store", "x-request-id": requestId } },
    );
  }
  const response = apiError(error, { route: "/api/provider/v1" });
  response.headers.set("cache-control", "private, no-store");
  response.headers.set("x-request-id", requestId);
  return response;
}
