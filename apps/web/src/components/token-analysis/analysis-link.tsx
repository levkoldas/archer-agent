import Link from "next/link";
import { analysisAddressSchema } from "@robinhood-agent/shared";
export function AnalysisLink({ address, chainId = 4663 }: { address: string | null | undefined; chainId?: number }) {
  const parsed = analysisAddressSchema.safeParse(address);
  if (chainId !== 4663 || !parsed.success) return null;
  return (
    <Link
      href={`/token-analysis?address=${encodeURIComponent(parsed.data)}`}
      className="inline-flex rounded-lg border border-border px-3 py-2 text-xs text-primary hover:border-primary focus-visible:outline-2 focus-visible:outline-primary"
    >
      Analyze token
    </Link>
  );
}
