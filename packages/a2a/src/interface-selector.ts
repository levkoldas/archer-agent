import { canonicalizeRemoteUrl, isLocalHostname, RemoteBoundaryError } from "@robinhood-agent/remote-security";
import { A2A_OUTBOUND_BINDING_SCHEMA, A2A_PROTOCOL_VERSION, type A2aBinding, type OutboundA2aBinding } from "./constants.js";
import type { NormalizedA2aInterface } from "./card-normalizer.js";
import type { A2aAgentConnectionRow } from "./repository.js";

type InterfaceIdentity = Pick<NormalizedA2aInterface, "binding" | "url" | "origin" | "protocolVersion">;

/** Only bindings carried by the guarded HTTPS client can be used outbound. */
export function supportsOutboundInterface<T extends InterfaceIdentity>(
  iface: T,
  credentialOrigin: string | null,
): iface is T & { binding: OutboundA2aBinding } {
  if (!A2A_OUTBOUND_BINDING_SCHEMA.safeParse(iface.binding).success ||
      iface.protocolVersion !== A2A_PROTOCOL_VERSION ||
      (credentialOrigin !== null && iface.origin !== credentialOrigin)) return false;
  try {
    const { url, origin } = canonicalizeRemoteUrl(iface.url);
    return iface.origin === origin && !isLocalHostname(url.hostname);
  } catch (error) {
    if (error instanceof RemoteBoundaryError) return false;
    throw error;
  }
}

/** Pick the first usable advertised binding unless a usable preference was supplied. */
export function selectInterface(
  interfaces: readonly NormalizedA2aInterface[],
  preferredBinding: A2aBinding | null,
  credentialOrigin: string | null,
) {
  const eligible = interfaces.filter((iface) => supportsOutboundInterface(iface, credentialOrigin));
  return eligible.find((iface) => iface.binding === preferredBinding) ?? eligible[0];
}

export function selectedOutboundInterface<T extends InterfaceIdentity & {
  selected: boolean; supportedByArcher: boolean; cardRevision: number; tenant: string | null;
}>(
  connection: A2aAgentConnectionRow,
  interfaces: readonly T[],
) {
  const selected = interfaces.find((iface) => iface.selected);
  if (!selected?.supportedByArcher || selected.cardRevision !== connection.cardRevision ||
      selected.url !== connection.selectedInterfaceUrl ||
      selected.origin !== connection.selectedInterfaceOrigin || selected.binding !== connection.selectedBinding ||
      selected.protocolVersion !== connection.selectedProtocolVersion || selected.tenant !== connection.selectedTenant ||
      !supportsOutboundInterface(selected, connection.authType === "none" ? null : connection.cardOrigin)) return undefined;
  return selected;
}
