"use client";

import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { ConnectionStatusBadge, type ConnectionDisplayStatus } from "@/components/connections/connection-status-badge";
import { ConnectionUsageStrip, type connectionUsageSchema } from "@/components/agent/run-receipt";
import type { z } from "zod";

export function ConnectionCard({
  name,
  status,
  enabled,
  endpointOrigin,
  authentication,
  approvedReadToolCount,
  changedToolCount,
  discoveredToolCount,
  eligibleReadToolCount,
  canEnable,
  canDisable,
  usage,
  busy,
  onToggle,
  onConfigure,
}: {
  name: string;
  status: ConnectionDisplayStatus;
  enabled: boolean;
  endpointOrigin: string;
  authentication: string;
  approvedReadToolCount: number;
  changedToolCount: number;
  discoveredToolCount?: number;
  eligibleReadToolCount?: number;
  canEnable: boolean;
  canDisable: boolean;
  usage?: z.infer<typeof connectionUsageSchema>;
  busy: boolean;
  onToggle: (enabled: boolean) => void;
  onConfigure: () => void;
}) {
  return (
    <Card className="shadow-none">
      <CardContent className="flex flex-col gap-4 pt-5 sm:flex-row sm:items-center sm:justify-between sm:pt-6">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <strong>{name}</strong>
            <ConnectionStatusBadge status={status} enabled={enabled} />
          </div>
          <p className="text-muted-foreground mt-1 truncate text-sm">
            {endpointOrigin} · {authentication}
          </p>
          <p className="text-muted-foreground mt-1 text-xs">
            {approvedReadToolCount} approved read{approvedReadToolCount === 1 ? "" : "s"}
            {discoveredToolCount !== undefined ? ` · ${discoveredToolCount} tools discovered` : ""}
            {eligibleReadToolCount !== undefined && eligibleReadToolCount > 0
              ? ` · ${eligibleReadToolCount} eligible`
              : ""}
            {changedToolCount > 0 ? ` · ${changedToolCount} changed or removed` : " · no pending tool changes"}
          </p>
          <ConnectionUsageStrip usage={usage} />
        </div>
        <div className="flex items-center gap-3">
          {canEnable || canDisable ? (
            <Switch
              checked={enabled}
              aria-label={`${enabled ? "Disable" : "Enable"} ${name}`}
              disabled={busy}
              onCheckedChange={onToggle}
            />
          ) : null}
          <Button variant="outline" size="sm" onClick={onConfigure}>
            Configure
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
