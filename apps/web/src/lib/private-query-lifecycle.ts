"use client";
import type { QueryClient } from "@tanstack/react-query";
import { authClient } from "./auth-client";
const clients = new Set<QueryClient>();
export function registerPrivateClient(client: QueryClient) { clients.add(client); return () => { clients.delete(client); void client.cancelQueries(); client.clear(); }; }
export async function clearPrivateQueries() {
  window.dispatchEvent(new Event("private-session-ending"));
  await Promise.all([...clients].map(async client => { await client.cancelQueries(); client.clear(); }));
}

export async function signOutPrivateSession() {
  const { error } = await authClient.signOut();
  if (error) throw new Error("Sign-out failed", { cause: error });
  await clearPrivateQueries();
}

export function refreshQueryScope() { window.dispatchEvent(new Event("private-scope-refresh")); }
