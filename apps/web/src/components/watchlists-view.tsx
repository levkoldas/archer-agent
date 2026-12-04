"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Plus, RefreshCw, X } from "lucide-react";
import { useRef, useState } from "react";
import Link from "next/link";
import type { Watchlist, WatchlistItem } from "@robinhood-agent/robinhood";
import { SortableList } from "@/components/sortable-list";
import { ApiClientError, apiErrorMessage, apiFetch, useQueryKeys, useApiQuery } from "@/lib/api";

type ItemsResponse = { items: WatchlistItem[]; revision: string | null };
type ItemChange = { watchlistId: string; symbol: string };

function itemsPath(watchlistId: string) {
  return `/api/watchlists/${encodeURIComponent(watchlistId)}`;
}

export function WatchlistsView() {
  const queryKeys = useQueryKeys();
  const queryClient = useQueryClient();
  const [selected, setSelected] = useState<string | null>(null);
  const [message, setMessage] = useState<string>();
  const [newName, setNewName] = useState("");
  const [addSymbol, setAddSymbol] = useState("");

  const creating = useRef(false);
  const editing = useRef(false);
  const watchlistsQuery = useApiQuery<{ watchlists: Watchlist[] }>(queryKeys.watchlists, "/api/watchlists", {
    staleTime: 15_000,
  });
  const watchlists = watchlistsQuery.isSuccess ? watchlistsQuery.data.watchlists : [];
  const current = watchlists.find((item) => item.id === selected);
  const optionsOnly = current?.allowedObjectTypes.length === 1 && current.allowedObjectTypes[0] === "option_strategy";
  const loadItems = Boolean(current) && !optionsOnly;
  const writable = current?.ownerType === "custom";
  const acceptsEquities = writable && (current.allowedObjectTypes.length === 0 || current.allowedObjectTypes.includes("instrument"));

  const itemsQuery = useApiQuery<ItemsResponse>(
    queryKeys.watchlistItems(current?.id ?? ""),
    itemsPath(current?.id ?? ""),
    { enabled: loadItems, staleTime: 30_000 },
  );
  const orderedItems = itemsQuery.data?.items ?? [];

  async function reconcileWatchlists() {
    const filters = { queryKey: queryKeys.watchlists, exact: true };
    await queryClient.cancelQueries(filters);
    await queryClient.invalidateQueries(filters);
  }

  async function refreshItems(watchlistId: string, fresh = false) {
    const queryKey = queryKeys.watchlistItems(watchlistId);
    const filters = { queryKey, exact: true };
    await queryClient.cancelQueries(filters);
    if (!fresh || !queryClient.getQueryCache().find(filters)?.isActive()) {
      await queryClient.invalidateQueries(filters);
      return;
    }

    // fetchQuery installs its query function on the cache entry. Limit the
    // strict read to this refresh, not subsequent background refetches.
    const path = itemsPath(watchlistId);
    try {
      await queryClient.prefetchQuery({
        queryKey,
        queryFn: ({ signal }) => apiFetch<ItemsResponse>(fresh ? `${path}?refresh=1` : path, { signal }),
        staleTime: 0,
      });
    } finally {
      fresh = false;
    }
  }

  const createMutation = useMutation({
    mutationFn: (input: { name: string }) =>
      apiFetch<{ watchlist: Watchlist }>("/api/watchlists", { method: "POST", body: JSON.stringify(input) }),
    onSuccess: ({ watchlist }) => {
      setNewName("");
      setSelected(watchlist.id);
      setAddSymbol("");
    },
    onError: (error) => setMessage(apiErrorMessage(error, "Unable to create your watchlist.")),
    onSettled: async () => {
      await reconcileWatchlists();
      creating.current = false;
    },
  });

  const addMutation = useMutation({
    mutationFn: ({ watchlistId, symbol }: ItemChange) =>
      apiFetch<void>(itemsPath(watchlistId), { method: "POST", body: JSON.stringify({ symbol }) }),
    onSuccess: () => setAddSymbol(""),
    onError: (error) => setMessage(apiErrorMessage(error, "Unable to add that symbol.")),
    onSettled: async (_, _error, { watchlistId }) => {
      await refreshItems(watchlistId);
      editing.current = false;
    },
  });

  const removeMutation = useMutation({
    mutationFn: ({ watchlistId, symbol }: ItemChange) =>
      apiFetch<{ orderUpdated: boolean }>(`${itemsPath(watchlistId)}?symbol=${encodeURIComponent(symbol)}`, { method: "DELETE" }),
    onSuccess: ({ orderUpdated }) => {
      if (!orderUpdated) setMessage("Robinhood removed the symbol, but its saved order could not be updated.");
    },
    onError: (error) => setMessage(apiErrorMessage(error, "Unable to remove that symbol.")),
    onSettled: async (_, _error, { watchlistId }) => {
      await refreshItems(watchlistId);
      editing.current = false;
    },
  });

  const reorderMutation = useMutation({
    mutationFn: ({ watchlistId, ...input }: { watchlistId: string; keys: string[]; revision: string | null }) =>
      apiFetch<void>(itemsPath(watchlistId), { method: "PATCH", body: JSON.stringify(input) }),
    onError: (error) => setMessage(error instanceof ApiClientError && error.code === "watchlist_changed"
      ? "This watchlist changed. Review the latest order before trying again."
      : apiErrorMessage(error, "Unable to reorder your watchlist.")),
    onSettled: async (_, error, { watchlistId }) => {
      await refreshItems(watchlistId, error instanceof ApiClientError && error.code === "watchlist_changed");
      editing.current = false;
    },
  });

  const changingItems = addMutation.isPending || removeMutation.isPending || reorderMutation.isPending;
  const itemsUnavailable = !loadItems || !itemsQuery.data || itemsQuery.isError;
  const itemActionsDisabled = changingItems || itemsUnavailable || createMutation.isPending;
  const creatingDisabled = watchlistsQuery.isError || watchlistsQuery.isPending || createMutation.isPending || changingItems;
  function create() {
    if (creatingDisabled || creating.current || editing.current || !newName.trim()) return;
    creating.current = true;
    setMessage(undefined);
    createMutation.mutate({ name: newName.trim() });
  }

  function addItem() {
    if (!current || !acceptsEquities || !addSymbol.trim() || itemActionsDisabled || creating.current || editing.current) return;
    editing.current = true;
    setMessage(undefined);
    addMutation.mutate({ watchlistId: current.id, symbol: addSymbol.trim().toUpperCase() });
  }

  function removeItem(symbol: string) {
    if (!current || !writable || itemActionsDisabled || creating.current || editing.current) return;
    editing.current = true;
    setMessage(undefined);
    removeMutation.mutate({ watchlistId: current.id, symbol });
  }

  function reorderItems(id: string, beforeId: string | null) {
    if (!current || !itemsQuery.data || itemActionsDisabled || creating.current || editing.current) return;
    const keys = orderedItems.map((item) => item.key);
    const source = keys.indexOf(id);
    const anchor = beforeId === null ? keys.length : keys.indexOf(beforeId);
    if (source < 0 || anchor < 0 || source === anchor) return;
    keys.splice(source, 1);
    keys.splice(source < anchor ? anchor - 1 : anchor, 0, id);
    editing.current = true;
    setMessage(undefined);
    reorderMutation.mutate({ watchlistId: current.id, keys, revision: itemsQuery.data.revision });
  }

  return (
    <div className="section-stack">
      {message && <p className="inline-notice" role="alert">{message}</p>}
      <div className="two-column">
        <article className="data-panel">
          <div className="panel-heading">
            <span>Your watchlists</span>
            <button className="text-button" disabled={watchlistsQuery.isFetching} onClick={() => void watchlistsQuery.refetch()} type="button">
              <RefreshCw size={13} />
              Refresh
            </button>
          </div>
          {watchlistsQuery.isError ? (
            <p className="watchlist-empty" role="alert">
              {apiErrorMessage(watchlistsQuery.error, "Unable to load your watchlists.")}
              {["mcp_auth_required", "robinhood_disconnected", "robinhood_authorization_expired"].includes(watchlistsQuery.error.code)
                && <> <Link href="/connections">Open Connections</Link></>}
            </p>
          ) : watchlistsQuery.isPending ? (
            <p className="watchlist-empty">Loading watchlists…</p>
          ) : watchlists.length === 0 ? (
            <p className="watchlist-empty">No watchlists yet.</p>
          ) : null}
          <div className="conversation-list">
            {watchlists.map((watchlist) => (
              <button
                className={`conversation-item ${selected === watchlist.id ? "active" : ""}`}
                key={watchlist.id}
                type="button"
                aria-pressed={current?.id === watchlist.id}
                disabled={changingItems || createMutation.isPending}
                onClick={() => {
                  setSelected(watchlist.id);
                  setAddSymbol("");
                  setMessage(undefined);
                }}
              >
                <span>
                  <strong>{watchlist.name}</strong>
                  <small>{watchlist.ownerType === "custom" ? "Custom" : "Curated"}</small>
                </span>
              </button>
            ))}
          </div>
          <div className="button-row">
            <input
              aria-label="New watchlist name"
              placeholder="New watchlist name…"
              maxLength={120}
              disabled={creatingDisabled}
              value={newName}
              onChange={(event) => setNewName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") void create();
              }}
              className="inline-form-input"
            />
            <button className="button" onClick={create} type="button" disabled={creatingDisabled || !newName.trim()}>
              <Plus size={15} />
              {createMutation.isPending ? "Creating…" : "Create"}
            </button>
          </div>
        </article>
        <article className="data-panel">
          <div className="panel-heading">
            <span>{current?.name ?? "Watchlist items"}</span>
            {loadItems && (
              <button className="text-button" type="button" disabled={itemsQuery.isFetching || changingItems}
                onClick={() => { if (current) void refreshItems(current.id, true); }}>
                <RefreshCw size={13} />
                Refresh items
              </button>
            )}
          </div>
          {loadItems && acceptsEquities && (
            <div className="button-row">
              <input
                aria-label="Equity symbol to add"
                placeholder="Symbol, e.g. NVDA"
                maxLength={16}
                value={addSymbol}
                disabled={itemActionsDisabled}
                onChange={(event) => setAddSymbol(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") addItem();
                }}
                className="inline-form-input"
              />
              <button className="button secondary" onClick={addItem} type="button"
                disabled={!addSymbol.trim() || itemActionsDisabled}>
                <Plus size={15} />
                Add
              </button>
            </div>
          )}
          {!current || watchlistsQuery.isError ? (
            <p className="watchlist-empty">Select a watchlist to see its items.</p>
          ) : optionsOnly ? (
            <p className="watchlist-empty">View this options watchlist in Robinhood.</p>
          ) : itemsQuery.isPending ? (
            <p className="watchlist-empty">Loading items…</p>
          ) : itemsQuery.isError ? (
            <p className="watchlist-empty" role="alert">{apiErrorMessage(itemsQuery.error, "Unable to load watchlist items.")}</p>
          ) : orderedItems.length === 0 ? (
            <p className="watchlist-empty">No items in this watchlist.</p>
          ) : (
            <SortableList
              key={current?.id}
              items={orderedItems}
              getId={(item) => item.key}
              className="watchlist-sortable-list"
              disabled={itemActionsDisabled || orderedItems.length < 2}
              onMove={reorderItems}
              renderItem={(item, { dragHandle }) => (
                <>
                  {dragHandle}
                  <div className="symbol-cell watchlist-symbol-cell">
                    <strong>{item.symbol || "Symbol unavailable"}</strong>
                    <span>{item.type === "instrument" ? "Equity" : item.type.replaceAll("_", " ")}</span>
                  </div>
                  {writable && item.type === "instrument" && item.symbol && (
                    <button className="text-button" type="button" onClick={() => removeItem(item.symbol)}
                      aria-label={`Remove ${item.symbol}`} disabled={itemActionsDisabled}>
                      <X size={13} />
                      Remove
                    </button>
                  )}
                </>
              )}
            />
          )}
        </article>
      </div>
    </div>
  );
}
