import { redirect } from "next/navigation";

/**
 * /prices — consolidated into /stocks (§34). The separation between the
 * Chainlink-era /stocks page and the RHJ /prices page no longer exists: the
 * Stocks workspace now shows the RHJ reference price in its table and the
 * full RHJ reference card in the Stock Token detail panel. This route
 * redirects so old bookmarks/links keep working.
 */
export default function PricesPage() {
  redirect("/stocks");
}
