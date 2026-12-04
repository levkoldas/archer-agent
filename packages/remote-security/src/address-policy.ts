import { isIP } from "node:net";

/**
 * IPv4/IPv6 special-use rejection policy. A resolved address is eligible only
 * if it is globally routable unicast space that is not IANA special-purpose,
 * benchmark, documentation, transition, or metadata range. IPv4-mapped IPv6
 * addresses are evaluated by their embedded IPv4 address.
 */

function blockedIpv4(address: string): boolean {
  const octets = address.split(".").map(Number);
  if (octets.length !== 4 || octets.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return true;
  const [a = 0, b = 0, c = 0] = octets;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && c === 0) ||
    (a === 192 && b === 0 && c === 2) ||
    (a === 192 && b === 31 && c === 196) ||
    (a === 192 && b === 52 && c === 193) ||
    (a === 192 && b === 88 && c === 99) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 175 && c === 48) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224
  );
}

function blockedIpv6(input: string): boolean {
  const address = input.toLowerCase().split("%")[0] ?? input.toLowerCase();
  const mapped = address.match(/^(?:::ffff:)?(\d+\.\d+\.\d+\.\d+)$/)?.[1];
  if (mapped) return blockedIpv4(mapped);
  const hextets = address.split(":");
  const first = Number.parseInt(hextets[0] || "0", 16);
  const second = Number.parseInt(hextets[1] || "0", 16);
  // Only globally routable unicast space is eligible. Then remove IANA
  // special-purpose, transition, benchmarking, and documentation prefixes.
  if (!Number.isFinite(first) || first < 0x2000 || first > 0x3fff) return true;
  return (
    (first === 0x2001 && second <= 0x01ff) ||
    address.startsWith("2001:db8:") ||
    address.startsWith("2002:") ||
    (first === 0x3fff && second <= 0x0fff) ||
    address.startsWith("2620:4f:8000:")
  );
}

/** True when the address is not eligible for direct Archer egress. */
export function isBlockedAddress(address: string): boolean {
  const family = isIP(address);
  return family === 4 ? blockedIpv4(address) : family === 6 ? blockedIpv6(address) : true;
}

/** Validates a complete DNS response set: non-empty and every record eligible. */
export function validateAddressSet(addresses: readonly string[]): void {
  if (addresses.length === 0) throw new Error("DNS returned an empty address set");
  for (const address of addresses) {
    if (isBlockedAddress(address)) {
      throw new Error(`DNS response contains an ineligible address: ${address}`);
    }
  }
}
