"use client";
import { AnalysisLink } from "@/components/token-analysis/analysis-link";

import { useState } from "react";
import Image from "next/image";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useConnection } from "wagmi";
import { formatEther, formatGwei, formatUnits, isAddress, parseEther } from "viem";
import { z } from "zod";
import {
  tokenLaunchDescriptionSchema,
  tokenLaunchImageSchema,
  tokenLaunchNameSchema,
  tokenLaunchSymbolSchema,
  tokenLaunchWebsiteSchema,
} from "@robinhood-agent/robinhood-chain/token-launch/schemas";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Clock3,
  Copy,
  ExternalLink,
  ImagePlus,
  Loader2,
  LockKeyhole,
  RefreshCw,
  Rocket,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import { TransactionConfirmationCard } from "@/components/chain/transaction-confirmation-card";
import { LiquidityLauncherComposer } from "@/components/token-launch/liquidity-launcher-composer";
import { StrategyProfileStudio } from "@/components/token-launch/strategy-profile-studio";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ApiClientError, apiErrorMessage, apiFetch } from "@/lib/api";
import { copyTextToClipboard } from "@/lib/clipboard";
import { useQueryKeys } from "@/lib/query-scope";
import {
  parseTokenLaunch,
  parseTokenLaunchList,
  shortTokenValue,
  tokenLaunchHealthSchema,
  tokenLaunchQuoteSchema,
  tokenMediaUploadSchema,
  type TokenLaunchStatus,
  type TokenLaunchView,
} from "@/lib/token-launch";

const draftSchema = z.object({
  name: tokenLaunchNameSchema,
  symbol: tokenLaunchSymbolSchema,
  description: tokenLaunchDescriptionSchema,
  website: tokenLaunchWebsiteSchema,
  image: tokenLaunchImageSchema,
  creatorFeesEnabled: z.boolean(),
  strategyAddress: z.string().trim().refine((value) => value === "" || Boolean(isAddress(value)), "Enter a valid strategy address"),
  metadataExtraData: z.string().regex(/^0x(?:[0-9a-fA-F]{2})*$/, "Extra data must be byte-aligned hex"),
  userSalt: z.string().trim().refine((value) => value === "" || /^0x[0-9a-fA-F]{64}$/.test(value), "Salt must be 32-byte hex"),
  feeBeneficiary: z
    .string()
    .trim()
    .superRefine((value, context) => {
      if (value !== "" && !isAddress(value)) {
        context.addIssue({ code: "custom", message: "Enter a valid beneficiary address" });
      }
    }),
});
type Draft = z.infer<typeof draftSchema>;

const EMPTY_DRAFT: Draft = {
  name: "",
  symbol: "",
  description: "",
  website: "",
  image: "",
  creatorFeesEnabled: false,
  strategyAddress: "",
  metadataExtraData: "0x",
  userSalt: "",
  feeBeneficiary: "",
};
const TERMINAL = new Set<TokenLaunchStatus>([
  "finalized",
  "reverted",
  "rejected_by_user",
  "expired",
  "submission_failed",
  "dropped",
  "replaced",
  "receipt_mismatch",
  "cancelled",
  "preparation_blocked",
  "simulation_failed",
]);
const CANCELLABLE = new Set<TokenLaunchStatus>([
  "draft",
  "preparing",
  "preparation_blocked",
  "simulation_failed",
  "awaiting_confirmation",
  "expired",
]);
const STATUS_COPY: Record<TokenLaunchStatus, string> = {
  draft: "Draft saved",
  preparing: "Verifying launch contracts",
  preparation_blocked: "Preparation blocked",
  simulation_failed: "Simulation failed",
  awaiting_confirmation: "Ready for your review",
  rejected_by_user: "Rejected",
  expired: "Review expired",
  submitted: "Submitted to Robinhood Chain",
  submission_failed: "Submission failed",
  confirmed: "Confirmed by the sequencer",
  finalized: "Finalized on Ethereum",
  reverted: "Transaction reverted",
  dropped: "Transaction dropped",
  replaced: "Transaction replaced",
  receipt_mismatch: "Receipt verification failed",
  reorged: "Reorg detected — reconciling",
  cancelled: "Draft cancelled",
};

