"use client";

import { useQueryClient } from "@tanstack/react-query";
import { Fingerprint, Plus, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { authClient } from "@/lib/auth-client";
import { apiErrorMessage, apiFetch, useApiQuery, useQueryKeys } from "@/lib/api";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatDateTime } from "@/lib/datetime";

type Passkey = {
  id: string;
  name: string | null;
  createdAt: string | null;
};

export function PasskeysPanel() {
  const queryKeys = useQueryKeys();
  const queryClient = useQueryClient();
  const modifying = useRef(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string>();

  const passkeysQuery = useApiQuery<{ passkeys: Passkey[] }>(
    queryKeys.passkeys, "/api/settings/security/passkeys", { staleTime: 30_000 },
  );
  const passkeys = passkeysQuery.data?.passkeys ?? [];

  async function refreshSignInMethods(revokedSessions: boolean) {
    const keys = [queryKeys.passkeys, queryKeys.wallets];
    if (revokedSessions) keys.push(queryKeys.sessions);
    await Promise.all(keys.map(async (queryKey) => {
      const filter = { queryKey, exact: true };
      await queryClient.cancelQueries(filter);
      await queryClient.invalidateQueries(filter);
    }));
  }

  function beginChange() {
    if (modifying.current) return false;
    modifying.current = true;
    setBusy(true);
    setMessage(undefined);
    return true;
  }

  async function add() {
    if (!beginChange()) return;
    try {
      const result = await authClient.passkey.addPasskey(name.trim() ? { name: name.trim() } : {});
      if (result.error) {
        setMessage("Unable to register this passkey. Try again.");
        return;
      }
      setName("");
      await refreshSignInMethods(false);
      toast.success("Passkey registered");
    } catch {
      setMessage("Unable to register this passkey. Refresh the list before trying again.");
    } finally {
      modifying.current = false;
      setBusy(false);
    }
  }

  async function remove(passkey: Passkey) {
    if (modifying.current || !window.confirm("Remove this passkey and sign out other devices?")) return;
    if (!beginChange()) return;
    try {
      await apiFetch<void>(`/api/settings/security/passkeys/${encodeURIComponent(passkey.id)}`, { method: "DELETE" });
      await refreshSignInMethods(true);
      toast.success("Passkey removed", { description: "Other signed-in devices were signed out." });
    } catch (error) {
      setMessage(apiErrorMessage(error, "Unable to remove this passkey. Refresh the list before trying again."));
    } finally {
      modifying.current = false;
      setBusy(false);
    }
  }

  return (
    <Card id="passkeys">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Fingerprint className="size-4" />
          Passkeys
        </CardTitle>
        <CardDescription>
          Use Windows Hello, Touch ID, Face ID or a security key to sign in without entering your password.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {message && <p role="alert" className="text-destructive text-sm">{message}</p>}
        {passkeysQuery.isError && (
          <div className="flex flex-wrap items-center gap-2">
            <p role="alert" className="text-destructive text-sm">{apiErrorMessage(passkeysQuery.error, "Unable to load passkeys.")}</p>
            <Button type="button" variant="outline" size="sm" disabled={passkeysQuery.isFetching || busy}
              onClick={() => void passkeysQuery.refetch()}>Retry passkeys</Button>
          </div>
        )}
        <div className="flex gap-2">
          <div className="flex-1 space-y-1">
            <Label htmlFor="passkey-name">Passkey name (optional)</Label>
            <Input
              id="passkey-name"
              value={name}
              disabled={busy}
              onChange={(event) => setName(event.target.value)}
              placeholder="e.g. Work laptop"
            />
          </div>
          <Button type="button" className="mt-5" onClick={() => void add()} disabled={busy}>
            <Plus className="size-4" />
            Register
          </Button>
        </div>
        <div className="space-y-2">
          {passkeys.map((passkey) => (
            <div key={passkey.id} className="compact-surface-row flex items-center justify-between px-3.5 py-2.5">
              <div>
                <p className="text-sm font-medium">{passkey.name ?? "Passkey"}</p>
                <p className="text-muted-foreground text-xs">
                  {passkey.createdAt ? `Added ${formatDateTime(passkey.createdAt)}` : "Registered passkey"}
                </p>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                onClick={() => void remove(passkey)}
                disabled={busy || passkeysQuery.isError}
                aria-label={`Remove ${passkey.name || "passkey"}`}
              >
                <Trash2 className="size-4" />
              </Button>
            </div>
          ))}
          {passkeysQuery.isPending && <p role="status" className="text-muted-foreground text-sm">Loading passkeys…</p>}
          {passkeysQuery.isSuccess && passkeys.length === 0 && (
            <p className="text-muted-foreground text-sm">No passkeys registered yet.</p>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
