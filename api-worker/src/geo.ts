/**
 * Access control at the edge: sanctioned/embargoed region block plus
 * commercial-VPN exit detection.
 *
 * Cloudflare free plans expose `request.cf` (country, ASN) on every request
 * but no commercial IP-intelligence, so VPN blocking works by ASN: the list
 * below covers the networks commercial VPN providers rent their exit nodes
 * from (M247 family and the big cloud hosts they resell). Extend the sets as
 * needed — no deploy-time coupling.
 *
 * Requests without `cf` (local dev, tests) are allowed through.
 */

declare global {
  // DOM's lib types lack Workers' `cf` on Request; augment it here.
  // eslint-disable-next-line @typescript-eslint/no-empty-interface
  interface Request {
    readonly cf?: CfInfo;
  }
}

export interface CfInfo {
  country?: string;
  asn?: number;
  asOrganization?: string;
}

export interface AccessDecision {
  allowed: boolean;
  reason?: "region_blocked" | "vpn_blocked";
  detail?: string;
}

/** Regions the service refuses outright (ISO-3166 alpha-2). */
export const BLOCKED_COUNTRIES: ReadonlySet<string> = new Set([
  "RU", // Russia
  "BY", // Belarus
]);

/**
 * ASNs that commercial VPN providers run exits on. Blocking these catches
 * RU/BY users hopping through foreign VPNs (their exit lives in one of these
 * networks), and blocks VPNs from anywhere while at it.
 */
export const VPN_ASNS: ReadonlySet<number> = new Set([
  9009, // M247 Europe / M247 Ltd — NordVPN, Surfshark, many others
  204915, // TorGuard / AnchorFree family
  53667, // FranTech Solutions (TShield, PIA resellers)
  200651, // FlokiNET (VPN exits, privacy hosts)
  206092, // Nikolas Maniatis / vpn-pro exits
  212238, // Windscribe / various VPN resellers
  210558, // Xhost / small VPN exits
  // large clouds VPNs rent from
  14061, // DigitalOcean
  16509, // Amazon AWS
  15169, // Google Cloud
  8075, // Microsoft Azure
  16276, // OVH
  51167, // Contabo
  63949, // Akamai/Linode
  20473, // Vultr
]);

/** Never applied when the operator sets this env var. */
export function accessControlDisabled(env: { GEO_BLOCK_DISABLED?: string }): boolean {
  return env.GEO_BLOCK_DISABLED === "1" || env.GEO_BLOCK_DISABLED === "true";
}

export function evaluateAccess(cf: CfInfo | undefined): AccessDecision {
  if (!cf) return { allowed: true };
  const country = typeof cf.country === "string" ? cf.country.toUpperCase() : "";
  if (country && BLOCKED_COUNTRIES.has(country)) {
    return { allowed: false, reason: "region_blocked", detail: country };
  }
  if (typeof cf.asn === "number" && VPN_ASNS.has(cf.asn)) {
    return {
      allowed: false,
      reason: "vpn_blocked",
      detail: String(cf.asn),
    };
  }
  return { allowed: true };
}
