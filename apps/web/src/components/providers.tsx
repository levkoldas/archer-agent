"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "sonner";
import type { ReactNode } from "react";

function makeQueryClient() {
  return new QueryClient({
    defaultOptions: { queries: { staleTime: 5_000, retry: 1, refetchOnWindowFocus: false } },
  });
}

let browserQueryClient: QueryClient | undefined = undefined;

/**
 * TanStack Query's App Router pattern: one stable browser client per session.
 * Avoids constructing with `useState`, which would throw the client away when
 * a Suspense boundary discards the initial render (matters once Server
 * Components prefetch into HydrationBoundary).
 */
function getQueryClient() {
  if (typeof window === "undefined") {
    // Server: always a fresh client; pages prefetch into their own client and
    // hand the dehydrated state to HydrationBoundary.
    return makeQueryClient();
  }
  if (!browserQueryClient) browserQueryClient = makeQueryClient();
  return browserQueryClient;
}

/**
 * Root provider layer: React Query + toasts only. Wallet connectivity
 * (Wagmi + Reown AppKit) is initialized separately in the authenticated
 * `(app)` layout so the static marketing pages never ship the wallet stack.
 */
export function Providers({ children }: { children: ReactNode }) {
  const queryClient = getQueryClient();
  return (
    <QueryClientProvider client={queryClient}>
      {children}
      <Toaster
        closeButton
        theme="dark"
        position="bottom-right"
        toastOptions={{
          classNames: {
            toast: "archer-toast",
            title: "archer-toast-title",
            description: "archer-toast-description",
            actionButton: "archer-toast-action",
            cancelButton: "archer-toast-cancel",
            closeButton: "archer-toast-close",
            success: "archer-toast-success",
            error: "archer-toast-error",
            warning: "archer-toast-warning",
            info: "archer-toast-info",
          },
        }}
      />
    </QueryClientProvider>
  );
}
