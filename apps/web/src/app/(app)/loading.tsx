export default function AppLoading() {
  return (
    <div className="workspace-loading" aria-label="Loading workspace">
      <div className="space-y-4" aria-hidden>
        <div className="h-9 w-48 animate-pulse rounded-lg bg-white/[0.03]" />
        <div className="h-40 animate-pulse rounded-xl bg-white/[0.03]" />
        <div className="grid grid-cols-3 gap-2">
          <div className="h-20 animate-pulse rounded-xl bg-white/[0.03]" />
          <div className="h-20 animate-pulse rounded-xl bg-white/[0.03]" />
          <div className="h-20 animate-pulse rounded-xl bg-white/[0.03]" />
        </div>
        <div className="h-96 animate-pulse rounded-xl bg-white/[0.03]" />
      </div>
    </div>
  );
}
