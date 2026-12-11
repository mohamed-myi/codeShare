import { describe, expect, it } from "vitest";
import { extractClientIp, isOriginAllowed, rateLimitKey } from "../networkSecurity.js";

describe("networkSecurity", () => {
  it("uses the remote address when the proxy is not trusted", () => {
    expect(
      extractClientIp({
        remoteAddress: "::ffff:127.0.0.1",
        forwardedForHeader: "198.51.100.10, 203.0.113.1",
        trustedProxyIps: [],
        trustedProxyHops: 0,
      }),
    ).toBe("127.0.0.1");
  });

  it("uses the entry the trusted proxy appended, not the client-supplied first entry", () => {
    expect(
      extractClientIp({
        remoteAddress: "::ffff:127.0.0.1",
        forwardedForHeader: "198.51.100.10, 203.0.113.1",
        trustedProxyIps: ["127.0.0.1"],
        trustedProxyHops: 0,
      }),
    ).toBe("203.0.113.1");
  });

  it("rejects missing origins when an allowlist is configured", () => {
    expect(isOriginAllowed({ origin: undefined, allowedOrigins: ["http://localhost:5173"] })).toBe(
      false,
    );
  });

  it("accepts matching origins from the allowlist", () => {
    expect(
      isOriginAllowed({
        origin: "http://localhost:5173",
        allowedOrigins: ["http://localhost:5173"],
      }),
    ).toBe(true);
  });

  it("returns 'unknown' when remoteAddress is undefined and no proxy", () => {
    expect(
      extractClientIp({ remoteAddress: undefined, trustedProxyIps: [], trustedProxyHops: 0 }),
    ).toBe("unknown");
  });

  it("falls back to remote address when trusted proxy has no forwarded header", () => {
    expect(
      extractClientIp({
        remoteAddress: "::ffff:10.0.0.1",
        forwardedForHeader: undefined,
        trustedProxyIps: ["10.0.0.1"],
        trustedProxyHops: 0,
      }),
    ).toBe("10.0.0.1");
  });

  it("rejects all origins when allowlist is empty", () => {
    expect(isOriginAllowed({ origin: "https://anything.com", allowedOrigins: [] })).toBe(false);
  });

  it("rejects non-matching origins", () => {
    expect(
      isOriginAllowed({ origin: "https://evil.com", allowedOrigins: ["http://localhost:5173"] }),
    ).toBe(false);
  });

  it("allows missing origins when the host maps to an allow-listed origin", () => {
    // Browsers omit the Origin header on same-origin GETs (Socket.io's first
    // polling request), so same-origin deployments must pass via the Host header.
    expect(
      isOriginAllowed({
        origin: undefined,
        allowedOrigins: ["http://localhost:8080"],
        host: "localhost:8080",
      }),
    ).toBe(true);
  });

  it("allows missing origins behind a trusted proxy when the forwarded host is allow-listed", () => {
    expect(
      isOriginAllowed({
        origin: undefined,
        allowedOrigins: ["https://codeshare.run.app"],
        host: "codeshare.run.app",
        forwardedProto: "https",
      }),
    ).toBe(true);
  });

  it("rejects missing origins when the host is not allow-listed", () => {
    expect(
      isOriginAllowed({
        origin: undefined,
        allowedOrigins: ["http://localhost:8080"],
        host: "evil.example",
      }),
    ).toBe(false);
  });

  it("rejects missing origins when the forwarded proto is invalid", () => {
    expect(
      isOriginAllowed({
        origin: undefined,
        allowedOrigins: ["ftp://localhost:8080"],
        host: "localhost:8080",
        forwardedProto: "ftp",
      }),
    ).toBe(false);
  });
});

describe("extractClientIp with trusted proxy IPs (hops = 0)", () => {
  const trusted = { trustedProxyIps: ["10.0.0.1", "10.0.0.2"], trustedProxyHops: 0 };

  it("skips trusted proxies from the right and returns the first untrusted entry", () => {
    expect(
      extractClientIp({
        ...trusted,
        remoteAddress: "10.0.0.1",
        forwardedForHeader: "6.6.6.6, 203.0.113.7, 10.0.0.2",
      }),
    ).toBe("203.0.113.7");
  });

  it("falls back to the peer when the entry before the proxy is malformed", () => {
    expect(
      extractClientIp({
        ...trusted,
        remoteAddress: "10.0.0.1",
        forwardedForHeader: "203.0.113.7, not-an-ip",
      }),
    ).toBe("10.0.0.1");
  });

  it("falls back to the peer when every entry is a trusted proxy", () => {
    expect(
      extractClientIp({
        ...trusted,
        remoteAddress: "10.0.0.1",
        forwardedForHeader: "10.0.0.2",
      }),
    ).toBe("10.0.0.1");
  });
});