export function TokenLaunchWorkspace() {
  const queryKeys = useQueryKeys();
  const queryClient = useQueryClient();
  const { address: browserWallet, isConnected } = useConnection();
  const [step, setStep] = useState(1);
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [prepared, setPrepared] = useState<TokenLaunchView | null>(null);
  const [mediaPreview, setMediaPreview] = useState<string | null>(null);

  const healthQuery = useQuery({
    queryKey: ["token-launch-health"],
    queryFn: async ({ signal }) => tokenLaunchHealthSchema.parse(
      await apiFetch("/api/token-launches/health", { signal }),
    ),
    staleTime: 30_000,
    retry: false,
  });

  const historyQuery = useInfiniteQuery({
    queryKey: queryKeys.tokenLaunches,
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam, signal }) => {
      const query = new URLSearchParams({ limit: "12" });
      if (pageParam) query.set("cursor", pageParam);
      return parseTokenLaunchList(await apiFetch(`/api/token-launches?${query}`, { signal }));
    },
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    staleTime: 10_000,
  });

  const statusQuery = useQuery({
    queryKey: selectedId ? queryKeys.tokenLaunch(selectedId) : ["token-launches", "none"],
    enabled: Boolean(selectedId),
    queryFn: async ({ signal }) => parseTokenLaunch(await apiFetch(`/api/token-launches/${selectedId}`, { signal })),
    initialData: selectedId && prepared?.launchId === selectedId ? prepared : undefined,
    refetchInterval: (query) => {
      const launch = query.state.data;
      return launch && !TERMINAL.has(launch.status) ? 4_000 : false;
    },
  });
  const launch = statusQuery.data ?? prepared;
  const currentStep = launch && launch.status !== "awaiting_confirmation" ? 5 : step;

  const prepare = useMutation({
    mutationFn: async (input: Draft) => {
      const payload = {
        name: input.name,
        symbol: input.symbol,
        description: input.description,
        website: input.website,
        image: input.image,
        metadataExtraData: input.metadataExtraData,
        creatorFeesEnabled: input.creatorFeesEnabled,
        ...(input.strategyAddress ? { strategyAddress: input.strategyAddress } : {}),
        ...(input.feeBeneficiary && (input.creatorFeesEnabled || input.strategyAddress)
          ? { feeBeneficiary: input.feeBeneficiary }
          : {}),
        ...(input.userSalt ? { userSalt: input.userSalt } : {}),
      };
      return parseTokenLaunch(
        await apiFetch("/api/token-launches/prepare", {
          method: "POST",
          headers: { "idempotency-key": requestId },
          body: JSON.stringify(payload),
        }),
      );
    },
    onSuccess: (result) => {
      setPrepared(result);
      setSelectedId(result.launchId);
      setStep(4);
      void queryClient.invalidateQueries({ queryKey: queryKeys.tokenLaunches });
    },
    onError: (error) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.tokenLaunches });
      if (error instanceof ApiClientError) setRequestId(crypto.randomUUID());
    },
  });

  const cancel = useMutation({
    mutationFn: async (launchId: string) =>
      parseTokenLaunch(await apiFetch(`/api/token-launches/${launchId}/cancel`, { method: "POST" })),
    onSuccess: (result) => {
      setPrepared(result);
      void queryClient.setQueryData(queryKeys.tokenLaunch(result.launchId), result);
      void queryClient.invalidateQueries({ queryKey: queryKeys.tokenLaunches });
    },
  });

  const allHistory = historyQuery.data?.pages.flatMap((page) => page.items) ?? [];
  const prepareError = prepare.error ? apiErrorMessage(prepare.error, "The launch could not be prepared.") : null;

  function updateDraft<K extends keyof Draft>(key: K, value: Draft[K]) {
    setDraft((current) => ({ ...current, [key]: value }));
    setFieldError(null);
  }

  function advanceIdentity() {
    const result = z.object({ name: tokenLaunchNameSchema, symbol: tokenLaunchSymbolSchema }).safeParse(draft);
    if (!result.success) {
      setFieldError(result.error.issues[0]?.message ?? "Check the token identity.");
      return;
    }
    setDraft((current) => ({ ...current, ...result.data }));
    setFieldError(null);
    setStep(2);
  }

  function advanceMetadata() {
    const result = draftSchema.safeParse(draft);
    if (!result.success) {
      setFieldError(result.error.issues[0]?.message ?? "Check the token metadata.");
      return;
    }
    setDraft(result.data);
    setFieldError(null);
    setStep(3);
  }

  function startFresh() {
    setDraft(EMPTY_DRAFT);
    setPrepared(null);
    setSelectedId(null);
    setMediaPreview(null);
    setFieldError(null);
    setRequestId(crypto.randomUUID());
    setStep(1);
  }

  function retryWithMetadata(source: TokenLaunchView) {
    const creatorFeesEnabled = source.creatorFees.enabled;
    setDraft({
      name: source.token.name,
      symbol: source.token.symbol,
      description: source.token.metadata.description,
      website: source.token.metadata.website,
      image: source.token.metadata.image,
      creatorFeesEnabled,
      feeBeneficiary: creatorFeesEnabled ? source.creatorFees.beneficiary ?? "" : "",
      strategyAddress: source.strategy.address,
      metadataExtraData: source.token.metadata.extraData,
      userSalt: "",
    });
    setPrepared(null);
    setSelectedId(null);
    setMediaPreview(null);
    setFieldError(null);
    setRequestId(crypto.randomUUID());
    setStep(3);
  }

  return (
    <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_21rem]">
      <div className="space-y-5">
        <LaunchHero wallet={browserWallet} connected={isConnected} />
        {healthQuery.data?.healthy === false || healthQuery.isError ? (
          <div className="flex items-start gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm" role="status">
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-400" aria-hidden="true" />
            <div>
              <p className="font-medium">Robinhood Chain verification is temporarily unhealthy</p>
              <p className="mt-1 text-xs leading-5 text-muted-foreground">
                Every launch option remains available. Preparation will retry the live deployment attestation and will
                stop before wallet confirmation unless the exact contracts can be verified.
              </p>
            </div>
          </div>
        ) : null}
        <StrategyProfileStudio
          contracts={healthQuery.data?.contracts}
          wallet={browserWallet}
          onUseStrategy={(strategy) => {
            updateDraft("strategyAddress", strategy);
            setPrepared(null);
            setSelectedId(null);
            setStep(3);
          }}
        />
        <LiquidityLauncherComposer defaultLauncher={healthQuery.data?.contracts?.liquidityLauncher} />
        <StepRail current={currentStep} />

        {currentStep === 1 ? (
          <IdentityStep
            draft={draft}
            wallet={browserWallet}
            error={fieldError}
            onChange={updateDraft}
            onContinue={advanceIdentity}
          />
        ) : null}
        {currentStep === 2 ? (
          <MetadataStep
            draft={draft}
            error={fieldError}
            preview={mediaPreview}
            onChange={updateDraft}
            onPreview={setMediaPreview}
            onBack={() => setStep(1)}
            onContinue={advanceMetadata}
          />
        ) : null}
        {currentStep === 3 ? (
          <EconomicsStep
            draft={draft}
            busy={prepare.isPending}
            error={prepareError}
            defaultBeneficiary={browserWallet}
            onChange={updateDraft}
            onBack={() => setStep(2)}
            onPrepare={() => prepare.mutate(draft)}
          />
        ) : null}
        {currentStep === 4 && launch ? (
          <ReviewStep
            launch={launch}
            onSubmitted={() => {
              setStep(5);
              void statusQuery.refetch();
              void queryClient.invalidateQueries({ queryKey: queryKeys.tokenLaunches });
            }}
            onCancel={() => cancel.mutate(launch.launchId)}
            cancelling={cancel.isPending}
          />
        ) : null}
        {currentStep === 5 && launch ? (
          <LiveStatus
            launch={launch}
            refreshing={statusQuery.isFetching}
            onRefresh={() => void statusQuery.refetch()}
            onFresh={startFresh}
            onRetry={() => retryWithMetadata(launch)}
          />
        ) : null}
      </div>

      <LaunchHistory
        launches={allHistory}
        loading={historyQuery.isLoading}
        error={historyQuery.error ? apiErrorMessage(historyQuery.error, "Launch history is unavailable.") : null}
        selectedId={selectedId}
        hasMore={Boolean(historyQuery.hasNextPage)}
        loadingMore={historyQuery.isFetchingNextPage}
        onMore={() => void historyQuery.fetchNextPage()}
        onSelect={(item) => {
          setSelectedId(item.launchId);
          setPrepared(item);
          setStep(item.status === "awaiting_confirmation" ? 4 : 5);
        }}
        onFresh={startFresh}
      />
    </div>
  );
}

function LaunchHero({ wallet, connected }: { wallet?: string | undefined; connected: boolean }) {
  return (
    <div className="relative overflow-hidden rounded-2xl border border-primary/20 bg-[radial-gradient(circle_at_top_right,rgba(77,241,183,0.12),transparent_42%),linear-gradient(135deg,rgba(20,28,39,0.94),rgba(10,14,21,0.98))] p-5 sm:p-7">
      <div className="absolute -right-12 -top-12 size-44 rounded-full border border-primary/10" aria-hidden />
      <div className="relative flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="max-w-2xl">
          <div className="mb-3 flex flex-wrap gap-2">
            <Badge className="gap-1.5" variant="secondary"><Sparkles className="size-3" /> Instant Launch</Badge>
            <Badge className="gap-1.5" variant="outline"><AlertTriangle className="size-3" /> Unverified community token</Badge>
          </div>
          <h2 className="text-xl font-semibold tracking-tight sm:text-2xl">One token. One atomic transaction.</h2>
          <p className="mt-2 max-w-xl text-sm leading-6 text-muted-foreground">
            Archer verifies the official deployment, simulates the complete launch, and binds the result to your
            external wallet before it ever asks for a signature.
          </p>
        </div>
        <div className="rounded-xl border border-white/10 bg-black/20 px-3 py-2 text-xs">
          <div className="flex items-center gap-2 font-medium">
            <span className={`size-2 rounded-full ${connected ? "bg-emerald-400" : "bg-amber-400"}`} />
            {connected ? "Browser wallet connected" : "Wallet connects at review"}
          </div>
          <div className="mt-1 font-mono text-muted-foreground">{wallet ? shortTokenValue(wallet, 7, 5) : "Robinhood Chain · 4663"}</div>
        </div>
      </div>
    </div>
  );
}

