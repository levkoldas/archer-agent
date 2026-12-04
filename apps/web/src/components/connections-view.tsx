"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Cable,
  Check,
  CircleAlert,
  Database,
  LoaderCircle,
  Plus,
  RefreshCw,
  Server,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { z } from "zod";
import {
  apiErrorMessage,
  connectCatalogConnection,
  createConnection,
  deleteConnection,
  disconnectRobinhoodConnection,
  discoverConnection,
  getConnection,
  listConnections,
  useQueryKeys,
  setConnectionEnabled,
  startConnectionOAuth,
  testConnection,
  updateConnection,
  updateToolPermissions,
} from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogClose, DialogDescription, DialogPopup, DialogTitle } from "@/components/ui/dialog";
import {
  Drawer,
  DrawerCloseButton,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { ConnectionCard } from "@/components/connections/connection-card";
import { ConnectionUsageStrip, connectionUsageSchema } from "@/components/agent/run-receipt";
import {
  ConnectionStatusBadge,
  connectionDisplayStatusSchema,
  connectionPersistenceStatusSchema,
  displayStatusForOperationalState,
} from "@/components/connections/connection-status-badge";
import {
  connectionToolViewSchema,
  ToolPolicyDetails,
  ToolReviewList,
  type ConnectionToolView,
} from "@/components/connections/tool-review-list";

const authKindSchema = z.enum(["none", "bearer", "api_key_header", "oauth2"]);
const connectionSchema = z
  .object({
    id: z.uuid(),
    driver: z.literal("remote_mcp"),
    source: z.enum(["catalog", "custom"]),
    catalogKey: z.string().nullable(),
    name: z.string(),
    publisher: z.string().nullable(),
    description: z.string(),
    displayName: z.string(),
    endpointUrl: z.string(),
    endpointOrigin: z.string(),
    authType: authKindSchema,
    authHeaderName: z.string().nullable(),
    oauthIssuer: z.string().nullable(),
    oauthScopes: z.array(z.string()),
    enabled: z.boolean(),
    status: connectionDisplayStatusSchema,
    connectionStatus: connectionPersistenceStatusSchema,
    operationalState: z.string().optional(),
    credentialState: z.enum(["missing", "configured", "refresh_required", "revoked"]).optional(),
    serverName: z.string().nullable(),
    serverVersion: z.string().nullable(),
    protocolVersion: z.string().nullable(),
    lastTestedAt: z.string().nullable(),
    lastDiscoveredAt: z.string().nullable(),
    lastHealthyAt: z.string().nullable(),
    lastUsedAt: z.string().nullable(),
    lastErrorCode: z.string().nullable(),
    lastErrorPhase: z.string().nullable(),
    lastErrorHttpStatus: z.number().nullable(),
    lastErrorAt: z.string().nullable(),
    connectedAt: z.string().nullable(),
    approvedReadToolCount: z.number().int().nonnegative(),
    changedToolCount: z.number().int().nonnegative(),
    discoveredToolCount: z.number().int().nonnegative().optional(),
    eligibleReadToolCount: z.number().int().nonnegative().optional(),
    policyReviewedReadToolCount: z.number().int().nonnegative().optional(),
    availableActions: z.object({
      configure: z.boolean(),
      enable: z.boolean(),
      disable: z.boolean(),
      reconnect: z.boolean(),
      retry: z.boolean().optional(),
      rediscover: z.boolean(),
      delete: z.boolean(),
    }),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .passthrough();
const catalogSchema = z
  .object({
    key: z.enum(["robinhood_trading", "coingecko", "dune"]),
    displayName: z.string(),
    publisher: z.string(),
    indicator: z.enum(["official_domain", "archer_reviewed"]),
    purpose: z.string(),
    category: z.string(),
    dataAccessSummary: z.string(),
    disclosure: z.string(),
    authTypes: z.array(authKindSchema),
    defaultAuthType: authKindSchema,
    allowedTools: z.array(z.string()),
    policyReviewedReadToolCount: z.number().int().nonnegative().optional(),
    configured: z.boolean(),
  })
  .passthrough();
const connectionsResponseSchema = z
  .object({
    catalog: z.array(catalogSchema),
    connections: z.array(connectionSchema),
    robinhood: z
      .object({
        id: z.uuid(),
        driver: z.literal("robinhood_brokerage"),
        source: z.literal("catalog"),
        name: z.string(),
        displayName: z.string(),
        publisher: z.string(),
        description: z.string(),
        catalogKey: z.literal("robinhood_trading"),
        enabled: z.boolean(),
        status: connectionDisplayStatusSchema,
        connectionStatus: connectionPersistenceStatusSchema,
        operationalState: z.string().optional(),
        credentialState: z.enum(["missing", "configured", "refresh_required", "revoked"]).optional(),
        authType: z.literal("oauth2"),
        endpointOrigin: z.string().nullable(),
        endpointUrl: z.string().nullable(),
        serverName: z.string().nullable(),
        serverVersion: z.string().nullable(),
        protocolVersion: z.string().nullable(),
        connectedAt: z.string().nullable(),
        lastTestedAt: z.string().nullable(),
        lastDiscoveredAt: z.string().nullable(),
        lastHealthyAt: z.string().nullable(),
        lastUsedAt: z.string().nullable(),
        lastErrorCode: z.string().nullable(),
        lastErrorPhase: z.string().nullable(),
        lastErrorHttpStatus: z.number().nullable(),
        lastErrorAt: z.string().nullable(),
        approvedReadToolCount: z.number(),
        changedToolCount: z.number(),
        discoveredToolCount: z.number().optional(),
        eligibleReadToolCount: z.number().optional(),
        policyReviewedReadToolCount: z.number().optional(),
        availableActions: z.object({
          configure: z.boolean(),
          enable: z.boolean(),
          disable: z.boolean(),
          reconnect: z.boolean(),
          retry: z.boolean().optional(),
          rediscover: z.boolean(),
          delete: z.boolean(),
        }),
        tools: z.array(connectionToolViewSchema),
      })
      .nullable(),
    attention: z.object({
      needsReview: z.number(),
      refreshRequired: z.number(),
      setupExpired: z.number(),
      unhealthy: z.number(),
    }),
    limits: z.object({ saved: z.number(), enabled: z.number(), customApprovedTools: z.number() }),
    usage: z.record(z.string(), connectionUsageSchema).default({}),
  })
  .passthrough();
const detailSchema = z.object({ connection: connectionSchema, tools: z.array(connectionToolViewSchema) });

type Connection = z.infer<typeof connectionSchema>;
type Tool = ConnectionToolView;
type Catalog = z.infer<typeof catalogSchema>;
type RobinhoodConnection = NonNullable<z.infer<typeof connectionsResponseSchema>["robinhood"]>;
type AuthKind = z.infer<typeof authKindSchema>;
const SETUP_STAGES = [
  "Validating endpoint",
  "Connecting securely",
  "Negotiating MCP protocol",
  "Discovering tools",
  "Evaluating tool definitions",
] as const;

function authLabel(auth: string): string {
  return auth === "none"
    ? "No authentication required"
    : auth === "oauth2"
      ? "OAuth 2.0"
      : auth === "bearer"
        ? "Bearer token"
        : "API key";
}

function connectionActionLabel(status?: string): string {
  if (status === "setup_expired") return "Restart setup";
  if (status === "verifying") return "Verifying…";
  if (status === "discovery_required") return "Discover tools";
  if (status === "no_eligible_tools") return "View details";
  if (status === "refresh_required" || status === "revoked") return "Reconnect";
  if (status === "needs_review") return "Review tools";
  if (status === "unhealthy" || status === "error") return "Retry connection";
  return "Connect";
}

function robinhoodCallbackMessage(result: string | null, code: string | null): { kind: "success" | "error"; text: string } | null {
  if (result === "connected") return { kind: "success", text: "Robinhood connected" };
  if (result === "auth_error") {
    return { kind: "error", text: "Authorization could not be completed. Try reconnecting from Connections." };
  }
  if (result === "refresh_required") {
    return { kind: "error", text: "Robinhood needs reconnecting. Your credentials could not be used." };
  }
  if (result === "connection_error") {
    if (code === "mcp_request_timed_out") {
      return {
        kind: "error",
        text: "Robinhood MCP initialization timed out. Your credentials are still configured.",
      };
    }
    return {
      kind: "error",
      text: "Robinhood authenticated successfully, but Archer could not initialize the Trading MCP connection.",
    };
  }
  return null;
}

export function ConnectionsView() {
  const queryKeys = useQueryKeys();
  const queryClient = useQueryClient();
  const searchParams = useSearchParams();
  const [setupOpen, setSetupOpen] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(() => searchParams.get("connection"));
  const [robinhoodOpen, setRobinhoodOpen] = useState(false);
  const [disconnectRobinhoodOpen, setDisconnectRobinhoodOpen] = useState(false);
  const [duneSetupOpen, setDuneSetupOpen] = useState(false);
  const [duneApiKey, setDuneApiKey] = useState("");
  const [catalogBusy, setCatalogBusy] = useState<string | null>(null);
  useEffect(() => {
    const result = searchParams.get("result");
    const code = searchParams.get("code");
    const message = robinhoodCallbackMessage(result, code);
    if (message?.kind === "success") toast.success(message.text);
    if (message?.kind === "error") toast.error(message.text);
  }, [searchParams]);
  const [deleteId, setDeleteId] = useState<string | null>(null);

  const connectionsQuery = useQuery({
    queryKey: queryKeys.connections,
    queryFn: async ({ signal }) => connectionsResponseSchema.parse(await listConnections(signal)),
    staleTime: 15_000,
    retry: 3,
    retryDelay: (attempt) => Math.min(750 * 2 ** attempt, 4_000),
  });
  const detailQuery = useQuery({
    queryKey: queryKeys.connection(detailId ?? "closed"),
    queryFn: async ({ signal }) => detailSchema.parse(await getConnection(detailId!, signal)),
    enabled: Boolean(detailId),
  });
  const refresh = async (affectedConnectionId = detailId) => {
    const invalidations = [queryClient.invalidateQueries({ queryKey: queryKeys.connections })];
    if (affectedConnectionId) {
      invalidations.push(queryClient.invalidateQueries({ queryKey: queryKeys.connection(affectedConnectionId) }));
      invalidations.push(queryClient.invalidateQueries({ queryKey: queryKeys.connectionTools(affectedConnectionId) }));
    }
    await Promise.all(invalidations);
  };
  const refreshRobinhood = async () => {
    await Promise.all([
      refresh(),
      queryClient.invalidateQueries({ queryKey: queryKeys.robinhoodConnection }),
      queryClient.invalidateQueries({ queryKey: queryKeys.context }),
    ]);
  };

  const action = useMutation({
    mutationFn: async (input: { kind: "toggle" | "test" | "delete"; id: string; enabled?: boolean }) => {
      if (input.kind === "delete") return deleteConnection(input.id);
      if (input.kind === "test") return testConnection(input.id);
      return setConnectionEnabled(input.id, input.enabled ?? false);
    },
    onSuccess: async (_, variables) => {
      if (variables.kind === "delete") {
        setDeleteId(null);
        setDetailId(null);
        toast.success("Connection removed");
      } else if (variables.kind === "test") toast.success("Connection checked");
      await refresh(variables.id);
    },
    onError: (error) => toast.error(apiErrorMessage(error, "The connection could not be updated.")),
  });

  const robinhoodToggle = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) => setConnectionEnabled(id, enabled),
    onSuccess: refreshRobinhood,
    onError: (error) => toast.error(apiErrorMessage(error, "Robinhood could not be updated.")),
  });
  const robinhoodDisconnect = useMutation({
    mutationFn: () => disconnectRobinhoodConnection(),
    onSuccess: async () => {
      setDisconnectRobinhoodOpen(false);
      setRobinhoodOpen(false);
      toast.success("Robinhood disconnected");
      await refreshRobinhood();
    },
    onError: (error) => toast.error(apiErrorMessage(error, "Robinhood could not be disconnected.")),
  });
  const robinhoodTest = useMutation({
    mutationFn: (id: string) => testConnection(id),
    onSuccess: async () => {
      toast.success("Robinhood connection checked");
      await refreshRobinhood();
    },
    onError: (error) => toast.error(apiErrorMessage(error, "Robinhood could not be reached.")),
  });
  const robinhoodDiscover = useMutation({
    mutationFn: (id: string) => discoverConnection(id),
    onSuccess: async () => {
      toast.success("Robinhood tool discovery refreshed");
      await refreshRobinhood();
    },
    onError: (error) => toast.error(apiErrorMessage(error, "Robinhood tools could not be rediscovered.")),
  });
  const genericDiscover = useMutation({
    mutationFn: (id: string) => discoverConnection(id),
    onSuccess: async (_, id) => {
      toast.success("Tool discovery refreshed");
      await refresh(id);
    },
    onError: (error) => toast.error(apiErrorMessage(error, "Tools could not be rediscovered.")),
  });
  /** Mutually exclusive maintenance operations must not run concurrently. */
  const maintenanceBusy =
    robinhoodTest.isPending ||
    robinhoodDiscover.isPending ||
    robinhoodToggle.isPending ||
    action.isPending ||
    genericDiscover.isPending ||
    catalogBusy !== null;

  async function beginCatalog(catalog: Catalog, credential?: Record<string, unknown>, reconnect = false) {
    setCatalogBusy(catalog.key);
    try {
      const result = await connectCatalogConnection(catalog.key, {
        ...(credential ? { auth: credential } : {}),
        ...(reconnect ? { reconnect: true } : {}),
      });
      const record = result && typeof result === "object" ? (result as Record<string, unknown>) : {};
      const authorizationUrl = typeof record["authorizationUrl"] === "string" ? record["authorizationUrl"] : undefined;
      if (authorizationUrl) {
        window.location.assign(authorizationUrl);
        return;
      }
      if (catalog.key === "robinhood_trading") {
        toast.success("Robinhood is already connected");
        await refreshRobinhood();
        return;
      }
      const parsed = detailSchema.parse(result);
      if (record["requiresOAuth"] === true) {
        const oauth = await startConnectionOAuth<{ authorizationUrl?: string }>(parsed.connection.id, {
          enableAfterConnect: true,
        });
        if (!oauth.authorizationUrl) throw new Error("Authorization URL missing");
        window.location.assign(oauth.authorizationUrl);
        return;
      }
      await setConnectionEnabled(parsed.connection.id, true);
      toast.success(`${catalog.displayName} connected`);
      await refresh();
    } catch (error) {
      toast.error(apiErrorMessage(error, "The connection could not be started."));
      await refresh();
    } finally {
      setCatalogBusy(null);
    }
  }

  if (connectionsQuery.isPending) return <ConnectionsSkeleton />;
  if (connectionsQuery.isError || !connectionsQuery.data) {
    return (
      <Card className="border-destructive/25">
        <CardContent className="flex flex-col items-start gap-3 pt-5 sm:pt-6">
          <CircleAlert className="text-destructive size-5" aria-hidden />
          <div>
            <strong>Connections could not be loaded</strong>
            <p className="text-muted-foreground mt-1 text-sm">Try again when the service is available.</p>
          </div>
          <Button variant="outline" onClick={() => void connectionsQuery.refetch()}>
            <RefreshCw />
            Retry
          </Button>
        </CardContent>
      </Card>
    );
  }

  const data = connectionsQuery.data;
  const custom = data.connections.filter((connection) => connection.source === "custom");
  const attentionCount =
    data.attention.needsReview +
    data.attention.refreshRequired +
    data.attention.setupExpired +
    data.attention.unhealthy;

  return (
    <div className="grid gap-6">
      {attentionCount > 0 ? <AttentionSummary attention={data.attention} /> : null}

      <section aria-labelledby="recommended-connections" className="grid gap-3">
        <div>
          <h2 id="recommended-connections" className="text-lg font-semibold tracking-[-0.025em]">
            Recommended for Archer
          </h2>
          <p className="text-muted-foreground mt-1 text-sm">
            Source-controlled integrations with reviewed access boundaries.
          </p>
        </div>
        <div className="grid gap-4 xl:grid-cols-3">
          {data.catalog.map((catalog) => {
            const generic = data.connections.find((connection) => connection.catalogKey === catalog.key);
            const robinhood = catalog.key === "robinhood_trading" ? data.robinhood : null;
            const record = generic ?? robinhood;
            const operationalState = record?.operationalState ?? null;
            const status = displayStatusForOperationalState(
              operationalState,
              generic?.status ?? robinhood?.status ?? "not_configured",
            );
            const connectionStatus = generic?.connectionStatus ?? robinhood?.connectionStatus;
            const enabled = generic?.enabled ?? robinhood?.enabled ?? false;
            const canEnable = Boolean(generic?.availableActions.enable ?? robinhood?.availableActions.enable);
            const canDisable = Boolean(generic?.availableActions.disable ?? robinhood?.availableActions.disable);
            const busy = maintenanceBusy || catalogBusy === catalog.key;
            const liveMetrics =
              robinhood && (robinhood.lastDiscoveredAt || robinhood.operationalState === "ready_disabled" || robinhood.operationalState === "ready_enabled")
                ? `${robinhood.discoveredToolCount ?? 0} tools discovered · ${robinhood.eligibleReadToolCount ?? 0} eligible reads · ${robinhood.approvedReadToolCount ?? 0} approved`
                : robinhood
                  ? `${catalog.policyReviewedReadToolCount ?? catalog.allowedTools.length} Robinhood read tools supported by Archer policy · live tools not discovered yet`
                  : catalog.allowedTools.length > 0
                    ? `${catalog.allowedTools.length} reviewed tools`
                    : "Application-controlled capabilities";
            return (
              <Card key={catalog.key} className="flex min-h-[280px] flex-col overflow-hidden">
                <CardHeader className="pb-4">
                  <div className="flex items-start justify-between gap-3">
                    <span className="bg-primary/10 text-primary grid size-10 place-items-center rounded-xl" aria-hidden>
                      {catalog.key === "robinhood_trading" ? (
                        <ShieldCheck />
                      ) : catalog.key === "dune" ? (
                        <Database />
                      ) : (
                        <Server />
                      )}
                    </span>
                    {status ? (
                      <ConnectionStatusBadge status={status} enabled={enabled} />
                    ) : (
                      <Badge variant="secondary">Not configured</Badge>
                    )}
                  </div>
                  <CardTitle className="pt-2">{catalog.displayName}</CardTitle>
                  <CardDescription>
                    {catalog.publisher} ·{" "}
                    {catalog.indicator === "official_domain" ? "Official domain" : "Archer reviewed"}
                  </CardDescription>
                </CardHeader>
                <CardContent className="flex flex-1 flex-col gap-4">
                  <p className="text-muted-foreground text-sm leading-relaxed">{catalog.purpose}</p>
                  {(() => {
                    const connectionId = generic?.id ?? robinhood?.id;
                    const usage = connectionId ? data.usage[connectionId] : undefined;
                    return connectionId ? <ConnectionUsageStrip usage={usage} /> : null;
                  })()}
                  <div className="text-muted-foreground mt-auto grid gap-1.5 text-xs">
                    <span>{catalog.category}</span>
                    <span>{authLabel(catalog.defaultAuthType)}</span>
                    <span>{liveMetrics}</span>
                    <span>{catalog.dataAccessSummary}</span>
                    <span>{catalog.disclosure}</span>
                  </div>
                  <div className="border-border/50 flex items-center justify-between border-t pt-4">
                    {canEnable || canDisable ? (
                      <label className="flex items-center gap-2 text-sm font-medium">
                        <Switch
                          checked={enabled}
                          disabled={busy}
                          aria-label={`${enabled ? "Disable" : "Enable"} ${catalog.displayName}`}
                          onCheckedChange={(checked) => {
                            if (catalog.key === "robinhood_trading" && robinhood)
                              robinhoodToggle.mutate({ id: robinhood.id, enabled: checked });
                            else if (generic) action.mutate({ kind: "toggle", id: generic.id, enabled: checked });
                          }}
                        />
                        {enabled ? "Enabled" : "Disabled"}
                      </label>
                    ) : (
                      <Button
                        size="sm"
                        disabled={busy || status === "connecting" || status === "verifying"}
                        onClick={() => {
                          if (catalog.key === "robinhood_trading" && robinhood) {
                            if (status === "unhealthy" || status === "error" || status === "refresh_required") {
                              if (status === "refresh_required") {
                                const robinhoodCatalog = data.catalog.find(
                                  (entry) => entry.key === "robinhood_trading",
                                );
                                if (robinhoodCatalog) void beginCatalog(robinhoodCatalog, undefined, true);
                              } else {
                                robinhoodTest.mutate(robinhood.id);
                              }
                            } else if (status === "discovery_required") {
                              robinhoodDiscover.mutate(robinhood.id);
                            } else {
                              setRobinhoodOpen(true);
                            }
                            return;
                          }
                          if (generic) {
                            if (status === "unhealthy" || status === "error" || status === "refresh_required") {
                              if (status === "refresh_required") setDetailId(generic.id);
                              else action.mutate({ kind: "test", id: generic.id });
                            } else if (status === "discovery_required") {
                              genericDiscover.mutate(generic.id);
                            } else if (status === "needs_review" || status === "no_eligible_tools") {
                              setDetailId(generic.id);
                            } else if (connectionStatus === "revoked") {
                              void beginCatalog(catalog);
                            } else {
                              setDetailId(generic.id);
                            }
                            return;
                          }
                          if (catalog.key === "dune") setDuneSetupOpen(true);
                          else void beginCatalog(catalog);
                        }}
                      >
                        {connectionActionLabel(status)}
                      </Button>
                    )}
                    {generic ? (
                      <Button variant="ghost" size="sm" onClick={() => setDetailId(generic.id)}>
                        Details
                      </Button>
                    ) : null}
                    {robinhood ? (
                      <Button variant="ghost" size="sm" onClick={() => setRobinhoodOpen(true)}>
                        Details
                      </Button>
                    ) : null}
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      </section>

      <section aria-labelledby="custom-connections" className="grid gap-3">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h2 id="custom-connections" className="text-lg font-semibold tracking-[-0.025em]">
              Your MCP endpoints
            </h2>
            <p className="text-muted-foreground mt-1 text-sm">
              Only explicitly reviewed read tools can be used by Archer.
            </p>
          </div>
          <Button onClick={() => setSetupOpen(true)} disabled={data.connections.length >= data.limits.saved}>
            <Plus />
            Add MCP endpoint
          </Button>
        </div>
        {custom.length === 0 ? (
          <Card className="border-dashed">
            <CardContent className="grid place-items-center gap-3 py-12 text-center">
              <span className="bg-secondary text-muted-foreground grid size-12 place-items-center rounded-2xl">
                <Cable aria-hidden />
              </span>
              <div>
                <strong>No custom MCP endpoints</strong>
                <p className="text-muted-foreground mt-1 max-w-md text-sm">
                  Connect a trusted remote MCP server to give Archer access to additional read-only data.
                </p>
              </div>
              <Button
                variant="outline"
                disabled={data.connections.length >= data.limits.saved}
                onClick={() => setSetupOpen(true)}
              >
                <Plus />
                Add MCP endpoint
              </Button>
            </CardContent>
          </Card>
        ) : (
          <div className="grid gap-3">
            {custom.map((connection) => (
              <ConnectionCard
                key={connection.id}
                name={connection.displayName}
                status={displayStatusForOperationalState(connection.operationalState, connection.status)}
                enabled={connection.enabled}
                endpointOrigin={connection.endpointOrigin}
                authentication={authLabel(connection.authType)}
                approvedReadToolCount={connection.approvedReadToolCount}
                changedToolCount={connection.changedToolCount}
                {...(connection.discoveredToolCount !== undefined
                  ? { discoveredToolCount: connection.discoveredToolCount }
                  : {})}
                {...(connection.eligibleReadToolCount !== undefined
                  ? { eligibleReadToolCount: connection.eligibleReadToolCount }
                  : {})}
                canEnable={connection.availableActions.enable}
                canDisable={connection.availableActions.disable}
                {...(data.usage[connection.id] ? { usage: data.usage[connection.id] } : {})}
                busy={maintenanceBusy}
                onToggle={(enabled) => action.mutate({ kind: "toggle", id: connection.id, enabled })}
                onConfigure={() => setDetailId(connection.id)}
              />
            ))}
          </div>
        )}
      </section>

      <CustomConnectionDrawer
        open={setupOpen}
        onOpenChange={setSetupOpen}
        onComplete={refresh}
        maxApprovedTools={data.limits.customApprovedTools}
      />
      <RobinhoodDetailDrawer
        key={
          data.robinhood
            ? `${data.robinhood.id}:${data.robinhood.lastDiscoveredAt}:${data.robinhood.discoveredToolCount ?? 0}:${data.robinhood.approvedReadToolCount}:${data.robinhood.changedToolCount}`
            : "robinhood-unconfigured"
        }
        open={robinhoodOpen}
        onOpenChange={setRobinhoodOpen}
        connection={data.robinhood}
        onReconnect={() => {
          const catalog = data.catalog.find((entry) => entry.key === "robinhood_trading");
          if (catalog) void beginCatalog(catalog, undefined, true);
        }}
        onTest={() => {
          if (data.robinhood) robinhoodTest.mutate(data.robinhood.id);
        }}
        testing={robinhoodTest.isPending}
        onDiscover={() => {
          if (data.robinhood) robinhoodDiscover.mutate(data.robinhood.id);
        }}
        discovering={robinhoodDiscover.isPending}
        onToggle={(enabled) => {
          if (data.robinhood) robinhoodToggle.mutate({ id: data.robinhood.id, enabled });
        }}
        toggling={robinhoodToggle.isPending}
        maintenanceBusy={maintenanceBusy}
        onDisconnect={() => setDisconnectRobinhoodOpen(true)}
        onSaved={refresh}
      />
      <ConnectionDetailDrawer
        key={detailQuery.data?.connection.updatedAt ?? detailId ?? "closed"}
        open={Boolean(detailId)}
        onOpenChange={(open) => {
          if (!open) setDetailId(null);
        }}
        {...(detailQuery.data !== undefined ? { detail: detailQuery.data } : {})}
        loading={detailQuery.isPending}
        error={detailQuery.isError}
        onReload={() => void detailQuery.refetch()}
        onRetry={() => {
          if (detailId) action.mutate({ kind: "test", id: detailId });
        }}
        onDelete={() => {
          if (detailId) setDeleteId(detailId);
        }}
        onToolsSaved={refresh}
        maintenanceBusy={maintenanceBusy}
        maxApprovedTools={data.limits.customApprovedTools}
      />
      <Dialog
        open={Boolean(deleteId)}
        onOpenChange={(open) => {
          if (!open) setDeleteId(null);
        }}
      >
        <DialogPopup>
          <DialogTitle>Remove this connection?</DialogTitle>
          <DialogDescription>
            Archer will revoke local credentials and stop using this source in future runs. Existing run history keeps a
            credential-free provenance snapshot.
          </DialogDescription>
          <div className="mt-2 flex justify-end gap-2">
            <DialogClose render={<Button variant="outline">Cancel</Button>} />
            <Button
              variant="destructive"
              disabled={action.isPending}
              onClick={() => {
                if (deleteId) action.mutate({ kind: "delete", id: deleteId });
              }}
            >
              <Trash2 />
              Remove connection
            </Button>
          </div>
        </DialogPopup>
      </Dialog>
      <Dialog open={disconnectRobinhoodOpen} onOpenChange={setDisconnectRobinhoodOpen}>
        <DialogPopup>
          <DialogTitle>Disconnect Robinhood?</DialogTitle>
          <DialogDescription>
            This revokes Archer’s locally stored Robinhood credentials and disables brokerage automations. It does not
            affect Robinhood Chain automations. Turning off the connection without disconnecting does not revoke credentials.
          </DialogDescription>
          <div className="mt-2 flex justify-end gap-2">
            <DialogClose render={<Button variant="outline">Cancel</Button>} />
            <Button
              variant="destructive"
              disabled={robinhoodDisconnect.isPending}
              onClick={() => robinhoodDisconnect.mutate()}
            >
              <Trash2 />
              Disconnect
            </Button>
          </div>
        </DialogPopup>
      </Dialog>
      <Dialog
        open={duneSetupOpen}
        onOpenChange={(open) => {
          setDuneSetupOpen(open);
          if (!open) setDuneApiKey("");
        }}
      >
        <DialogPopup>
          <DialogTitle>Connect Dune Analytics</DialogTitle>
          <DialogDescription>
            Choose OAuth, or store a Dune API key in Archer’s encrypted credential envelope. Only source-reviewed read
            tools can be exposed.
          </DialogDescription>
          <div className="grid gap-4 pt-2">
            <Button
              disabled={catalogBusy === "dune"}
              onClick={() => {
                const catalog = data.catalog.find((entry) => entry.key === "dune");
                if (catalog) {
                  setDuneSetupOpen(false);
                  void beginCatalog(catalog);
                }
              }}
            >
              <ShieldCheck />
              Continue with OAuth
            </Button>
            <div className="text-muted-foreground relative text-center text-xs">
              <span className="bg-popover relative z-10 px-2">or use an API key</span>
              <span className="bg-border absolute inset-x-0 top-1/2 h-px" />
            </div>
            <Field label="Dune API key" htmlFor="dune-api-key">
              <Input
                id="dune-api-key"
                type="password"
                autoComplete="off"
                maxLength={16384}
                value={duneApiKey}
                onChange={(event) => setDuneApiKey(event.target.value)}
              />
            </Field>
            <Button
              variant="outline"
              disabled={!duneApiKey || catalogBusy === "dune"}
              onClick={() => {
                const catalog = data.catalog.find((entry) => entry.key === "dune");
                if (catalog) {
                  const token = duneApiKey;
                  setDuneApiKey("");
                  setDuneSetupOpen(false);
                  void beginCatalog(catalog, { type: "api_key_header", headerName: "x-dune-api-key", token });
                }
              }}
            >
              Connect with API key
            </Button>
          </div>
        </DialogPopup>
      </Dialog>
    </div>
  );
}

function AttentionSummary({
  attention,
}: {
  attention: { needsReview: number; refreshRequired: number; setupExpired: number; unhealthy: number };
}) {
  const items = [
    attention.needsReview
      ? `${attention.needsReview} connection${attention.needsReview === 1 ? "" : "s"} need tool review`
      : null,
    attention.refreshRequired
      ? `${attention.refreshRequired} credential${attention.refreshRequired === 1 ? "" : "s"} must be refreshed`
      : null,
    attention.setupExpired
      ? `${attention.setupExpired} connection setup${attention.setupExpired === 1 ? "" : "s"} expired`
      : null,
    attention.unhealthy ? `${attention.unhealthy} connection${attention.unhealthy === 1 ? "" : "s"} unavailable` : null,
  ].filter((item): item is string => Boolean(item));
  return (
    <div className="bg-amber-500/8 flex items-start gap-3 rounded-2xl border border-amber-500/25 p-4" role="status">
      <AlertTriangle className="mt-0.5 size-5 shrink-0 text-amber-400" aria-hidden />
      <div>
        <strong className="text-sm">Connections need attention</strong>
        <ul className="text-muted-foreground mt-1 grid gap-0.5 text-sm">
          {items.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function ConnectionsSkeleton() {
  return (
    <div className="grid gap-6" aria-label="Loading connections">
      <div className="bg-secondary/60 h-20 animate-pulse rounded-2xl" />
      <div className="grid gap-4 xl:grid-cols-3">
        {[0, 1, 2].map((item) => (
          <div className="bg-secondary/50 h-72 animate-pulse rounded-2xl" key={item} />
        ))}
      </div>
    </div>
  );
}

function RobinhoodDetailDrawer({
  open,
  onOpenChange,
  connection,
  onReconnect,
  onTest,
  testing,
  onDiscover,
  discovering,
  onToggle,
  toggling,
  maintenanceBusy,
  onDisconnect,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  connection: RobinhoodConnection | null;
  onReconnect: () => void;
  onTest: () => void;
  testing: boolean;
  onDiscover: () => void;
  discovering: boolean;
  onToggle: (enabled: boolean) => void;
  toggling: boolean;
  maintenanceBusy: boolean;
  onDisconnect: () => void;
  onSaved: () => Promise<void>;
}) {
  const visibleTools = useMemo(
    () => connection?.tools.filter((tool) => tool.reviewable ?? tool.risk === "read") ?? [],
    [connection?.tools],
  );
  const approvedSelection = () =>
    new Set(visibleTools.filter((tool) => tool.permission === "allow_read").map((tool) => tool.name));
  const [selected, setSelected] = useState<Set<string>>(approvedSelection);
  const changeOpen = (nextOpen: boolean) => {
    if (!nextOpen) setSelected(approvedSelection());
    onOpenChange(nextOpen);
  };
  const review = useMutation({
    mutationFn: () => {
      if (!connection) throw new Error("Robinhood is not configured");
      return updateToolPermissions(connection.id, {
        tools: visibleTools.map((tool) => ({
          name: tool.name,
          permission: selected.has(tool.name) ? "allow_read" : "blocked",
          reviewedFingerprint: tool.discoveredFingerprint,
        })),
      });
    },
    onSuccess: async () => {
      toast.success("Robinhood tool review saved");
      await onSaved();
    },
    onError: (error) => toast.error(apiErrorMessage(error, "Robinhood tool review could not be saved.")),
  });
  const operationalState = connection?.operationalState ?? null;
  const displayStatus = displayStatusForOperationalState(
    operationalState,
    connection?.status ?? "not_configured",
  );
  const canEnable = Boolean(connection?.availableActions.enable);
  const canDisable = Boolean(connection?.availableActions.disable);
  const credentialLabel =
    connection?.credentialState === "refresh_required"
      ? "OAuth 2.0 · Refresh required"
      : connection?.credentialState === "missing"
        ? "OAuth 2.0 · Not configured"
        : connection?.credentialState === "revoked"
          ? "OAuth 2.0 · Revoked"
          : "OAuth 2.0 · Configured";
  const failed = Boolean(connection?.lastErrorCode) && connection?.operationalState !== "ready_disabled";
  return (
    <Drawer open={open} onOpenChange={changeOpen}>
      <DrawerContent className="sm:inset-y-0 sm:left-auto sm:right-0 sm:w-[min(100%,34rem)] sm:rounded-none sm:rounded-l-2xl">
        <DrawerCloseButton />
        <DrawerHeader>
          <DrawerTitle>Robinhood Trading</DrawerTitle>
          <DrawerDescription>
            Brokerage access is specialized; financial actions remain behind Archer previews, policy, and approval.
          </DrawerDescription>
        </DrawerHeader>
        <div className="overflow-y-auto px-5 pb-5 sm:px-6">
          {!connection ? (
            <p className="text-muted-foreground text-sm">Robinhood is not configured.</p>
          ) : (
            <div className="grid gap-5">
              <div className="border-border/60 grid gap-3 rounded-xl border p-4">
                <div className="flex items-center justify-between gap-3">
                  <strong>{connection.displayName}</strong>
                  <ConnectionStatusBadge status={displayStatus} enabled={connection.enabled} />
                </div>
                <dl className="text-muted-foreground grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-xs">
                  <dt>Source</dt>
                  <dd className="text-foreground text-right">Robinhood · Official domain</dd>
                  <dt>Endpoint</dt>
                  <dd className="text-foreground break-all text-right">
                    {connection.endpointUrl ?? connection.endpointOrigin ?? "Robinhood MCP endpoint"}
                  </dd>
                  <dt>Authentication</dt>
                  <dd className="text-foreground text-right">{credentialLabel}</dd>
                  <dt>Server</dt>
                  <dd className="text-foreground text-right">
                    {connection.serverName
                      ? `${connection.serverName}${connection.serverVersion ? ` · ${connection.serverVersion}` : ""}`
                      : "Not reported"}
                  </dd>
                  <dt>Protocol</dt>
                  <dd className="text-foreground text-right">{connection.protocolVersion ?? "Not negotiated"}</dd>
                  <dt>Last check</dt>
                  <dd className="text-foreground text-right">
                    {connection.lastTestedAt ? new Date(connection.lastTestedAt).toLocaleString() : "Not checked"}
                  </dd>
                  <dt>Last healthy</dt>
                  <dd className="text-foreground text-right">
                    {connection.lastHealthyAt ? new Date(connection.lastHealthyAt).toLocaleString() : "Not checked"}
                  </dd>
                  <dt>Last discovery</dt>
                  <dd className="text-foreground text-right">
                    {connection.lastDiscoveredAt
                      ? new Date(connection.lastDiscoveredAt).toLocaleString()
                      : "Not performed"}
                  </dd>
                  <dt>Last used</dt>
                  <dd className="text-foreground text-right">
                    {connection.lastUsedAt ? new Date(connection.lastUsedAt).toLocaleString() : "Not used"}
                  </dd>
                </dl>
                {failed ? (
                  <div
                    className="border-destructive/25 bg-destructive/5 grid gap-1.5 rounded-xl border p-3 text-xs"
                    role="alert"
                  >
                    <strong className="text-sm">Connection failure</strong>
                    <p className="text-muted-foreground">
                      Archer has credentials for Robinhood, but the Trading MCP connection could not be completed.
                    </p>
                    <dl className="text-muted-foreground grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
                      {connection.lastErrorCode ? (
                        <>
                          <dt>Failure</dt>
                          <dd className="text-foreground text-right">{connection.lastErrorCode}</dd>
                        </>
                      ) : null}
                      {connection.lastErrorPhase ? (
                        <>
                          <dt>Phase</dt>
                          <dd className="text-foreground text-right">{connection.lastErrorPhase}</dd>
                        </>
                      ) : null}
                      {connection.lastErrorHttpStatus !== null &&
                      connection.lastErrorHttpStatus !== undefined ? (
                        <>
                          <dt>HTTP status</dt>
                          <dd className="text-foreground text-right">{connection.lastErrorHttpStatus}</dd>
                        </>
                      ) : null}
                      {connection.lastErrorAt ? (
                        <>
                          <dt>Last attempt</dt>
                          <dd className="text-foreground text-right">
                            {new Date(connection.lastErrorAt).toLocaleString()}
                          </dd>
                        </>
                      ) : null}
                    </dl>
                  </div>
                ) : null}
                <div className="border-border/50 grid grid-cols-2 gap-2 border-t pt-3">
                  <div>
                    <dt className="text-muted-foreground text-xs">Archer policy</dt>
                    <dd className="text-foreground text-sm font-semibold">
                      {connection.policyReviewedReadToolCount ?? 0} supported read tools
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground text-xs">Live discovery</dt>
                    <dd className="text-foreground text-sm font-semibold">
                      {connection.discoveredToolCount ?? 0} tools discovered
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground text-xs">Eligible reads</dt>
                    <dd className="text-foreground text-sm font-semibold">{connection.eligibleReadToolCount ?? 0}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground text-xs">Approved reads</dt>
                    <dd className="text-foreground text-sm font-semibold">{connection.approvedReadToolCount ?? 0}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground text-xs">Changed or removed</dt>
                    <dd className="text-foreground text-sm font-semibold">{connection.changedToolCount ?? 0}</dd>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant={operationalState === "unavailable" ? "default" : "outline"}
                    size="sm"
                    disabled={testing || maintenanceBusy}
                    onClick={onTest}
                  >
                    {testing ? <LoaderCircle className="animate-spin" /> : <RefreshCw />}
                    {operationalState === "unavailable" || operationalState === "discovery_required"
                      ? "Retry connection"
                      : "Test connection"}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={discovering || maintenanceBusy}
                    onClick={onDiscover}
                  >
                    {discovering ? <LoaderCircle className="animate-spin" /> : <RefreshCw />}Rediscover tools
                  </Button>
                  {canEnable || canDisable ? (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={toggling || maintenanceBusy}
                      onClick={() => onToggle(!connection.enabled)}
                    >
                      {connection.enabled ? "Disable" : "Enable"}
                    </Button>
                  ) : null}
                  <Button
                    variant={operationalState === "refresh_required" ? "default" : "outline"}
                    size="sm"
                    disabled={maintenanceBusy}
                    onClick={onReconnect}
                  >
                    <ShieldCheck />
                    {operationalState === "refresh_required" ? "Reconnect Robinhood" : "Reconnect credentials"}
                  </Button>
                </div>
              </div>
              <div>
                <h3 className="text-sm font-semibold">Reviewed read tools</h3>
                <div className="mt-3 grid gap-2">
                  {visibleTools.length === 0 ? (
                    <p className="text-muted-foreground text-sm">
                      {connection.lastDiscoveredAt
                        ? "No Archer-eligible read tools were found in the live discovery."
                        : "Tools appear after a successful connection."}
                    </p>
                  ) : (
                    visibleTools.map((tool) => {
                      const eligible = tool.risk === "read" && tool.driftStatus !== "removed";
                      return (
                        <label
                          className="border-border/50 flex items-start gap-3 rounded-xl border p-3"
                          key={tool.name}
                        >
                          <input
                            type="checkbox"
                            className="mt-1"
                            disabled={!eligible}
                            checked={eligible && selected.has(tool.name)}
                            onChange={(event) =>
                              setSelected((current) => {
                                const next = new Set(current);
                                if (event.target.checked) next.add(tool.name);
                                else next.delete(tool.name);
                                return next;
                              })
                            }
                          />
                          <span className="min-w-0">
                            <span className="flex flex-wrap items-center gap-2">
                              <strong className="text-sm">{tool.name.replace(/[_-]+/g, " ")}</strong>
                              <Badge variant={tool.driftStatus === "approved" ? "default" : "destructive"}>
                                {tool.driftStatus}
                              </Badge>
                              <Badge variant="secondary">{tool.risk === "read" ? "Read" : "Blocked"}</Badge>
                            </span>
                            <ToolPolicyDetails tool={tool} />
                          </span>
                        </label>
                      );
                    })
                  )}
                </div>
              </div>
              {visibleTools.length > 0 ? (
                <Button size="sm" disabled={review.isPending || maintenanceBusy} onClick={() => review.mutate()}>
                  <ShieldCheck />
                  Save exact-fingerprint review
                </Button>
              ) : null}
              <Button
                variant="ghost"
                className="text-destructive hover:text-destructive justify-self-start"
                onClick={onDisconnect}
              >
                <Trash2 />
                Disconnect credentials
              </Button>
            </div>
          )}
        </div>
      </DrawerContent>
    </Drawer>
  );
}

export function ConnectionDetailDrawer({
  open,
  onOpenChange,
  detail,
  loading,
  error,
  onReload,
  onRetry,
  onDelete,
  onToolsSaved,
  maintenanceBusy,
  maxApprovedTools,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  detail?: { connection: Connection; tools: Tool[] };
  loading: boolean;
  error: boolean;
  onReload: () => void;
  onRetry: () => void;
  onDelete: () => void;
  onToolsSaved: () => Promise<void>;
  maintenanceBusy: boolean;
  maxApprovedTools: number;
}) {
  const connection = detail?.connection;
  const [displayName, setDisplayName] = useState(() => connection?.displayName ?? "");
  const [endpointUrl, setEndpointUrl] = useState(() => connection?.endpointUrl ?? "");
  const [credentialMode, setCredentialMode] = useState<"keep" | AuthKind>("keep");
  const [secret, setSecret] = useState("");
  const [headerName, setHeaderName] = useState<"X-API-Key" | "x-dune-api-key">(() =>
    connection?.catalogKey === "dune" || connection?.authHeaderName === "x-dune-api-key"
      ? "x-dune-api-key"
      : "X-API-Key",
  );
  const [oauthIssuer, setOauthIssuer] = useState(() => connection?.oauthIssuer ?? "");
  const [oauthScopes, setOauthScopes] = useState(() => connection?.oauthScopes.join(" ") ?? "");
  const configure = useMutation({
    mutationFn: async (kind: "save" | "discover" | "reconnect" | "toggle") => {
      if (!detail) return;
      if (kind === "discover") return discoverConnection(detail.connection.id);
      if (kind === "reconnect") {
        const connectionId = detail.connection.catalogKey
          ? detailSchema.parse(await connectCatalogConnection(detail.connection.catalogKey, {})).connection.id
          : detail.connection.id;
        const oauth = await startConnectionOAuth<{ authorizationUrl?: string }>(connectionId, {
          enableAfterConnect: detail.connection.enabled,
        });
        if (!oauth.authorizationUrl) throw new Error("Authorization URL missing");
        window.location.assign(oauth.authorizationUrl);
        return;
      }
      if (kind === "toggle") return setConnectionEnabled(detail.connection.id, !detail.connection.enabled);
      const body: Record<string, unknown> = {};
      if (displayName.trim() !== detail.connection.displayName) body["displayName"] = displayName.trim();
      if (detail.connection.source === "custom" && endpointUrl !== detail.connection.endpointUrl)
        body["endpointUrl"] = endpointUrl;
      if (credentialMode !== "keep") {
        body["auth"] =
          credentialMode === "none"
            ? { type: "none" }
            : credentialMode === "oauth2"
              ? {
                  type: "oauth2",
                  ...(detail.connection.source === "custom" && oauthIssuer.trim()
                    ? { issuer: oauthIssuer.trim() }
                    : {}),
                  scopes:
                    detail.connection.source === "custom"
                      ? oauthScopes
                          .split(/\s+/)
                          .map((scope) => scope.trim())
                          .filter(Boolean)
                      : [],
                }
              : credentialMode === "bearer"
                ? { type: "bearer", token: secret }
                : { type: "api_key_header", headerName, token: secret };
      }
      if (Object.keys(body).length === 0) return;
      if (detail.connection.catalogKey && credentialMode !== "keep") {
        const reconciled = detailSchema.parse(
          await connectCatalogConnection(detail.connection.catalogKey, { auth: body["auth"] }),
        );
        if (body["displayName"] !== undefined) {
          await updateConnection(reconciled.connection.id, { displayName: body["displayName"] });
        }
        if (credentialMode === "oauth2") {
          const oauth = await startConnectionOAuth<{ authorizationUrl?: string }>(reconciled.connection.id, {
            enableAfterConnect: false,
          });
          if (!oauth.authorizationUrl) throw new Error("Authorization URL missing");
          window.location.assign(oauth.authorizationUrl);
        }
        return;
      }
      await updateConnection(detail.connection.id, body);
      if (credentialMode === "oauth2") {
        const oauth = await startConnectionOAuth<{ authorizationUrl?: string }>(detail.connection.id, {
          enableAfterConnect: false,
        });
        if (!oauth.authorizationUrl) throw new Error("Authorization URL missing");
        window.location.assign(oauth.authorizationUrl);
      }
    },
    onSuccess: async (_, kind) => {
      if (kind === "save") toast.success("Connection configuration saved");
      if (kind === "discover") toast.success("Tool discovery refreshed");
      if (kind === "toggle") toast.success(detail?.connection.enabled ? "Connection disabled" : "Connection enabled");
      setCredentialMode("keep");
      setSecret("");
      await onToolsSaved();
    },
    onError: (error) => toast.error(apiErrorMessage(error, "The connection configuration could not be updated.")),
  });
  const validSecret =
    credentialMode === "keep" || credentialMode === "none" || credentialMode === "oauth2" || secret.length > 0;
  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent className="sm:inset-y-0 sm:left-auto sm:right-0 sm:w-[min(100%,34rem)] sm:rounded-none sm:rounded-l-2xl">
        <DrawerCloseButton />
        <DrawerHeader>
          <DrawerTitle>Connection details</DrawerTitle>
          <DrawerDescription>Connectivity, credentials, and the exact reviewed read surface.</DrawerDescription>
        </DrawerHeader>
        <div className="overflow-y-auto px-5 pb-5 sm:px-6">
          {error ? (
            <div className="border-destructive/25 grid gap-3 rounded-xl border p-4" role="alert">
              <div>
                <strong className="text-sm">Connection details could not be loaded</strong>
                <p className="text-muted-foreground mt-1 text-xs">Try loading this connection again.</p>
              </div>
              <Button variant="outline" size="sm" className="justify-self-start" onClick={onReload}>
                <RefreshCw />
                Retry
              </Button>
            </div>
          ) : loading || !detail ? (
            <div className="bg-secondary/60 h-48 animate-pulse rounded-xl" />
          ) : (
            <div className="grid gap-5">
              <div className="border-border/60 grid gap-3 rounded-xl border p-4">
                <div className="flex items-center justify-between gap-3">
                  <strong>{detail.connection.displayName}</strong>
                  <ConnectionStatusBadge
                    status={displayStatusForOperationalState(
                      detail.connection.operationalState,
                      detail.connection.status,
                    )}
                    enabled={detail.connection.enabled}
                  />
                </div>
                <dl className="text-muted-foreground grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-xs">
                  <dt>Source</dt>
                  <dd className="text-foreground text-right">{detail.connection.publisher ?? "Custom endpoint"}</dd>
                  <dt>Endpoint</dt>
                  <dd className="text-foreground break-all text-right">{detail.connection.endpointUrl}</dd>
                  <dt>Authentication</dt>
                  <dd className="text-foreground text-right">
                    {authLabel(detail.connection.authType)}
                    {detail.connection.authType === "none"
                      ? ""
                      : detail.connection.credentialState === "refresh_required"
                        ? " · Refresh required"
                        : detail.connection.credentialState === "missing"
                          ? " · Not configured"
                          : " · Configured"}
                  </dd>
                  <dt>Server</dt>
                  <dd className="text-foreground text-right">
                    {detail.connection.serverName
                      ? `${detail.connection.serverName}${detail.connection.serverVersion ? ` · ${detail.connection.serverVersion}` : ""}`
                      : "Not reported"}
                  </dd>
                  <dt>Protocol</dt>
                  <dd className="text-foreground text-right">
                    {detail.connection.protocolVersion ?? "Not negotiated"}
                  </dd>
                  <dt>Last check</dt>
                  <dd className="text-foreground text-right">
                    {detail.connection.lastTestedAt
                      ? new Date(detail.connection.lastTestedAt).toLocaleString()
                      : "Not checked"}
                  </dd>
                  <dt>Last healthy</dt>
                  <dd className="text-foreground text-right">
                    {detail.connection.lastHealthyAt
                      ? new Date(detail.connection.lastHealthyAt).toLocaleString()
                      : "Not checked"}
                  </dd>
                  <dt>Last discovery</dt>
                  <dd className="text-foreground text-right">
                    {detail.connection.lastDiscoveredAt
                      ? new Date(detail.connection.lastDiscoveredAt).toLocaleString()
                      : "Not performed"}
                  </dd>
                  <dt>Last use</dt>
                  <dd className="text-foreground text-right">
                    {detail.connection.lastUsedAt
                      ? new Date(detail.connection.lastUsedAt).toLocaleString()
                      : "Not used"}
                  </dd>
                  <dt>Discovered tools</dt>
                  <dd className="text-foreground text-right">
                    {detail.connection.discoveredToolCount ?? detail.tools.length}
                  </dd>
                  <dt>Eligible reads</dt>
                  <dd className="text-foreground text-right">
                    {detail.connection.eligibleReadToolCount ??
                      detail.tools.filter((tool) => tool.risk === "read" && tool.driftStatus !== "removed").length}
                  </dd>
                  <dt>Approved reads</dt>
                  <dd className="text-foreground text-right">
                    {detail.connection.approvedReadToolCount ??
                      detail.tools.filter((tool) => tool.enabled && tool.permission === "allow_read").length}
                  </dd>
                  <dt>Changed or removed</dt>
                  <dd className="text-foreground text-right">
                    {detail.connection.changedToolCount ??
                      detail.tools.filter(
                        (tool) =>
                          tool.driftStatus === "changed" ||
                          tool.driftStatus === "unreviewed" ||
                          tool.driftStatus === "removed",
                      ).length}
                  </dd>
                </dl>
                {detail.connection.lastErrorCode ? (
                  <div
                    className="border-destructive/25 bg-destructive/5 grid gap-1.5 rounded-xl border p-3 text-xs"
                    role="alert"
                  >
                    <strong className="text-sm">Connection failure</strong>
                    <dl className="text-muted-foreground grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
                      <dt>Failure</dt>
                      <dd className="text-foreground text-right">{detail.connection.lastErrorCode}</dd>
                      {detail.connection.lastErrorPhase ? (
                        <>
                          <dt>Phase</dt>
                          <dd className="text-foreground text-right">{detail.connection.lastErrorPhase}</dd>
                        </>
                      ) : null}
                      {detail.connection.lastErrorHttpStatus !== null &&
                      detail.connection.lastErrorHttpStatus !== undefined ? (
                        <>
                          <dt>HTTP status</dt>
                          <dd className="text-foreground text-right">{detail.connection.lastErrorHttpStatus}</dd>
                        </>
                      ) : null}
                      {detail.connection.lastErrorAt ? (
                        <>
                          <dt>Last attempt</dt>
                          <dd className="text-foreground text-right">
                            {new Date(detail.connection.lastErrorAt).toLocaleString()}
                          </dd>
                        </>
                      ) : null}
                    </dl>
                  </div>
                ) : null}
                <div className="border-border/50 grid gap-3 border-t pt-3">
                  <Field label="Display name" htmlFor="connection-display-name">
                    <Input
                      id="connection-display-name"
                      maxLength={64}
                      value={displayName}
                      onChange={(event) => setDisplayName(event.target.value)}
                    />
                  </Field>
                  {detail.connection.source === "custom" ? (
                    <Field label="MCP endpoint URL" htmlFor="connection-endpoint-url">
                      <Input
                        id="connection-endpoint-url"
                        type="url"
                        maxLength={2048}
                        value={endpointUrl}
                        onChange={(event) => setEndpointUrl(event.target.value)}
                      />
                    </Field>
                  ) : null}
                  {detail.connection.source === "custom" || detail.connection.catalogKey === "dune" ? (
                    <Field label="Replace authentication" htmlFor="connection-auth-mode">
                      <select
                        id="connection-auth-mode"
                        className="border-border/65 bg-card h-10 w-full rounded-xl border px-3 text-sm"
                        value={credentialMode}
                        onChange={(event) => setCredentialMode(event.target.value as typeof credentialMode)}
                      >
                        <option value="keep">Keep current credential</option>
                        {detail.connection.source === "custom" ? <option value="none">No authentication</option> : null}
                        {detail.connection.source === "custom" ? <option value="bearer">Bearer token</option> : null}
                        <option value="api_key_header">API key</option>
                        <option value="oauth2">OAuth 2.0</option>
                      </select>
                    </Field>
                  ) : null}
                  {credentialMode === "oauth2" && detail.connection.source === "custom" ? (
                    <div className="grid gap-3">
                      <Field label="OAuth issuer (optional)" htmlFor="connection-oauth-issuer">
                        <Input
                          id="connection-oauth-issuer"
                          type="url"
                          maxLength={2048}
                          value={oauthIssuer}
                          onChange={(event) => setOauthIssuer(event.target.value)}
                          placeholder="Discovered from the endpoint when omitted"
                        />
                      </Field>
                      <Field label="OAuth scopes (optional)" htmlFor="connection-oauth-scopes">
                        <Input
                          id="connection-oauth-scopes"
                          maxLength={4096}
                          value={oauthScopes}
                          onChange={(event) => setOauthScopes(event.target.value)}
                          placeholder="scope:read another:scope"
                        />
                      </Field>
                    </div>
                  ) : null}
                  {credentialMode === "api_key_header" ? (
                    <Field label="Allowed header" htmlFor="connection-header-name">
                      <select
                        id="connection-header-name"
                        className="border-border/65 bg-card h-10 w-full rounded-xl border px-3 text-sm"
                        value={headerName}
                        disabled={detail.connection.catalogKey === "dune"}
                        onChange={(event) => setHeaderName(event.target.value as typeof headerName)}
                      >
                        {detail.connection.catalogKey !== "dune" ? <option>X-API-Key</option> : null}
                        <option>x-dune-api-key</option>
                      </select>
                    </Field>
                  ) : null}
                  {credentialMode === "bearer" || credentialMode === "api_key_header" ? (
                    <Field
                      label={credentialMode === "bearer" ? "New bearer token" : "New API key"}
                      htmlFor="connection-new-secret"
                    >
                      <Input
                        id="connection-new-secret"
                        type="password"
                        autoComplete="off"
                        maxLength={16384}
                        value={secret}
                        onChange={(event) => setSecret(event.target.value)}
                      />
                    </Field>
                  ) : null}
                  <Button
                    size="sm"
                    disabled={configure.isPending || !displayName.trim() || !validSecret}
                    onClick={() => configure.mutate("save")}
                  >
                    <ShieldCheck />
                    Save configuration
                  </Button>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={configure.isPending || maintenanceBusy}
                    onClick={onRetry}
                  >
                    <RefreshCw />
                    Test
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={configure.isPending || maintenanceBusy}
                    onClick={() => configure.mutate("discover")}
                  >
                    <RefreshCw />
                    Rediscover
                  </Button>
                  {detail.connection.authType === "oauth2" ? (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={configure.isPending || maintenanceBusy}
                      onClick={() => configure.mutate("reconnect")}
                    >
                      <RefreshCw />
                      Reconnect
                    </Button>
                  ) : null}
                  {detail.connection.availableActions.enable || detail.connection.availableActions.disable ? (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={configure.isPending || maintenanceBusy}
                      onClick={() => configure.mutate("toggle")}
                    >
                      {detail.connection.enabled ? "Disable" : "Enable"}
                    </Button>
                  ) : null}
                </div>
              </div>
              <div>
                <h3 className="text-sm font-semibold">Discovered tools</h3>
                <div className="mt-3 grid gap-2">
                  {detail.tools.length === 0 ? (
                    <p className="text-muted-foreground text-sm">No tools discovered yet.</p>
                  ) : (
                    detail.tools.map((tool) => (
                      <div className="border-border/50 rounded-xl border p-3" key={tool.name}>
                        <div className="flex items-start justify-between gap-3">
                          <strong className="text-sm">{tool.name.replace(/[_-]+/g, " ")}</strong>
                          <span className="flex gap-2">
                            <Badge variant="secondary">{tool.risk === "read" ? "Read" : "Blocked"}</Badge>
                            <Badge
                              variant={
                                tool.driftStatus === "approved"
                                  ? "default"
                                  : tool.driftStatus === "changed"
                                    ? "destructive"
                                    : "secondary"
                              }
                            >
                              {tool.driftStatus}
                            </Badge>
                          </span>
                        </div>
                        <ToolPolicyDetails tool={tool} />
                      </div>
                    ))
                  )}
                </div>
              </div>
              {detail.tools.length > 0 ? (
                <ToolReviewList
                  key={`${detail.connection.id}:${detail.connection.updatedAt}`}
                  connectionId={detail.connection.id}
                  tools={detail.tools}
                  {...(detail.connection.source === "custom" ? { maxApprovedTools } : {})}
                  onSaved={onToolsSaved}
                />
              ) : null}
              <Button
                variant="ghost"
                className="text-destructive hover:text-destructive justify-self-start"
                onClick={onDelete}
              >
                <Trash2 />
                Remove connection
              </Button>
            </div>
          )}
        </div>
      </DrawerContent>
    </Drawer>
  );
}

export function CustomConnectionDrawer({
  open,
  onOpenChange,
  onComplete,
  maxApprovedTools,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onComplete: () => Promise<void>;
  maxApprovedTools: number;
}) {
  const [step, setStep] = useState(1);
  const [name, setName] = useState("");
  const [endpoint, setEndpoint] = useState("");
  const [auth, setAuth] = useState<AuthKind>("none");
  const [secret, setSecret] = useState("");
  const [headerName, setHeaderName] = useState<"X-API-Key" | "x-dune-api-key">("X-API-Key");
  const [oauthIssuer, setOauthIssuer] = useState("");
  const [oauthScopes, setOauthScopes] = useState("");
  const [detail, setDetail] = useState<z.infer<typeof detailSchema> | null>(null);
  const [selectedTools, setSelectedTools] = useState<Set<string>>(new Set());
  const [stage, setStage] = useState<string | null>(null);
  function changeOpen(nextOpen: boolean) {
    if (!nextOpen) {
      setStep(1);
      setName("");
      setEndpoint("");
      setAuth("none");
      setSecret("");
      setHeaderName("X-API-Key");
      setOauthIssuer("");
      setOauthScopes("");
      setDetail(null);
      setSelectedTools(new Set());
      setStage(null);
    }
    onOpenChange(nextOpen);
  }
  const create = useMutation({
    mutationFn: async () => {
      setStage("Validating endpoint");
      const credential =
        auth === "none"
          ? { type: "none" }
          : auth === "oauth2"
            ? {
                type: "oauth2",
                ...(oauthIssuer.trim() ? { issuer: oauthIssuer.trim() } : {}),
                scopes: oauthScopes
                  .split(/\s+/)
                  .map((scope) => scope.trim())
                  .filter(Boolean),
              }
            : auth === "bearer"
              ? { type: "bearer", token: secret }
              : { type: "api_key_header", headerName, token: secret };
      setStage("Connecting securely");
      const raw = await createConnection({
        displayName: name,
        endpointUrl: endpoint,
        transport: "streamable_http",
        auth: credential,
      });
      const parsed = detailSchema.parse(raw);
      if (auth === "oauth2") {
        setStage("Opening authorization");
        try {
          const oauth = await startConnectionOAuth<{ authorizationUrl?: string }>(parsed.connection.id, {
            enableAfterConnect: false,
          });
          if (!oauth.authorizationUrl) throw new Error("Authorization URL missing");
          window.location.assign(oauth.authorizationUrl);
          return null;
        } catch (error) {
          await deleteConnection(parsed.connection.id).catch(() => undefined);
          throw error;
        }
      }
      setStage("Negotiating MCP protocol");
      setStage("Discovering tools");
      return parsed;
    },
    onSuccess: (parsed) => {
      if (!parsed) return;
      setDetail(parsed);
      setSelectedTools(new Set());
      setStage("Evaluating tool definitions");
      setStep(4);
    },
    onError: (error) => {
      setStage(null);
      toast.error(apiErrorMessage(error, "The endpoint could not be connected."));
    },
  });

  const approve = useMutation({
    mutationFn: async () => {
      if (!detail) return;
      if (detail.tools.length === 0) return detail;
      const raw = await updateToolPermissions(detail.connection.id, {
        tools: detail.tools.map((tool) => ({
          name: tool.name,
          permission: selectedTools.has(tool.name) ? "allow_read" : "blocked",
          reviewedFingerprint: tool.discoveredFingerprint,
        })),
      });
      setDetail(detailSchema.parse(raw));
    },
    onSuccess: () => setStep(5),
    onError: (error) => toast.error(apiErrorMessage(error, "Tool approvals could not be saved.")),
  });

  async function finish() {
    if (!detail) return;
    try {
      if (selectedTools.size > 0) {
        await setConnectionEnabled(detail.connection.id, true);
        toast.success("Connection enabled");
      } else {
        toast.success("Connection saved disabled");
      }
      await onComplete();
      changeOpen(false);
    } catch (error) {
      toast.error(apiErrorMessage(error, "The connection could not be enabled."));
    }
  }

  const canContinueStep1 =
    name.trim().length > 0 && name.trim().length <= 64 && endpoint.length > 0 && endpoint.length <= 2048;
  const canContinueStep2 = auth === "none" || auth === "oauth2" || secret.length > 0;
  return (
    <Drawer open={open} onOpenChange={changeOpen}>
      <DrawerContent className="sm:inset-y-0 sm:left-auto sm:right-0 sm:w-[min(100%,38rem)] sm:rounded-none sm:rounded-l-2xl">
        <DrawerCloseButton />
        <DrawerHeader>
          <div className="text-primary text-xs font-semibold uppercase tracking-[0.12em]">Step {step} of 5</div>
          <DrawerTitle>Add MCP endpoint</DrawerTitle>
          <DrawerDescription>
            Remote Streamable HTTP only. Custom tools stay blocked until you explicitly approve eligible reads.
          </DrawerDescription>
        </DrawerHeader>
        <div className="overflow-y-auto px-5 pb-4 sm:px-6">
          {step === 1 ? (
            <div className="grid gap-5">
              <Field label="Connection name" htmlFor="mcp-name">
                <Input
                  id="mcp-name"
                  maxLength={64}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="Research data"
                  autoFocus
                />
              </Field>
              <Field label="MCP endpoint URL" htmlFor="mcp-endpoint">
                <Input
                  id="mcp-endpoint"
                  type="url"
                  maxLength={2048}
                  value={endpoint}
                  onChange={(event) => setEndpoint(event.target.value)}
                  placeholder="https://trusted.example.com/mcp"
                />
                <p className="text-muted-foreground mt-1 text-xs">
                  HTTPS is required in production. Embedded credentials, fragments, private networks, unsafe DNS, and
                  query parameters are rejected.
                </p>
              </Field>
            </div>
          ) : null}
          {step === 2 ? (
            <div className="grid gap-3" role="radiogroup" aria-label="Authentication type">
              {(["none", "bearer", "api_key_header", "oauth2"] as const).map((kind) => (
                <label
                  className={`border-border/60 flex cursor-pointer items-start gap-3 rounded-xl border p-4 ${auth === kind ? "border-primary/45 bg-primary/5" : ""}`}
                  key={kind}
                >
                  <input
                    type="radio"
                    name="mcp-auth"
                    value={kind}
                    checked={auth === kind}
                    onChange={() => setAuth(kind)}
                    className="mt-1"
                  />
                  <span>
                    <strong className="text-sm">{authLabel(kind)}</strong>
                    <span className="text-muted-foreground mt-0.5 block text-xs">
                      {kind === "none"
                        ? "Public endpoint with no credential."
                        : kind === "oauth2"
                          ? "Authorize with PKCE and resource-bound OAuth."
                          : "Encrypted at rest and never returned to the browser."}
                    </span>
                  </span>
                </label>
              ))}
              {auth === "oauth2" ? (
                <div className="mt-2 grid gap-4">
                  <Field label="OAuth issuer (optional)" htmlFor="mcp-oauth-issuer">
                    <Input
                      id="mcp-oauth-issuer"
                      type="url"
                      maxLength={2048}
                      value={oauthIssuer}
                      onChange={(event) => setOauthIssuer(event.target.value)}
                      placeholder="Discovered from the endpoint when omitted"
                    />
                  </Field>
                  <Field label="OAuth scopes (optional)" htmlFor="mcp-oauth-scopes">
                    <Input
                      id="mcp-oauth-scopes"
                      maxLength={4096}
                      value={oauthScopes}
                      onChange={(event) => setOauthScopes(event.target.value)}
                      placeholder="scope:read another:scope"
                    />
                  </Field>
                </div>
              ) : null}
              {auth === "bearer" || auth === "api_key_header" ? (
                <div className="mt-2 grid gap-4">
                  {auth === "api_key_header" ? (
                    <Field label="Allowed header" htmlFor="mcp-header">
                      <select
                        id="mcp-header"
                        className="border-border/65 bg-card h-10 w-full rounded-xl border px-3 text-sm"
                        value={headerName}
                        onChange={(event) => setHeaderName(event.target.value as typeof headerName)}
                      >
                        <option>X-API-Key</option>
                        <option>x-dune-api-key</option>
                      </select>
                    </Field>
                  ) : null}
                  <Field label={auth === "bearer" ? "Bearer token" : "API key"} htmlFor="mcp-secret">
                    <Input
                      id="mcp-secret"
                      type="password"
                      autoComplete="off"
                      maxLength={16384}
                      value={secret}
                      onChange={(event) => setSecret(event.target.value)}
                    />
                  </Field>
                </div>
              ) : null}
            </div>
          ) : null}
          {step === 3 ? (
            <div className="grid gap-3" aria-live="polite">
              <p className="text-muted-foreground text-xs">
                Archer validates the network boundary before any protocol request.
              </p>
              {SETUP_STAGES.map((item, index) => {
                const currentIndex = stage ? SETUP_STAGES.indexOf(stage as (typeof SETUP_STAGES)[number]) : -1;
                const complete = currentIndex > index;
                const current = currentIndex === index;
                return (
                  <div
                    className={`border-border/60 flex items-center gap-3 rounded-xl border p-3 ${current ? "border-primary/35 bg-primary/5" : ""}`}
                    key={item}
                  >
                    {complete ? (
                      <Check className="text-primary size-4" aria-hidden />
                    ) : current ? (
                      <LoaderCircle className="text-primary size-4 animate-spin" aria-hidden />
                    ) : (
                      <span className="border-muted-foreground/35 size-4 rounded-full border" aria-hidden />
                    )}
                    <strong className={`text-sm ${!complete && !current ? "text-muted-foreground" : ""}`}>
                      {item}
                    </strong>
                  </div>
                );
              })}
            </div>
          ) : null}
          {step === 4 ? (
            <div className="grid gap-3">
              <div className="bg-secondary/60 rounded-xl p-3 text-xs">
                <strong>Approve only tools you trust.</strong>
                <p className="text-muted-foreground mt-1">
                  Annotations can block a tool but can never grant access. Changed definitions freeze automatically.
                </p>
                <p className="text-muted-foreground mt-1">
                  {selectedTools.size} of {maxApprovedTools} read tools selected.
                </p>
              </div>
              {detail?.tools.map((tool) => {
                const allowed = tool.risk === "read" && tool.driftStatus !== "removed";
                return (
                  <label
                    className={`border-border/55 flex items-start gap-3 rounded-xl border p-3 ${!allowed ? "opacity-60" : ""}`}
                    key={tool.name}
                  >
                    <input
                      type="checkbox"
                      className="mt-1"
                      disabled={!allowed || (!selectedTools.has(tool.name) && selectedTools.size >= maxApprovedTools)}
                      checked={allowed && selectedTools.has(tool.name)}
                      onChange={(event) =>
                        setSelectedTools((current) => {
                          const next = new Set(current);
                          if (event.target.checked) next.add(tool.name);
                          else next.delete(tool.name);
                          return next;
                        })
                      }
                    />
                    <span className="min-w-0">
                      <span className="flex flex-wrap items-center gap-2">
                        <strong className="text-sm">{tool.name.replace(/[_-]+/g, " ")}</strong>
                        <Badge variant={allowed ? "default" : "secondary"}>
                          {allowed ? "Eligible read" : "Blocked"}
                        </Badge>
                      </span>
                      <ToolPolicyDetails tool={tool} />
                    </span>
                  </label>
                );
              })}
            </div>
          ) : null}
          {step === 5 ? (
            <div className="grid place-items-center gap-4 py-8 text-center">
              <span className="bg-primary/10 text-primary grid size-14 place-items-center rounded-2xl">
                <Check aria-hidden />
              </span>
              <div>
                <h3 className="font-semibold">{selectedTools.size > 0 ? "Ready to enable" : "Ready to save"}</h3>
                <p className="text-muted-foreground mt-1 max-w-sm text-sm">
                  {selectedTools.size > 0
                    ? `${selectedTools.size} approved read tool${selectedTools.size === 1 ? "" : "s"} will be available starting with the next agent run.`
                    : "No tools were approved, so this connection will remain disabled."}
                </p>
              </div>
              <div className="bg-secondary/60 max-w-md rounded-xl p-4 text-left text-xs leading-relaxed">
                <strong>Connected-source disclosure</strong>
                <p className="text-muted-foreground mt-1">
                  When enabled, Archer may send the arguments required for approved tools to this service. Archer does
                  not send your entire conversation by default. Tool results are treated as untrusted external data.
                </p>
              </div>
            </div>
          ) : null}
        </div>
        <DrawerFooter className="border-border/50 border-t sm:flex-row sm:justify-between">
          <Button
            variant="ghost"
            disabled={step === 1 || Boolean(detail) || create.isPending || approve.isPending}
            onClick={() => setStep((current) => Math.max(1, current - 1))}
          >
            <ArrowLeft />
            Back
          </Button>
          {step === 1 ? (
            <Button disabled={!canContinueStep1} onClick={() => setStep(2)}>
              Authentication
              <ArrowRight />
            </Button>
          ) : null}
          {step === 2 ? (
            <Button disabled={!canContinueStep2} onClick={() => setStep(3)}>
              Test and discover
              <ArrowRight />
            </Button>
          ) : null}
          {step === 3 ? (
            <Button disabled={create.isPending} onClick={() => create.mutate()}>
              {create.isPending ? <LoaderCircle className="animate-spin" /> : <RefreshCw />}Connect securely
            </Button>
          ) : null}
          {step === 4 ? (
            <Button disabled={approve.isPending} onClick={() => approve.mutate()}>
              {approve.isPending ? <LoaderCircle className="animate-spin" /> : <ShieldCheck />}Save review
            </Button>
          ) : null}
          {step === 5 ? (
            <Button onClick={() => void finish()}>
              <Check />
              {selectedTools.size > 0 ? "Enable connection" : "Save disabled"}
            </Button>
          ) : null}
        </DrawerFooter>
      </DrawerContent>
    </Drawer>
  );
}

function Field({ label, htmlFor, children }: { label: string; htmlFor: string; children: ReactNode }) {
  return (
    <div className="grid gap-2">
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
    </div>
  );
}