describe("extractClientIp with trusted proxy hops", () => {
  it("uses the last entry when hops is 1, whatever the peer address", () => {
    expect(
      extractClientIp({
        remoteAddress: "169.254.8.1",
        forwardedForHeader: "6.6.6.6, 203.0.113.5",
        trustedProxyIps: [],
        trustedProxyHops: 1,
      }),
    ).toBe("203.0.113.5");
  });

  it("ignores a spoofed first entry", () => {
    const fromClient = (header: string) =>
      extractClientIp({
        remoteAddress: "169.254.8.1",
        forwardedForHeader: header,
        trustedProxyIps: [],
        trustedProxyHops: 1,
      });

    expect(fromClient("1.1.1.1, 203.0.113.5")).toBe("203.0.113.5");
    expect(fromClient("9.9.9.9, 203.0.113.5")).toBe("203.0.113.5");
  });

  it("uses the second entry from the right when hops is 2", () => {
    expect(
      extractClientIp({
        remoteAddress: "169.254.8.1",
        forwardedForHeader: "6.6.6.6, 203.0.113.5, 35.191.0.1",
        trustedProxyIps: [],
        trustedProxyHops: 2,
      }),
    ).toBe("203.0.113.5");
  });

  it("ignores the trusted proxy IP list when hops is set", () => {
    expect(
      extractClientIp({
        remoteAddress: "10.0.0.1",
        forwardedForHeader: "203.0.113.5, 10.0.0.2",
        trustedProxyIps: ["10.0.0.1", "10.0.0.2"],
        trustedProxyHops: 1,
      }),
    ).toBe("10.0.0.2");
  });

  it("falls back to the peer when the header has fewer entries than hops", () => {
    expect(
      extractClientIp({
        remoteAddress: "169.254.8.1",
        forwardedForHeader: "203.0.113.5",
        trustedProxyIps: [],
        trustedProxyHops: 2,
      }),
    ).toBe("169.254.8.1");
  });

  it("falls back to the peer when the header is missing", () => {
    expect(
      extractClientIp({
        remoteAddress: "169.254.8.1",
        forwardedForHeader: undefined,
        trustedProxyIps: [],
        trustedProxyHops: 1,
      }),
    ).toBe("169.254.8.1");
  });

  it.each([
    ["a hostname", "203.0.113.5, proxy.internal"],
    ["an empty entry", "203.0.113.5, "],
    ["an address with a port", "203.0.113.5, 198.51.100.4:443"],
    ["a bracketed IPv6 address", "203.0.113.5, [2001:db8::1]"],
  ])("falls back to the peer when the chosen entry is %s", (_label, header) => {
    expect(
      extractClientIp({
        remoteAddress: "169.254.8.1",
        forwardedForHeader: header,
        trustedProxyIps: [],
        trustedProxyHops: 1,
      }),
    ).toBe("169.254.8.1");
  });

  it("strips the IPv6-mapped IPv4 prefix from the chosen entry", () => {
    expect(
      extractClientIp({
        remoteAddress: "169.254.8.1",
        forwardedForHeader: "6.6.6.6, ::ffff:203.0.113.9",
        trustedProxyIps: [],
        trustedProxyHops: 1,
      }),
    ).toBe("203.0.113.9");
  });

  it("accepts a plain IPv6 entry", () => {
    expect(
      extractClientIp({
        remoteAddress: "169.254.8.1",
        forwardedForHeader: "2001:db8::1",
        trustedProxyIps: [],
        trustedProxyHops: 1,
      }),
    ).toBe("2001:db8::1");
  });

  it("keeps the full IPv6 address, so logs show the exact client", () => {
    expect(
      extractClientIp({
        remoteAddress: "169.254.8.1",
        forwardedForHeader: "2001:db8:1:2::abcd",
        trustedProxyIps: [],
        trustedProxyHops: 1,
      }),
    ).toBe("2001:db8:1:2::abcd");
  });

  it("reads repeated headers in order, so the last header holds the last entry", () => {
    expect(
      extractClientIp({
        remoteAddress: "169.254.8.1",
        forwardedForHeader: ["6.6.6.6", "203.0.113.5"],
        trustedProxyIps: [],
        trustedProxyHops: 1,
      }),
    ).toBe("203.0.113.5");
  });
});

describe("rateLimitKey", () => {
  it("keeps IPv4 addresses as they are", () => {
    expect(rateLimitKey("203.0.113.5")).toBe("203.0.113.5");
  });

  it("uses the IPv4 address inside an IPv4-mapped IPv6 address", () => {
    expect(rateLimitKey("::ffff:203.0.113.5")).toBe("203.0.113.5");
  });

  it("gives 2 addresses in one IPv6 /64 the same key", () => {
    expect(rateLimitKey("2001:db8:1:2::a")).toBe(rateLimitKey("2001:db8:1:2:ffff:ffff:ffff:ffff"));
  });

  it("gives addresses in different IPv6 /64s different keys", () => {
    expect(rateLimitKey("2001:db8:1:2::a")).not.toBe(rateLimitKey("2001:db8:1:3::a"));
  });

  it.each([
    ["a full address", "2001:0DB8:0001:0002:0003:0004:0005:0006", "2001:db8:1:2::/64"],
    ["a compressed prefix", "2001:db8::1", "2001:db8:0:0::/64"],
    ["a gap that ends inside the prefix", "1::2:3:4:5:6:7", "1:0:2:3::/64"],
    ["an embedded IPv4 suffix", "64:ff9b::192.0.2.1", "64:ff9b:0:0::/64"],
    ["a zone id", "fe80::1%eth0", "fe80:0:0:0::/64"],
    ["the loopback address", "::1", "0:0:0:0::/64"],
  ])("masks %s to its /64 prefix", (_label, address, key) => {
    expect(rateLimitKey(address)).toBe(key);
  });

  it("leaves values that are not IP addresses unchanged", () => {
    expect(rateLimitKey("unknown")).toBe("unknown");
  });
});
