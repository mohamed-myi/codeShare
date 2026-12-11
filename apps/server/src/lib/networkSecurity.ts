import type { IncomingHttpHeaders } from "node:http";
import { isIP } from "node:net";
import type { Config } from "../config.js";

export interface ClientIpPolicy {
  trustedProxyIps: readonly string[];
  /** With N > 0, the client IP is the Nth X-Forwarded-For entry from the right. */
  trustedProxyHops: number;
}

interface ClientIpSource {
  remoteAddress?: string;
  forwardedForHeader?: string | string[];
}

interface ForwardedRequest {
  socket: { remoteAddress?: string };
  headers: IncomingHttpHeaders;
}

function normalizeIp(ip: string): string {
  const value = ip.trim().toLowerCase();
  const mappedIpv4 = value.startsWith("::ffff:") ? value.slice(7) : "";
  return isIP(mappedIpv4) === 4 ? mappedIpv4 : value;
}

export function isOriginAllowed(options: {
  origin: string | undefined;
  allowedOrigins: readonly string[];
  host?: string | string[];
  forwardedProto?: string | string[];
}): boolean {
  const sameOrigin = resolveSameOrigin({
    host: firstHeaderValue(options.host),
    forwardedProto: firstForwardedProto(options.forwardedProto),
  });

  if (!options.origin) {
    // Browsers omit the Origin header only on same-origin GETs (e.g. Socket.io's
    // initial polling request when the client is served by this server), while
    // cross-site browser requests always carry one. Stay default-deny by
    // requiring the request's own origin to be allow-listed.
    return sameOrigin !== null && options.allowedOrigins.includes(sameOrigin);
  }

  if (options.allowedOrigins.includes(options.origin)) {
    return true;
  }

  return sameOrigin === options.origin;
}

function resolveSameOrigin(options: { host?: string; forwardedProto?: string }): string | null {
  if (!options.host) {
    return null;
  }

  // Direct connections reach the server over plain HTTP; TLS terminates at a
  // proxy that sets x-forwarded-proto.
  const proto = options.forwardedProto ?? "http";
  if (proto !== "http" && proto !== "https") {
    return null;
  }

  return `${proto}://${options.host}`;
}

function firstHeaderValue(header: string | string[] | undefined): string | undefined {
  if (Array.isArray(header)) {
    return header[0];
  }

  return header;
}

function firstForwardedProto(header: string | string[] | undefined): string | undefined {
  return firstHeaderValue(header)?.split(",")[0]?.trim().toLowerCase();
}

/**
 * Resolves the client IP from the peer address and X-Forwarded-For.
 * Reads the header from the right only, because the client controls its left side.
 */
export function extractClientIp(opts: ClientIpSource & ClientIpPolicy): string {
  const peer = opts.remoteAddress ? normalizeIp(opts.remoteAddress) : null;
  const forwarded = validIp(pickForwardedEntry(opts, peer));
  return forwarded ?? peer ?? "unknown";
}

export function clientIpFromRequest(
  request: ForwardedRequest,
  config: Pick<Config, "TRUSTED_PROXY_IPS" | "TRUSTED_PROXY_HOPS">,
): string {
  return extractClientIp({
    remoteAddress: request.socket.remoteAddress,
    forwardedForHeader: request.headers["x-forwarded-for"],
    trustedProxyIps: config.TRUSTED_PROXY_IPS,
    trustedProxyHops: config.TRUSTED_PROXY_HOPS,
  });
}

function pickForwardedEntry(
  opts: ClientIpSource & ClientIpPolicy,
  peer: string | null,
): string | undefined {
  const entries = forwardedEntries(opts.forwardedForHeader);
  if (opts.trustedProxyHops > 0) {
    return entries[entries.length - opts.trustedProxyHops];
  }

  const trustedProxyIps = new Set(opts.trustedProxyIps.map(normalizeIp));
  if (!peer || !trustedProxyIps.has(peer)) {
    return undefined;
  }

  return lastUntrustedEntry(entries, trustedProxyIps);
}

function lastUntrustedEntry(
  entries: readonly string[],
  trustedProxyIps: ReadonlySet<string>,
): string | undefined {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (!trustedProxyIps.has(normalizeIp(entry))) {
      return entry;
    }
  }

  return undefined;
}

function forwardedEntries(header: string | string[] | undefined): string[] {
  if (header === undefined) {
    return [];
  }

  // Repeated headers arrive in order, so joining keeps the right-hand side intact.
  const joined = Array.isArray(header) ? header.join(",") : header;
  return joined.split(",");
}

function validIp(candidate: string | undefined): string | null {
  if (candidate === undefined) {
    return null;
  }

  const normalized = normalizeIp(candidate);
  return isIP(normalized) === 0 ? null : normalized;
}

/**
 * Rate-limit key for a client IP. IPv6 is masked to its /64,
 * because one host normally controls a whole /64.
 */
export function rateLimitKey(clientIp: string): string {
  const normalized = normalizeIp(clientIp);
  const version = isIP(normalized);
  if (version === 0) {
    return clientIp;
  }
  if (version === 4) {
    return normalized;
  }

  const prefix = expandIpv6(normalized.split("%")[0]).slice(0, 4);
  return `${prefix.map((group) => group.toString(16)).join(":")}::/64`;
}

function expandIpv6(address: string): number[] {
  const [head, tail] = address.split("::");
  const headGroups = ipv6Groups(head);
  if (tail === undefined) {
    return headGroups;
  }

  const tailGroups = ipv6Groups(tail);
  const zeros = new Array<number>(8 - headGroups.length - tailGroups.length).fill(0);
  return [...headGroups, ...zeros, ...tailGroups];
}

function ipv6Groups(part: string): number[] {
  if (part === "") {
    return [];
  }

  return part.split(":").flatMap((group) => {
    if (!group.includes(".")) {
      return [Number.parseInt(group, 16)];
    }
    // An embedded IPv4 suffix fills the last 2 groups.
    const [a, b, c, d] = group.split(".").map(Number);
    return [a * 256 + b, c * 256 + d];
  });
}
