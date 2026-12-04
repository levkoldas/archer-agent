import { RemoteBoundaryError } from "./remote-errors.js";

export type RedirectPolicy =
  | { kind: "deny" }
  | { kind: "same_origin"; maxRedirects: number }
  | { kind: "authorization_plane"; maxRedirects: number };

export function isRedirectStatus(status: number): boolean {
  return [301, 302, 303, 307, 308].includes(status);
}

/** Evaluate a redirect candidate against the active policy. Returns the next
 *  URL or throws a bounded error. */
export function evaluateRedirect(
  status: number,
  location: string | null,
  currentUrl: URL,
  origin: string,
  policy: RedirectPolicy,
  redirectsSeen: number,
): URL {
  if (policy.kind === "deny" || !location || redirectsSeen >= policy.maxRedirects) {
    throw new RemoteBoundaryError("remote_redirect_not_allowed");
  }
  let next: URL;
  try {
    next = new URL(location, currentUrl);
  } catch (error) {
    throw new RemoteBoundaryError("remote_redirect_not_allowed", { cause: error });
  }
  if (policy.kind === "same_origin" && next.origin !== origin) {
    throw new RemoteBoundaryError("remote_redirect_not_allowed");
  }
  if (next.username || next.password || next.hash) throw new RemoteBoundaryError("remote_redirect_not_allowed");
  return next;
}
