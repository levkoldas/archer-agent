/**
 * Package-internal primitives. High-level consumers use `index.ts`; gateway
 * and worker integrations that need the deeper surface import from here.
 */
export { RemoteBoundaryError, asRemoteError, classifyRemoteError, httpStatusFromError } from "./remote-errors.js";
export type { RemoteErrorCode } from "./remote-errors.js";
export { canonicalizeRemoteUrl, canonicalOrigin, endpointPathHash, endpointUrlHash, isLocalHostname } from "./url-identity.js";
export type { RemoteEndpointIdentity } from "./url-identity.js";
export { isBlockedAddress, validateAddressSet } from "./address-policy.js";
export { resolvePinnedAddresses } from "./dns-resolver.js";
export { pinnedLookup, resolveEgressMode } from "./pinned-dispatcher.js";
export type { EgressMode } from "./pinned-dispatcher.js";
export {
  createGuardedAuthorizationFetch,
  createGuardedFetch,
  createSameOriginProtocolFetch,
  guardedFetchCore,
  validateRemoteOrigin,
  validateUrlForEgress,
} from "./guarded-fetch.js";
export type { GuardedFetchOptions, ValidatedEgressUrl } from "./guarded-fetch.js";
export { evaluateRedirect, isRedirectStatus } from "./redirect-policy.js";
export type { RedirectPolicy } from "./redirect-policy.js";
export {
  buildOutboundHeaders,
  isAllowedOutboundHeader,
  normalizeHeaderName,
  validateCredentialHeaderName,
} from "./header-policy.js";
export type { SafeHeaderBag } from "./header-policy.js";
export { credentialBindingFingerprint } from "./credential-binding.js";
export type { CredentialBindingInput } from "./credential-binding.js";
export { redactedRemoteDiagnostic } from "./diagnostics.js";
export type { RedactedRemoteDiagnostic } from "./diagnostics.js";
