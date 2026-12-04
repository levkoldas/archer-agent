"use client";

import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";

type A2aCardVersion = {
  kind: "public" | "extended";
  revision: number;
  fetchedAt: string;
  canonicalFingerprint: string;
  signatureResult: string | null;
  verifiedSignerKids: string[];
  supersededAt: string | null;
};

/** Agent Card history (§18.2): immutable accepted card versions with
 *  fingerprint and signature-verification results. A failed signature is shown
 *  as blocked, never merely unverified. */
export function AgentCardHistory(props: { connectionId: string }) {
  const [versions, setVersions] = useState<A2aCardVersion[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const response = await fetch(`/api/connections/agents/${props.connectionId}/cards`, { cache: "no-store" });
          if (!response.ok) throw new Error("Failed to load card history");
          const body = (await response.json()) as { versions: A2aCardVersion[] };
          setVersions(body.versions);
          setError(null);
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : "Failed to load card history");
        }
      })();
    }, 0);
    return () => clearTimeout(timer);
  }, [props.connectionId]);

  if (error) return <p className="text-sm text-destructive">{error}</p>;
  if (versions === null) return <div className="bg-secondary/50 h-24 animate-pulse rounded-xl" />;
  if (versions.length === 0) {
    return <p className="text-sm text-muted-foreground">No accepted card versions yet.</p>;
  }
  return (
    <div className="space-y-2">
      {versions.map((version) => (
        <div key={`${version.kind}-${version.revision}`} className="rounded-lg border p-3 text-sm">
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium">
              {version.kind} card · revision {version.revision}
            </span>
            <Badge
              variant={
                version.signatureResult === "verified"
                  ? "default"
                  : version.signatureResult === "verification_failed"
                    ? "destructive"
                    : "secondary"
              }
            >
              {version.signatureResult?.replaceAll("_", " ") ?? "unknown"}
            </Badge>
          </div>
          <p className="mt-1 text-xs text-muted-foreground break-all">
            fingerprint {version.canonicalFingerprint.slice(0, 24)}… · fetched {new Date(version.fetchedAt).toLocaleString()}
          </p>
          {version.verifiedSignerKids.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1">
              {version.verifiedSignerKids.map((kid) => (
                <Badge key={kid} variant="secondary">
                  {kid}
                </Badge>
              ))}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
