/**
 * Browser-safe entry point for wallet execution helpers.
 *
 * Keep this module intentionally narrow: the package root also exports RPC,
 * logging, deployment, and network helpers that are server-oriented. Importing
 * the root barrel from a Next.js Client Component can therefore make Node-only
 * dependencies reachable from the browser graph even when those exports are
 * otherwise unused.
 */
export { planFromStorage } from "./plans.js";
export type { ExecutionPlan } from "./plans.js";