function StepRail({ current }: { current: number }) {
  const steps = ["Identity", "Metadata", "Economics", "Review", "Status"];
  return (
    <ol className="grid grid-cols-5 overflow-hidden rounded-xl border border-border/60 bg-card/35" aria-label="Launch progress">
      {steps.map((label, index) => {
        const number = index + 1;
        const complete = number < current;
        return (
          <li key={label} className={`border-r border-border/40 px-1.5 py-3 text-center text-[10px] last:border-r-0 sm:px-3 sm:text-xs ${number === current ? "bg-primary/8 text-primary" : "text-muted-foreground"}`} aria-current={number === current ? "step" : undefined}>
            <span className={`mx-auto mb-1 flex size-5 items-center justify-center rounded-full border text-[10px] ${complete ? "border-primary bg-primary text-primary-foreground" : number === current ? "border-primary" : "border-border"}`}>
              {complete ? <Check className="size-3" /> : number}
            </span>
            {label}
          </li>
        );
      })}
    </ol>
  );
}

function IdentityStep({ draft, wallet, error, onChange, onContinue }: {
  draft: Draft;
  wallet?: string | undefined;
  error: string | null;
  onChange: <K extends keyof Draft>(key: K, value: Draft[K]) => void;
  onContinue: () => void;
}) {
  return (
    <Card>
      <CardHeader><CardTitle>Choose the token identity</CardTitle><CardDescription>Name and symbol are passed to the selected token factory exactly as entered.</CardDescription></CardHeader>
      <CardContent className="space-y-5">
        <div className="grid gap-5 sm:grid-cols-[minmax(0,1fr)_12rem]">
          <Field label="Token name" htmlFor="launch-name">
            <Input id="launch-name" value={draft.name} autoComplete="off" placeholder="Community token" onChange={(event) => onChange("name", event.target.value)} />
          </Field>
          <Field label="Symbol" htmlFor="launch-symbol">
            <Input id="launch-symbol" className="font-mono" value={draft.symbol} autoComplete="off" placeholder="TOKEN" onChange={(event) => onChange("symbol", event.target.value)} />
          </Field>
        </div>
        <div className="rounded-xl border border-border/60 bg-muted/15 p-4" aria-label="Live token identity preview">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="truncate font-medium">{draft.name || "Your token name"}</div>
              <div className="mt-1 font-mono text-xs text-muted-foreground">{draft.symbol || "SYMBOL"}</div>
            </div>
            <Badge variant="outline">Unverified community ERC-20</Badge>
          </div>
          <dl className="mt-4 grid gap-3 text-xs sm:grid-cols-2">
            <div><dt className="text-muted-foreground">Connected wallet</dt><dd className="mt-1 font-mono">{wallet ? shortTokenValue(wallet) : "Connect at review"}</dd></div>
            <div><dt className="text-muted-foreground">Predicted address</dt><dd className="mt-1 font-mono">0x••••••••…••••••</dd></div>
          </dl>
        </div>
        <Notice icon={<ShieldCheck className="size-4" />} title="No identity allowlist">
          Archer does not reserve names or symbols. The token remains visibly classified as unverified; you are responsible for lawful, non-misleading use.
        </Notice>
        <StepActions error={error}><Button type="button" onClick={onContinue}>Continue <ArrowRight className="size-4" /></Button></StepActions>
      </CardContent>
    </Card>
  );
}

function MetadataStep({ draft, error, preview, onChange, onPreview, onBack, onContinue }: {
  draft: Draft;
  error: string | null;
  preview: string | null;
  onChange: <K extends keyof Draft>(key: K, value: Draft[K]) => void;
  onPreview: (value: string | null) => void;
  onBack: () => void;
  onContinue: () => void;
}) {
  const upload = useMutation({
    mutationFn: async (file: File) => {
      const form = new FormData();
      form.set("file", file);
      return tokenMediaUploadSchema.parse(await apiFetch("/api/token-media", { method: "POST", body: form }));
    },
    onSuccess: (result) => { onChange("image", result.uri); onPreview(result.displayUrl); },
  });
  return (
    <Card>
      <CardHeader><CardTitle>Add public metadata</CardTitle><CardDescription>Metadata is encoded into the immutable creation transaction. Leave optional fields blank if they are not final.</CardDescription></CardHeader>
      <CardContent className="space-y-5">
        <Field label="Description" htmlFor="launch-description" hint={`${new TextEncoder().encode(draft.description).byteLength}/512 bytes`}>
          <Textarea id="launch-description" value={draft.description} placeholder="What does this community token represent?" onChange={(event) => onChange("description", event.target.value)} />
        </Field>
        <Field label="Website" htmlFor="launch-website" hint="Optional · passed through unchanged">
          <Input id="launch-website" inputMode="url" value={draft.website} placeholder="https://example.com" onChange={(event) => onChange("website", event.target.value)} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_9rem]">
          <div className="space-y-3">
            <Field label="Image URI" htmlFor="launch-image" hint="Optional · passed through unchanged">
              <Input id="launch-image" inputMode="url" value={draft.image} placeholder="ipfs://…" onChange={(event) => { onChange("image", event.target.value); onPreview(null); }} />
            </Field>
            <div>
              <input id="launch-image-upload" className="sr-only" type="file" accept="image/png,image/jpeg,image/webp" disabled={upload.isPending} onChange={(event) => { const file = event.target.files?.[0]; if (file) upload.mutate(file); event.currentTarget.value = ""; }} />
              <label htmlFor="launch-image-upload" className={buttonVariants({ size: "sm", variant: "outline", className: "cursor-pointer" })}><ImagePlus className="size-4" />{upload.isPending ? "Processing…" : "Upload image"}</label>
              <p className="mt-2 text-xs text-muted-foreground">PNG, JPEG, or WebP · 2 MB maximum. Archer re-encodes uploads before pinning.</p>
              {upload.error ? <p className="mt-2 text-xs text-destructive" role="alert">{apiErrorMessage(upload.error, "Image upload is unavailable. You can use an IPFS URI instead.")}</p> : null}
            </div>
          </div>
          <div className="flex aspect-square items-center justify-center overflow-hidden rounded-xl border border-dashed border-border bg-muted/20">
            {preview ? <Image src={preview} alt="Uploaded token artwork preview" width={144} height={144} unoptimized className="size-full object-cover" /> : <ImagePlus className="size-7 text-muted-foreground" aria-hidden />}
          </div>
        </div>
        <Field label="Metadata extraData" htmlFor="launch-extra-data" hint="Optional · byte-aligned hex passed through unchanged">
          <Textarea id="launch-extra-data" className="min-h-20 font-mono text-xs" value={draft.metadataExtraData} onChange={(event) => onChange("metadataExtraData", event.target.value)} spellCheck={false} />
        </Field>
        <div className="rounded-xl border border-border/60 bg-muted/15 p-4" aria-label="Token metadata preview">
          <div className="flex items-start gap-3">
            <div className="flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-border/60 bg-background/40">
              {preview ? <Image src={preview} alt="" width={48} height={48} unoptimized className="size-full object-cover" /> : <ImagePlus className="size-5 text-muted-foreground" aria-hidden />}
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2"><span className="font-medium">{draft.name || "Your token name"}</span><Badge variant="outline">Unverified</Badge></div>
              <div className="mt-0.5 font-mono text-xs text-muted-foreground">{draft.symbol || "SYMBOL"}</div>
              <p className="mt-2 whitespace-pre-wrap break-words text-sm text-muted-foreground">{draft.description || "No description set."}</p>
              {draft.website ? <p className="mt-2 break-all font-mono text-xs text-muted-foreground">{draft.website}</p> : null}
              {draft.image && !preview ? <p className="mt-1 break-all font-mono text-[11px] text-muted-foreground">Image: {draft.image}</p> : null}
            </div>
          </div>
        </div>
        <StepActions error={error} back={onBack}><Button type="button" onClick={onContinue}>Continue <ArrowRight className="size-4" /></Button></StepActions>
      </CardContent>
    </Card>
  );
}

