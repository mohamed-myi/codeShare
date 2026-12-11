import { describe, expect, it } from "vitest";
import { extractClientIp, isOriginAllowed } from "../lib/networkSecurity.js";

describe("isOriginAllowed", () => {
  it("allows explicitly configured origins", () => {
    expect(
      isOriginAllowed({
        origin: "https://app.codeshare.example",
        allowedOrigins: ["https://app.codeshare.example"],
      }),
    ).toBe(true);
  });

  it("rejects missing and untrusted cross-origins", () => {
    expect(isOriginAllowed({ origin: undefined, allowedOrigins: ["https://app.example"] })).toBe(
      false,
    );
    expect(
      isOriginAllowed({
        origin: "https://evil.example",
        allowedOrigins: ["https://app.example"],
        host: "app.example",
        forwardedProto: "https",
      }),
    ).toBe(false);
  });

  it("allows same-origin browser websocket requests behind a trusted proxy", () => {
    expect(
      isOriginAllowed({
        origin: "https://codeshare.run.app",
        allowedOrigins: [],
        host: "codeshare.run.app",
        forwardedProto: "https",
      }),
    ).toBe(true);
  });

  it("normalizes comma-delimited forwarded proto headers", () => {
    expect(
      isOriginAllowed({
        origin: "https://codeshare.run.app",
        allowedOrigins: [],
        host: "codeshare.run.app",
        forwardedProto: "https,http",
      }),
    ).toBe(true);
  });
});

describe("extractClientIp", () => {
  it("uses forwarded IPs only from trusted proxies", () => {
    expect(
      extractClientIp({
        remoteAddress: "10.0.0.1",
        forwardedForHeader: "203.0.113.7, 10.0.0.1",
        trustedProxyIps: ["10.0.0.1"],
        trustedProxyHops: 0,
      }),
    ).toBe("203.0.113.7");

    expect(
      extractClientIp({
        remoteAddress: "10.0.0.2",
        forwardedForHeader: "203.0.113.7",
        trustedProxyIps: ["10.0.0.1"],
        trustedProxyHops: 0,
      }),
    ).toBe("10.0.0.2");
  });
});
