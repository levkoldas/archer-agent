import { z } from "zod";

export const secTickerFileSchema = z.object({
  fields: z.array(z.string()),
  data: z.array(z.array(z.union([z.string(), z.number(), z.null()]))),
});

const nullableString = z.string().nullable().optional();
export const SEC_COMPANY_FACTS_SCHEMA_VERSION = "2026-08-29.3";
const secFilingColumnsSchema = z.object({
  accessionNumber: z.array(z.string()),
  filingDate: z.array(z.string()),
  reportDate: z.array(z.string()),
  acceptanceDateTime: z.array(z.string()).optional(),
  act: z.array(z.string()).optional(),
  form: z.array(z.string()),
  fileNumber: z.array(z.string()).optional(),
  filmNumber: z.array(z.string()).optional(),
  items: z.array(z.string()).optional(),
  size: z.array(z.number()).optional(),
  isXBRL: z.array(z.number()).optional(),
  isInlineXBRL: z.array(z.number()).optional(),
  primaryDocument: z.array(z.string()),
  primaryDocDescription: z.array(z.string()).optional(),
});
export type SecFilingColumns = z.infer<typeof secFilingColumnsSchema>;
export const secSubmissionsSchema = z
  .object({
    cik: z.string().regex(/^\d{1,10}$/),
    entityType: nullableString,
    sic: nullableString,
    sicDescription: nullableString,
    name: z.string(),
    fiscalYearEnd: nullableString,
    stateOfIncorporation: nullableString,
    formerNames: z
      .array(z.object({ name: z.string(), from: nullableString, to: nullableString }))
      .optional(),
    filings: z.object({
      recent: secFilingColumnsSchema,
      files: z
        .array(z.object({ name: z.string(), filingCount: z.number().optional(), filingFrom: z.string(), filingTo: z.string() }))
        .optional(),
    }),
  })
  .passthrough();
export type SecSubmissions = z.infer<typeof secSubmissionsSchema>;
export const secSubmissionsHistorySchema = secFilingColumnsSchema.passthrough();

export const secCompanyFactsSchema = z
  .object({
    cik: z.union([z.number().int().nonnegative().max(9_999_999_999), z.string().regex(/^\d{1,10}$/)]),
    entityName: z.string(),
    facts: z.record(
      z.string(),
      z.record(
        z.string(),
        z.object({
          label: nullableString,
          description: nullableString,
          units: z.record(
            z.string(),
            z.array(
              z
                .object({
                  start: nullableString,
                  end: z.string(),
                  val: z.union([z.number(), z.string().regex(/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/)]),
                  accn: nullableString,
                  fy: z.number().int().nullable().optional(),
                  fp: nullableString,
                  form: nullableString,
                  filed: nullableString,
                  frame: nullableString,
                })
                .passthrough(),
            ),
          ),
        }),
      ),
    ),
  })
  .passthrough();
export type SecCompanyFacts = z.infer<typeof secCompanyFactsSchema>;

export const secFilingIndexSchema = z
  .object({
    directory: z.object({
      item: z.array(
        z.object({
          name: z.string(),
          type: z.string().optional(),
          size: z.union([z.string(), z.number()]).optional(),
          last_modified: z.string().optional(),
        }),
      ),
      name: z.string().optional(),
    }),
  })
  .passthrough();
export type SecFilingIndex = z.infer<typeof secFilingIndexSchema>;