function EconomicsStep({
  draft,
  busy,
  error,
  defaultBeneficiary,
  onChange,
  onBack,
  onPrepare,
}: {
  draft: Draft;
  busy: boolean;
  error: string | null;
  defaultBeneficiary?: string | undefined;
  onChange: <K extends keyof Draft>(key: K, value: Draft[K]) => void;
  onBack: () => void;
  onPrepare: () => void;
}) {
  return (
    <Card>
      <CardHeader><CardTitle>Select the launch strategy</CardTitle><CardDescription>Use either canonical preset, paste any compatible deployed InstantLaunchStrategy, or create one in Strategy Studio.</CardDescription></CardHeader>
      <CardContent className="space-y-5">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <Metric label="Supply" value="1,000,000,000" sub="18 decimals" />
          <Metric label="Quote currency" value="Native ETH" sub="0 ETH launch value · network gas still required" />
          <Metric label="Pool fee" value="0.25%" sub="2,500 pips · spacing 25" />
          <Metric label="Creator allocation" value="0 tokens" sub="100% enters liquidity" />
          <Metric label="LP custody" value="Permanent" sub="Protocol FeeSplitter" />
          <Metric
            label="Strategy"
            value={draft.strategyAddress ? "Custom address" : draft.creatorFeesEnabled ? "Canonical fees on" : "Canonical fees off"}
            sub={draft.strategyAddress ? "Economics read from chain" : draft.creatorFeesEnabled ? "40% ETH · 0% token preset" : "No beneficiary vault preset"}
          />
        </div>
        <div className="space-y-3 rounded-xl border border-border/60 bg-muted/10 p-4">
          <Field label="Custom InstantLaunchStrategy address" htmlFor="launch-strategy-address" hint="Optional · any attested compatible deployment">
            <Input id="launch-strategy-address" className="font-mono" value={draft.strategyAddress} placeholder="Leave blank to use a canonical preset" onChange={(event) => onChange("strategyAddress", event.target.value)} spellCheck={false} />
          </Field>
          {draft.strategyAddress ? <p className="text-xs text-muted-foreground">Archer will read and bind the strategy&apos;s splitter, complete fee table, vault, opening tick, and code hashes. The preset toggle below is ignored.</p> : null}
        </div>
        {!draft.strategyAddress ? (
          <div className="space-y-4 rounded-xl border border-primary/20 bg-primary/5 p-4">
            <label className="flex cursor-pointer items-start justify-between gap-4" htmlFor="launch-creator-fees">
              <span>
                <span className="block text-sm font-medium">Enable creator fees</span>
                <span className="mt-1 block text-xs leading-5 text-muted-foreground">
                  Selects the immutable fees-on strategy for this launch. This cannot be changed after confirmation.
                </span>
              </span>
              <input
                id="launch-creator-fees"
                type="checkbox"
                className="mt-1 size-4 shrink-0 accent-primary"
                checked={draft.creatorFeesEnabled}
                 onChange={(event) => {
                   const enabled = event.target.checked;
                   onChange("creatorFeesEnabled", enabled);
                   if (!enabled) onChange("feeBeneficiary", "");
                 }}
              />
            </label>
            {draft.creatorFeesEnabled ? (
              <>
                <Field
                  label="Initial fee beneficiary"
                  htmlFor="launch-fee-beneficiary"
                  hint="Defaults to the linked launch wallet"
                >
                  <Input
                    id="launch-fee-beneficiary"
                    value={draft.feeBeneficiary}
                    placeholder={defaultBeneficiary ?? "0x… linked launch wallet"}
                    onChange={(event) => onChange("feeBeneficiary", event.target.value)}
                    spellCheck={false}
                    className="font-mono"
                  />
                </Field>
                <Notice icon={<AlertTriangle className="size-4" />} title="Canonical transferable fee right">
                  The beneficiary receives a Fee Beneficiary NFT. Its current owner—not necessarily the original
                  beneficiary forever—may claim 40% of collected native ETH LP fees and 0% of token-side fees. The
                  remaining 60% of native fees and all token-side fees go to protocol compounding. Income is not
                  guaranteed.
                </Notice>
              </>
            ) : null}
          </div>
        ) : null}
        {draft.strategyAddress ? (
          <div className="space-y-3 rounded-xl border border-primary/20 bg-primary/5 p-4">
            <Field label="Fee beneficiary" htmlFor="launch-custom-fee-beneficiary" hint="Required only when the selected strategy has a nonzero vault">
              <Input id="launch-custom-fee-beneficiary" className="font-mono" value={draft.feeBeneficiary} placeholder={defaultBeneficiary ?? "0x…"} onChange={(event) => onChange("feeBeneficiary", event.target.value)} spellCheck={false} />
            </Field>
            <Notice icon={<ShieldCheck className="size-4" />} title="On-chain parameters are authoritative">
              The review screen will show the exact fee shares and vault mode read from this deployment. No Archer fee percentage is substituted.
            </Notice>
          </div>
        ) : null}
        <Field label="Distribution salt" htmlFor="launch-user-salt" hint="Optional bytes32 · generated randomly when blank">
          <Input id="launch-user-salt" className="font-mono" value={draft.userSalt} placeholder="0x…" onChange={(event) => onChange("userSalt", event.target.value)} spellCheck={false} />
        </Field>
        <Notice icon={<LockKeyhole className="size-4" />} title="No withdrawal path">
          The upstream InstantLaunchStrategy transfers its LP position permanently to the selected FeeSplitter. Use the protocol composer for other strategy families.
        </Notice>
        <div className="rounded-xl border border-border/60 bg-muted/15 p-4 text-sm">
          <div className="font-medium">Launch summary</div>
          <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-muted-foreground"><span>{draft.name}</span><span className="font-mono">{draft.symbol}</span><span>Robinhood Chain (4663)</span></div>
        </div>
        <StepActions error={error} back={onBack}>
          <Button type="button" onClick={onPrepare} disabled={busy}>{busy ? <Loader2 className="size-4 animate-spin" /> : <ShieldCheck className="size-4" />}{busy ? "Verifying & simulating…" : "Create launch draft"}</Button>
        </StepActions>
      </CardContent>
    </Card>
  );
}

