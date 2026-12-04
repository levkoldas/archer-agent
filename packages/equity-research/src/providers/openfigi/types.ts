import { z } from "zod";

export const openFigiMappingJobSchema = z.object({
  idType: z.literal("ID_ISIN"),
  idValue: z.string().regex(/^[A-Z]{2}[A-Z0-9]{9}\d$/),
  micCode: z.string().optional(),
  currency: z.string().length(3).optional(),
  marketSecDes: z.literal("Equity").optional(),
});
export type OpenFigiMappingJob = z.infer<typeof openFigiMappingJobSchema>;

const openFigiResultItemSchema = z.object({
  figi: z.string().trim().min(1).max(32),
  securityType: z.string().nullable().optional(),
  marketSector: z.string().nullable().optional(),
  ticker: z.string().nullable().optional(),
  name: z.string().nullable().optional(),
  exchCode: z.string().nullable().optional(),
  shareClassFIGI: z.string().nullable().optional(),
  compositeFIGI: z.string().nullable().optional(),
  securityType2: z.string().nullable().optional(),
  securityDescription: z.string().nullable().optional(),
});
export type OpenFigiResultItem = z.infer<typeof openFigiResultItemSchema>;

export const openFigiMappingResponseSchema = z.array(
  z.object({
    data: z.array(openFigiResultItemSchema).optional(),
    error: z.string().trim().min(1).optional(),
    warning: z.string().trim().min(1).optional(),
  }).refine(
    ({ data, error, warning }) => Number(data !== undefined) + Number(error !== undefined) + Number(warning !== undefined) === 1,
    "Expected exactly one OpenFIGI mapping outcome",
  ),
);
export type OpenFigiMappingResponse = z.infer<typeof openFigiMappingResponseSchema>;
