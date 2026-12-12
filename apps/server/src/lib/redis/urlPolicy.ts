import { BlockList, isIP } from "node:net";

// Loopback, and the private ranges a VPC or a container network uses.
const LOCAL_ADDRESSES = new BlockList();
LOCAL_ADDRESSES.addSubnet("127.0.0.0", 8, "ipv4");
LOCAL_ADDRESSES.addSubnet("10.0.0.0", 8, "ipv4");
LOCAL_ADDRESSES.addSubnet("172.16.0.0", 12, "ipv4");
LOCAL_ADDRESSES.addSubnet("192.168.0.0", 16, "ipv4");
LOCAL_ADDRESSES.addAddress("::1", "ipv6");

// The names the repo's own runners use: Docker Compose's service and the loopback name.
const LOCAL_HOST_NAMES = new Set(["localhost", "redis"]);

/** True for rediss://, or redis:// to a loopback or private-range address or a listed local name. */
export function isRedisUrlAllowedInProduction(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol === "rediss:") return true;
  if (parsed.protocol !== "redis:") return false;

  // Non-special URLs keep the host's case and the IPv6 brackets.
  const host = parsed.hostname.toLowerCase().replace(/^\[(.*)\]$/, "$1");
  const version = isIP(host);
  if (version === 4) return LOCAL_ADDRESSES.check(host, "ipv4");
  // IPv4-mapped IPv6 addresses are checked against the IPv4 ranges.
  if (version === 6) return LOCAL_ADDRESSES.check(host, "ipv6");
  return LOCAL_HOST_NAMES.has(host);
}
