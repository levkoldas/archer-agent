import "server-only";

import { z } from "zod";
import { parseApiInput, parseJsonRequest } from "./api-errors";

export const researchSecurityParamsSchema = z.object({ securityId: z.string().min(1).max(200) });
export const researchFilingParamsSchema = researchSecurityParamsSchema.extend({ accession: z.string().min(1).max(30) });
export const researchIdParamsSchema = z.object({ id: z.string().uuid() });
export const researchBriefParamsSchema = z.object({ briefId: z.string().uuid() });

function searchParamsObject(request: Request): Record<string, string | string[]> {
  const result: Record<string, string | string[]> = {};
  for (const [key, value] of new URL(request.url).searchParams) {
    const current = result[key];
    result[key] = current === undefined ? value : Array.isArray(current) ? [...current, value] : [current, value];
  }
  return result;
}

export function parseResearchQuery<T extends z.ZodType>(request: Request, schema: T): z.output<T> {
  return parseApiInput(schema, searchParamsObject(request), { code: "validation_failed", source: "query" });
}

export function parseResearchJson<T extends z.ZodType>(request: Request, schema: T): Promise<z.output<T>> {
  return parseJsonRequest(request, schema, {
    maxBytes: 128 * 1024,
    code: "validation_failed",
    source: "request_body",
  });
}

export const csvValues = z.preprocess(
  (value) => {
    if (value === undefined) return undefined;
    const values = Array.isArray(value) ? value : [value];
    return values.flatMap((entry) => String(entry).split(",")).map((entry) => entry.trim()).filter(Boolean);
  },
  z.array(z.string()).optional(),
);