function ReviewStep({ launch, onSubmitted, onCancel, cancelling }: {
  launch: TokenLaunchView;
  onSubmitted: (hash: string) => void;
  onCancel: () => void;
  cancelling: boolean;
}) {
  return (
    <div className="space-y-5">
      <Card className="border-primary/20">
        <CardHeader><CardTitle className="flex items-center gap-2"><ShieldCheck className="size-5 text-primary" />Verified protocol launch preview</CardTitle><CardDescription>The protocol deployment and transaction are verified. The community token itself remains unverified.</CardDescription></CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <SummaryRow label="Token" value={`${launch.token.name} (${launch.token.symbol})`} />
            <SummaryRow label="Chain" value={`${launch.chain.name} (${launch.chain.id})`} />
            <SummaryRow label="Bound wallet" value={shortTokenValue(launch.wallet)} mono />
            <SummaryRow label="Predicted token" value={shortTokenValue(launch.token.predictedAddress)} mono copy={launch.token.predictedAddress ?? undefined} />
            <SummaryRow label="Strategy" value={launch.strategy.label} />
            <SummaryRow label="Strategy address" value={shortTokenValue(launch.strategy.address)} mono copy={launch.strategy.address} />
            <SummaryRow label="FeeSplitter" value={shortTokenValue(launch.strategy.feeSplitter)} mono copy={launch.strategy.feeSplitter} />
            <SummaryRow label="Transaction target" value={launch.transactionTarget.label} />
            <SummaryRow label="LiquidityLauncher" value={shortTokenValue(launch.transactionTarget.address)} mono copy={launch.transactionTarget.address} />
            <SummaryRow
              label="Creator fees"
              value={launch.creatorFees.enabled
                ? `${launch.creatorFees.nativeFeeShareBps / 100}% native · ${launch.creatorFees.tokenFeeShareBps / 100}% token to vault`
                : "No beneficiary vault"}
            />
            <SummaryRow
              label="Initial beneficiary"
              value={launch.creatorFees.beneficiary ? shortTokenValue(launch.creatorFees.beneficiary) : "No beneficiary NFT"}
              mono={Boolean(launch.creatorFees.beneficiary)}
              copy={launch.creatorFees.beneficiary ?? undefined}
            />
            <SummaryRow label="Plan expires" value={launch.planExpiresAt ? new Date(launch.planExpiresAt).toLocaleString() : "—"} />
            <SummaryRow label="Estimated gas" value={launch.gas.estimatedUnits ?? "—"} mono />
            <SummaryRow label={`Wallet gas limit (+${launch.gas.gasLimitMarginBps / 100}%)`} value={launch.gas.gasLimit ?? "—"} mono />
            <SummaryRow label="Max fee" value={launch.gas.maxFeePerGasWei ? `${formatGwei(BigInt(launch.gas.maxFeePerGasWei))} gwei` : "—"} />
            <SummaryRow label="Max priority fee" value={launch.gas.maxPriorityFeePerGasWei ? `${formatGwei(BigInt(launch.gas.maxPriorityFeePerGasWei))} gwei` : "—"} />
            <SummaryRow label="Worst-case network fee" value={launch.gas.worstCaseNativeCostWei ? `${formatEther(BigInt(launch.gas.worstCaseNativeCostWei))} ETH` : "—"} />
            <SummaryRow label="Required balance incl. reserve" value={launch.gas.requiredBalanceWei ? `${formatEther(BigInt(launch.gas.requiredBalanceWei))} ETH` : "—"} />
          </div>
          <div>
            <h3 className="text-sm font-medium">Canonical public metadata</h3>
            <dl className="mt-2 grid gap-3 rounded-xl border border-border/55 bg-muted/10 p-4 text-xs sm:grid-cols-2">
              <div className="sm:col-span-2"><dt className="text-muted-foreground">Description</dt><dd className="mt-1 whitespace-pre-wrap break-words">{launch.token.metadata.description || "Not set"}</dd></div>
              <div><dt className="text-muted-foreground">Website</dt><dd className="mt-1 break-all font-mono">{launch.token.metadata.website || "Not set"}</dd></div>
              <div><dt className="text-muted-foreground">Image</dt><dd className="mt-1 break-all font-mono">{launch.token.metadata.image || "Not set"}</dd></div>
              <div><dt className="text-muted-foreground">Extra data</dt><dd className="mt-1 font-mono">{launch.token.metadata.extraData}</dd></div>
            </dl>
          </div>
          <div>
            <h3 className="text-sm font-medium">Selected strategy economics</h3>
            <div className="mt-2 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <Metric label="Supply" value={launch.token.totalSupply} sub={`${launch.token.decimals} decimals`} />
              <Metric label="Opening tick" value={String(launch.strategy.initialTick)} sub="Immutable constructor value" />
              <Metric label="Pool fee" value={`${launch.pool.feeBps / 100}%`} sub={`${launch.strategy.lpFeePips} pips · spacing ${launch.strategy.tickSpacing}`} />
              <Metric label="Creator allocation" value="0 tokens" sub="All supply enters liquidity" />
              <Metric label="LP custody" value="Permanently locked" sub={shortTokenValue(launch.strategy.feeSplitter)} />
              <Metric
                label="Beneficiary vault"
                value={launch.creatorFees.beneficiaryMode === "canonical_transferable_nft" ? "Canonical NFT" : launch.creatorFees.beneficiaryMode === "custom_contract" ? "Custom contract" : "None"}
                sub={launch.creatorFees.enabled ? `${launch.creatorFees.nativeFeeShareBps / 100}% native · ${launch.creatorFees.tokenFeeShareBps / 100}% token` : "No beneficiary registration"}
              />
            </div>
            <div className="mt-3 overflow-hidden rounded-xl border border-border/55">
              {launch.creatorFees.feeSplits.map((split) => <div key={split.recipient} className="grid gap-1 border-b border-border/40 px-3 py-2 text-xs last:border-b-0 sm:grid-cols-[minmax(0,1fr)_8rem_8rem_6rem]"><span className="truncate font-mono" title={split.recipient}>{split.recipient}</span><span>Native {split.nativeBps / 100}%</span><span>Token {split.tokenBps / 100}%</span><span>{split.useCallback ? "Callback" : "Direct"}</span></div>)}
            </div>
          </div>
          <Notice icon={<LockKeyhole className="size-4" />} title="Creator-fee terms">
            {launch.creatorFees.termsSummary}
          </Notice>
          <div className="space-y-2">
            {launch.warnings.map((warning) => <div key={warning} className="flex gap-2 rounded-lg bg-amber-500/7 px-3 py-2 text-xs text-amber-100/90"><AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-400" />{warning}</div>)}
          </div>
          {CANCELLABLE.has(launch.status) ? <Button type="button" variant="ghost" size="sm" onClick={onCancel} disabled={cancelling}>{cancelling ? <Loader2 className="size-3.5 animate-spin" /> : <X className="size-3.5" />}Cancel draft</Button> : null}
        </CardContent>
      </Card>
      {launch.transactionPlanId ? (
        <TransactionConfirmationCard
          intentId={launch.transactionPlanId}
          onSubmitted={onSubmitted}
        />
      ) : (
        <div className="rounded-xl border border-dashed border-border p-5 text-center text-sm text-muted-foreground">
          The immutable wallet plan is unavailable. Prepare a fresh launch draft.
        </div>
      )}
    </div>
  );
}

function LiveStatus({ launch, refreshing, onRefresh, onFresh, onRetry }: { launch: TokenLaunchView; refreshing: boolean; onRefresh: () => void; onFresh: () => void; onRetry: () => void }) {
  const [quoteEth, setQuoteEth] = useState("0.01");
  const quote = useMutation({
    mutationFn: async () => tokenLaunchQuoteSchema.parse(await apiFetch(`/api/token-launches/${launch.launchId}/quote`, { method: "POST", body: JSON.stringify({ exactAmountInWei: parseEther(quoteEth).toString() }) })),
  });
  const watchlist = useMutation({
    mutationFn: async (isWatchlisted: boolean) => apiFetch<{ launchId: string; isWatchlisted: boolean }>(`/api/token-launches/${launch.launchId}/watchlist`, { method: "POST", body: JSON.stringify({ isWatchlisted }) }),
  });
  const watchlisted = watchlist.data?.launchId === launch.launchId ? watchlist.data.isWatchlisted : launch.workspaceAsset.isWatchlisted;
  const ready = launch.status === "confirmed" || launch.status === "finalized";
  const failed = TERMINAL.has(launch.status) && !ready;
  const statusIcon = ready
    ? <CheckCircle2 className="size-5 text-emerald-400" />
    : failed
      ? <AlertTriangle className="size-5 text-destructive" />
      : <Loader2 className="size-5 animate-spin text-primary" />;
  return (
    <div className="space-y-5">
      <Card className={launch.status === "finalized" ? "border-emerald-500/30" : "border-primary/20"}>
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div><CardTitle className="flex items-center gap-2">{statusIcon}{STATUS_COPY[launch.status]}</CardTitle><CardDescription className="mt-1">{launch.token.name} · {launch.token.symbol}</CardDescription></div>
            <Button type="button" size="sm" variant="outline" onClick={onRefresh} disabled={refreshing}><RefreshCw className={`size-3.5 ${refreshing ? "animate-spin" : ""}`} />Refresh</Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-5">
          <StatusTimeline status={launch.status} />
          {ready && <AnalysisLink address={launch.token.predictedAddress} />}
          {launch.error ? <div className="rounded-xl border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive" role="alert"><div className="font-medium">{launch.error.code}</div><p className="mt-1">{launch.error.summary}</p></div> : null}
          <div className="grid gap-3 sm:grid-cols-2">
            <SummaryRow label="Token address" value={shortTokenValue(launch.token.predictedAddress)} mono copy={launch.token.predictedAddress ?? undefined} />
            <SummaryRow label="Pool ID" value={shortTokenValue(launch.pool.id)} mono copy={launch.pool.id ?? undefined} />
            <SummaryRow label="Transaction" value={shortTokenValue(launch.transactionHash)} mono copy={launch.transactionHash ?? undefined} />
            <SummaryRow label="Last checked" value={launch.lastChecked.at ? new Date(launch.lastChecked.at).toLocaleString() : "Waiting for network"} />
            {launch.gas.worstCaseNativeCostWei ? <SummaryRow label="Worst-case network fee" value={`${formatEther(BigInt(launch.gas.worstCaseNativeCostWei))} ETH`} /> : null}
            {launch.gas.requiredBalanceWei ? <SummaryRow label="Required balance incl. reserve" value={`${formatEther(BigInt(launch.gas.requiredBalanceWei))} ETH`} /> : null}
          </div>
          {launch.pool.key ? (
            <div>
              <h3 className="text-sm font-medium">Emitted Uniswap v4 PoolKey</h3>
              <div className="mt-2 grid gap-3 sm:grid-cols-2">
                <SummaryRow label="Currency 0 (native ETH)" value={shortTokenValue(launch.pool.key.currency0)} mono copy={launch.pool.key.currency0} />
                <SummaryRow label="Currency 1 (token)" value={shortTokenValue(launch.pool.key.currency1)} mono copy={launch.pool.key.currency1} />
                <SummaryRow label="Fee" value={`${launch.pool.key.fee} pips (${launch.pool.feeBps / 100}%)`} />
                <SummaryRow label="Tick spacing" value={String(launch.pool.key.tickSpacing)} mono />
                <SummaryRow label="Hooks" value={shortTokenValue(launch.pool.key.hooks)} mono copy={launch.pool.key.hooks} />
              </div>
            </div>
          ) : null}
          {launch.creatorFees.enabled ? (
            <div className="space-y-3 rounded-xl border border-primary/20 bg-primary/5 p-4">
              <div>
                <h3 className="text-sm font-medium">{launch.creatorFees.beneficiaryMode === "canonical_transferable_nft" ? "Creator-fee beneficiary NFT" : "Custom beneficiary vault"}</h3>
                <p className="mt-1 text-xs leading-5 text-muted-foreground">
                  {launch.creatorFees.beneficiaryMode === "canonical_transferable_nft"
                    ? "The current NFT owner controls claims. A transfer of this NFT transfers that right. Values include only collected and attributed fees."
                    : "Registration, ownership, transfer, and claims are defined by the selected vault contract. Archer does not infer custom-vault semantics."}
                </p>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <SummaryRow
                  label="Initial beneficiary"
                  value={shortTokenValue(launch.creatorFees.beneficiary)}
                  mono
                  copy={launch.creatorFees.beneficiary ?? undefined}
                />
                {launch.creatorFees.beneficiaryMode === "canonical_transferable_nft" ? <SummaryRow
                  label="Beneficiary NFT ID"
                  value={launch.creatorFees.beneficiaryTokenId ?? "Waiting for verified receipt"}
                  mono
                /> : null}
                {launch.creatorFees.beneficiaryMode === "canonical_transferable_nft" ? <SummaryRow
                   label="Current NFT owner"
                   value={launch.creatorFees.currentOwner
                     ? shortTokenValue(launch.creatorFees.currentOwner)
                     : "Unavailable"}
                  mono={Boolean(launch.creatorFees.currentOwner)}
                  copy={launch.creatorFees.currentOwner ?? undefined}
                /> : null}
                {launch.creatorFees.beneficiaryMode === "canonical_transferable_nft" ? <SummaryRow
                  label="Claimable native ETH"
                  value={launch.creatorFees.claimableNativeWei !== null
                    ? `${formatEther(BigInt(launch.creatorFees.claimableNativeWei))} ETH`
                    : launch.creatorFees.ownershipStatus === "read_unavailable"
                      ? "RPC read unavailable"
                      : "Waiting for registration"}
                /> : null}
                {launch.creatorFees.beneficiaryMode === "canonical_transferable_nft" ? <SummaryRow
                  label={`Claimable ${launch.token.symbol}`}
                  value={launch.creatorFees.claimableTokenRaw !== null
                    ? formatUnits(BigInt(launch.creatorFees.claimableTokenRaw), launch.token.decimals)
                    : launch.creatorFees.ownershipStatus === "read_unavailable"
                      ? "RPC read unavailable"
                      : "Waiting for registration"}
                /> : null}
              </div>
              <p className="text-xs leading-5 text-muted-foreground">
                Archer does not custody the LP position, beneficiary right, or collected fees and does not submit fee collection or claim transactions.
              </p>
              {launch.creatorFees.beneficiaryMode === "canonical_transferable_nft" && launch.creatorFees.beneficiaryTokenId ? (
                <div className="rounded-lg bg-black/15 p-3 font-mono text-[11px] leading-5 text-muted-foreground">
                  Collect: FeeSplitter.collectFees([{launch.creatorFees.beneficiaryTokenId}])<br />
                  Claim as current owner: BeneficiaryVault.claim({launch.creatorFees.beneficiaryTokenId}, minETH, minToken)
                </div>
              ) : null}
              <div className="flex flex-wrap gap-2">
                {launch.creatorFees.beneficiaryVault ? (
                  <a
                    className={buttonVariants({ size: "sm", variant: "outline" })}
                    href={`${launch.chain.explorerUrl}/address/${launch.creatorFees.beneficiaryVault}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Open beneficiary vault <ExternalLink className="size-3.5" />
                  </a>
                ) : null}
                <a
                  className={buttonVariants({ size: "sm", variant: "outline" })}
                  href={`${launch.chain.explorerUrl}/address/${launch.strategy.feeSplitter}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  Open FeeSplitter <ExternalLink className="size-3.5" />
                </a>
              </div>
            </div>
          ) : null}
          {launch.transactionHash ? <a className={buttonVariants({ size: "sm", variant: "outline" })} href={`${launch.chain.explorerUrl}/tx/${launch.transactionHash}`} target="_blank" rel="noreferrer">View transaction <ExternalLink className="size-3.5" /></a> : null}
        </CardContent>
      </Card>
      {ready ? (
        <Card>
          <CardHeader><CardTitle className="text-base">After launch</CardTitle><CardDescription>Quotes come directly from the reviewed Uniswap v4 quoter. Archer never labels this token as official.</CardDescription></CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm text-muted-foreground">
              {launch.workspaceAsset.added
                ? "Added to this workspace as a recent, unverified community ERC-20."
                : "Workspace registration is still being reconciled."}
            </p>
            <div className="flex flex-col gap-2 sm:flex-row"><Input aria-label="ETH quote amount" value={quoteEth} inputMode="decimal" onChange={(event) => setQuoteEth(event.target.value)} /><Button type="button" variant="outline" disabled={quote.isPending} onClick={() => quote.mutate()}>{quote.isPending ? <Loader2 className="size-4 animate-spin" /> : null}Get on-chain quote</Button><Button type="button" variant="outline" disabled>{launch.workspaceAsset.added ? <Check className="size-4" /> : <Loader2 className="size-4 animate-spin" />}{launch.workspaceAsset.added ? "Added to workspace" : "Registering asset"}</Button><Button type="button" variant="outline" disabled={watchlist.isPending} onClick={() => watchlist.mutate(!watchlisted)}>{watchlisted ? "Remove from watchlist" : "Add to watchlist"}</Button></div>
            {quote.data ? <div className="rounded-lg bg-muted/25 p-3 text-sm"><span className="text-muted-foreground">Indicative output: </span><strong>{formatUnits(BigInt(quote.data.amountOutRaw), 18)} {launch.token.symbol}</strong><div className="mt-1 text-xs text-muted-foreground">No slippage guarantee; request an executable terminal quote before trading.</div></div> : null}
            {quote.error ? <p className="text-sm text-destructive" role="alert">{apiErrorMessage(quote.error, "A quote is unavailable for this amount.")}</p> : null}
          </CardContent>
        </Card>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {failed ? <Button type="button" onClick={onRetry}><RefreshCw className="size-4" />Prepare again with same metadata</Button> : null}
        <Button type="button" variant="outline" onClick={onFresh}><Rocket className="size-4" />Create another token</Button>
      </div>
    </div>
  );
}

function LaunchHistory({ launches, loading, error, selectedId, hasMore, loadingMore, onMore, onSelect, onFresh }: {
  launches: TokenLaunchView[]; loading: boolean; error: string | null; selectedId: string | null; hasMore: boolean; loadingMore: boolean; onMore: () => void; onSelect: (launch: TokenLaunchView) => void; onFresh: () => void;
}) {
  return (
    <aside className="xl:sticky xl:top-5 xl:self-start" aria-label="Token launch history">
      <Card>
        <CardHeader><div className="flex items-center justify-between gap-2"><div><CardTitle className="text-base">Your launches</CardTitle><CardDescription>Recent drafts and on-chain results</CardDescription></div><Button type="button" size="sm" variant="outline" onClick={onFresh}><Rocket className="size-3.5" />New</Button></div></CardHeader>
        <CardContent>
          {loading ? <div className="space-y-2">{[1,2,3].map((value) => <div key={value} className="h-16 animate-pulse rounded-xl bg-muted/30" />)}</div> : null}
          {error ? <p className="text-sm text-destructive" role="alert">{error}</p> : null}
          {!loading && !error && launches.length === 0 ? <div className="rounded-xl border border-dashed border-border p-5 text-center"><Clock3 className="mx-auto size-5 text-muted-foreground" /><p className="mt-2 text-sm font-medium">No launches yet</p><p className="mt-1 text-xs text-muted-foreground">Prepared drafts will appear here.</p></div> : null}
          <div className="space-y-2">
            {launches.map((item) => (
              <article key={item.launchId} className={`rounded-xl border transition hover:border-primary/30 ${selectedId === item.launchId ? "border-primary/40 bg-primary/5" : "border-border/55"}`}>
                <button type="button" onClick={() => onSelect(item)} className="w-full p-3 text-left" aria-label={`Open ${item.token.name} launch details${item.token.predictedAddress ? ` at ${item.token.predictedAddress}` : ""}`}>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0"><div className="truncate text-sm font-medium">{item.token.name}</div><div className="mt-0.5 font-mono text-xs text-muted-foreground">{item.token.symbol} · {shortTokenValue(item.token.predictedAddress)}</div></div>
                    <div className="flex flex-col items-end gap-1"><StatusBadge status={item.status} /><Badge variant="outline" className="text-[9px]">Unverified</Badge></div>
                  </div>
                  <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1 text-[10px] text-muted-foreground">
                    <div><dt>Creator wallet</dt><dd className="font-mono text-foreground">{shortTokenValue(item.wallet, 6, 4)}</dd></div>
                    <div><dt>Vault fee share</dt><dd className="text-foreground">{item.creatorFees.enabled ? `${item.creatorFees.nativeFeeShareBps / 100}% native · ${item.creatorFees.tokenFeeShareBps / 100}% token` : "No vault"}</dd></div>
                    <div><dt>Created</dt><dd className="text-foreground">{new Date(item.createdAt).toLocaleString()}</dd></div>
                    <div><dt>Submitted</dt><dd className="text-foreground">{item.submittedAt ? new Date(item.submittedAt).toLocaleString() : "—"}</dd></div>
                    <div><dt>Confirmed</dt><dd className="text-foreground">{item.confirmedAt ? new Date(item.confirmedAt).toLocaleString() : "—"}</dd></div>
                  </dl>
                </button>
                {item.transactionHash ? <a className="flex items-center gap-1 border-t border-border/50 px-3 py-2 text-[11px] text-primary hover:underline" href={`${item.chain.explorerUrl}/tx/${item.transactionHash}`} target="_blank" rel="noreferrer">Transaction {shortTokenValue(item.transactionHash)} <ExternalLink className="size-3" /></a> : null}
              </article>
            ))}
          </div>
          {hasMore ? <Button className="mt-3 w-full" type="button" variant="ghost" size="sm" disabled={loadingMore} onClick={onMore}>{loadingMore ? <Loader2 className="size-3.5 animate-spin" /> : null}Load more</Button> : null}
        </CardContent>
      </Card>
    </aside>
  );
}

function StatusTimeline({ status }: { status: TokenLaunchStatus }) {
  const reached = status === "finalized" ? 4 : status === "confirmed" ? 3 : ["submitted", "reorged"].includes(status) ? 2 : 1;
  const stages = ["Prepared", "Submitted", "Sequencer confirmed", "Ethereum finalized"];
  return <ol className="grid grid-cols-4 gap-1" aria-label="Finality progress">{stages.map((label, index) => { const number = index + 1; return <li key={label} className="text-center"><div className={`h-1.5 rounded-full ${number <= reached ? "bg-primary" : "bg-muted"}`} /><div className={`mt-2 text-[10px] sm:text-xs ${number <= reached ? "text-foreground" : "text-muted-foreground"}`}>{label}</div></li>; })}</ol>;
}

function Field({ label, htmlFor, hint, children }: { label: string; htmlFor: string; hint?: string; children: React.ReactNode }) {
  return <div className="space-y-2"><div className="flex items-center justify-between gap-3"><Label htmlFor={htmlFor}>{label}</Label>{hint ? <span className="text-[11px] text-muted-foreground">{hint}</span> : null}</div>{children}</div>;
}

function StepActions({ back, error, children }: { back?: (() => void) | undefined; error: string | null; children: React.ReactNode }) {
  return <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/50 pt-4"><div>{back ? <Button type="button" variant="ghost" onClick={back}><ArrowLeft className="size-4" />Back</Button> : null}</div><div className="flex flex-col items-end gap-2">{error ? <p className="max-w-md text-right text-sm text-destructive" role="alert">{error}</p> : null}{children}</div></div>;
}

function Metric({ label, value, sub }: { label: string; value: string; sub: string }) {
  return <div className="rounded-xl border border-border/60 bg-muted/15 p-4"><div className="text-[11px] uppercase tracking-wider text-muted-foreground">{label}</div><div className="mt-1.5 font-semibold">{value}</div><div className="mt-1 text-xs text-muted-foreground">{sub}</div></div>;
}

function Notice({ icon, title, children }: { icon: React.ReactNode; title: string; children: React.ReactNode }) {
  return <div className="flex gap-3 rounded-xl border border-primary/15 bg-primary/5 p-4 text-sm"><span className="mt-0.5 text-primary">{icon}</span><div><div className="font-medium">{title}</div><p className="mt-1 text-xs leading-5 text-muted-foreground">{children}</p></div></div>;
}

function SummaryRow({ label, value, mono, copy }: { label: string; value: string; mono?: boolean; copy?: string | undefined }) {
  const [copyResult, setCopyResult] = useState<{ value: string; success: boolean }>();
  const copied = copyResult?.value === copy ? copyResult?.success : undefined;
  return (
    <div className="rounded-xl border border-border/55 bg-muted/10 p-3">
      <div className="text-[11px] text-muted-foreground">{label}</div>
      <div className="mt-1 flex items-center gap-2">
        <span className={`min-w-0 truncate text-sm ${mono ? "font-mono" : "font-medium"}`} aria-label={copy ? `${label}: ${copy}` : undefined} title={copy}>{value}</span>
        {copy ? (
          <button
            type="button"
            className="shrink-0 text-muted-foreground hover:text-foreground"
            aria-label={`Copy ${label}`}
            onClick={() => {
              void copyTextToClipboard(copy).then((success) => setCopyResult({ value: copy, success }));
            }}
          >
            {copied ? <Check className="size-3.5 text-emerald-400" /> : <Copy className="size-3.5" />}
          </button>
        ) : null}
      </div>
      <p role="status" className={copied === false ? "mt-1 break-all text-xs text-muted-foreground" : "sr-only"}>
        {copied === false ? `Copy failed. Select this value to copy it: ${copy}` : copied ? "Copied" : ""}
      </p>
    </div>
  );
}

function StatusBadge({ status }: { status: TokenLaunchStatus }) {
  const successful = status === "confirmed" || status === "finalized";
  const failed = TERMINAL.has(status) && !successful;
  return <Badge variant={failed ? "destructive" : successful ? "default" : "secondary"} className="max-w-32 truncate text-[10px]">{STATUS_COPY[status]}</Badge>;
}
