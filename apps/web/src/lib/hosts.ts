import { getEnv } from "@robinhood-agent/config";

const productRoutePattern =
  /^\/(?:agent|connections|token-analysis|stocks|prices|research|portfolio|orders|watchlists|todos|scans|automations|settings|login|two-factor|terminal|launch)(?:\/|$)/u;
const productApiPattern = /^\/api(?:\/(?!health(?:\/|$)|mesh(?:\/|$))|$)/u;

function normalizeRequestHost(hostHeader: string | null | undefined): string {
  return (hostHeader ?? "").split(",")[0]?.trim().toLowerCase() ?? "";
}

export function requestHostFromHeaders(headers: Headers): string {
  return normalizeRequestHost(headers.get("host"));
}

export function isSplitDeployment(env = getEnv()): boolean {
  return new URL(env.APP_ORIGIN).host.toLowerCase() !== new URL(env.SITE_ORIGIN).host.toLowerCase();
}

export function isAppHost(host: string, env = getEnv()): boolean {
  return host === new URL(env.APP_ORIGIN).host.toLowerCase();
}

export function isSiteHost(host: string, env = getEnv()): boolean {
  return host === new URL(env.SITE_ORIGIN).host.toLowerCase();
}

export function isProductPath(pathname: string): boolean {
  return productRoutePattern.test(pathname) || productApiPattern.test(pathname);
}
