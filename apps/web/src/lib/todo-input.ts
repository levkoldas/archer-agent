import { z } from "zod";
import { databaseText } from "./input-text";

export const todoTitle = databaseText.trim().min(1).max(240);

export const todoMoveSchema = z.strictObject({
  id: z.uuid().toLowerCase(),
  beforeId: z.uuid().toLowerCase().nullable(),
  revision: z.string().regex(/^[0-9a-f]{64}$/),
}).refine(({ id, beforeId }) => id !== beforeId, { path: ["beforeId"], message: "A task cannot be its own anchor" });

export type TodoMoveRequest = z.infer<typeof todoMoveSchema>;
