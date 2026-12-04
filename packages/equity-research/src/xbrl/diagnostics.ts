import { z } from "zod";
import { equityMetricKeySchema } from "@robinhood-agent/shared";

export const normalizationDiagnosticSchema = z.object({
  metricKey: equityMetricKeySchema,
  candidate: z.object({
    taxonomy: z.string().min(1),
    concept: z.string().min(1),
    value: z.string().min(1),
    unit: z.string().min(1),
    periodStart: z.string().nullable(),
    periodEnd: z.string().min(1),
    instant: z.boolean(),
    fiscalYear: z.number().int().nullable(),
    fiscalPeriod: z.string().nullable(),
    form: z.string().nullable(),
    frame: z.string().nullable(),
    accessionNumber: z.string().nullable(),
    filedDate: z.string().nullable(),
    segment: z.record(z.string(), z.unknown()).nullable(),
  }),
  score: z.number().finite(),
  selected: z.boolean(),
  qualityFlags: z.array(z.string()),
  rejectedReasons: z.array(z.string().min(1)),
});

export type NormalizationDiagnostic = z.infer<typeof normalizationDiagnosticSchema>;
