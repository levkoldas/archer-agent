import { z } from "zod";

// PostgreSQL text and JSONB cannot faithfully store these JavaScript strings.
export const databaseText = z.string().refine((value) => value.isWellFormed() && !value.includes("\0"));
