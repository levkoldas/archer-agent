"use client";

import { useQuery } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Cable, Settings, Sparkles } from "lucide-react";
import { apiFetch, useQueryKeys } from "@/lib/api";
import { useDebouncedValue } from "@/lib/hooks";
import { Dialog, DialogPopup } from "@/components/ui/dialog";
import {
  Combobox,
  ComboboxItem,
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandList,
} from "@/components/ui/command";

type ConversationHit = { id: string; title: string; updatedAt: string };
const destinations = [
  { value: "route:/token-analysis", label: "Token analysis", icon: Sparkles },
  { value: "route:/agent", label: "Agent", icon: Sparkles },
  { value: "route:/connections", label: "Connections", icon: Cable },
  { value: "route:/settings", label: "Settings", icon: Settings },
] as const;

/**
 * Command palette dialog body (lazily loaded by CommandSearch). Search is a
 * Query keyed by the debounced term: each keystroke updates the key instead of
 * scheduling imperative fetches, giving correct caching/deduplication and
 * cancellation semantics.
 */
export function CommandSearchDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const queryKeys = useQueryKeys();
  const router = useRouter();
  const [query, setQuery] = useState("");
  const debouncedQuery = useDebouncedValue(query.trim(), 200);

  const hitsQuery = useQuery({
    queryKey: queryKeys.commandSearch(debouncedQuery),
    queryFn: ({ signal }) =>
      apiFetch<{ conversations: ConversationHit[] }>(`/api/conversations?q=${encodeURIComponent(debouncedQuery)}`, {
        signal,
      }),
    enabled: debouncedQuery.length > 0,
    staleTime: 30_000,
  });

  const hits = (hitsQuery.data?.conversations ?? []).slice(0, 8);
  const loading = debouncedQuery.length > 0 && hitsQuery.isPending;

  function openResult(value: string) {
    onOpenChange(false);
    if (value.startsWith("route:")) router.push(value.slice(6));
    else router.push(`/agent?conversation=${value.replace(/^conversation:/, "")}`);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="command-search-popup top-[20%] max-w-lg -translate-y-0">
        <Combobox
          onValueChange={(value) => {
            if (value) openResult(value as string);
          }}
        >
          <Command>
            <CommandInput
              placeholder="Search conversations…"
              maxLength={200}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <CommandList>
              <CommandGroup aria-label="Destinations">
                {destinations
                  .filter((destination) => destination.label.toLowerCase().includes(query.trim().toLowerCase()))
                  .map(({ value, label, icon: Icon }) => (
                    <ComboboxItem key={value} value={value}>
                      <Icon aria-hidden className="mr-2 size-4" />
                      {label}
                    </ComboboxItem>
                  ))}
              </CommandGroup>
              <CommandGroup aria-label="Conversations">
                {loading && <CommandEmpty>Searching…</CommandEmpty>}
                {!loading && hits.length === 0 && (
                  <CommandEmpty>
                    {hitsQuery.isError ? "Unable to search conversations. Try again."
                      : query.trim() ? "No conversations match." : "Type to search your conversations."}
                  </CommandEmpty>
                )}
                {hits.map((hit) => (
                  <ComboboxItem key={hit.id} value={`conversation:${hit.id}`}>
                    {hit.title}
                  </ComboboxItem>
                ))}
              </CommandGroup>
            </CommandList>
          </Command>
        </Combobox>
      </DialogPopup>
    </Dialog>
  );
}
