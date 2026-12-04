"use client";
import { createContext, useContext, useMemo } from "react";
import { createQueryKeys, type QueryScope } from "./query-keys";
export const QueryScopeContext = createContext<QueryScope | null>(null);
export function useQueryScope() {
  const scope = useContext(QueryScopeContext);
  if (!scope) throw new Error("Private query requires a resolved session scope");
  return scope;
}
export function useQueryKeys() {
  const scope = useQueryScope();
  return useMemo(() => createQueryKeys(scope), [scope]);
}
