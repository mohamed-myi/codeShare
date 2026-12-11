import { describe, expect, it } from "vitest";
import { extractClientIp, isOriginAllowed } from "../networkSecurity.js";

describe("networkSecurity", () => {
  it("uses the remote address when the proxy is not trusted", () => {
    expect(
      extractClientIp({
        remoteAddress: "::ffff:127.0.0.1",
        forwardedForHeader: "198.51.100.10, 203.0.113.1",
        trustedProxyIps: [],
      }),
    ).toBe("127.0.0.1");
  });

  it("uses the forwarded client ip when the proxy is trusted", () => {
    expect(
      extractClientIp({
        remoteAddress: "::ffff:127.0.0.1",
        forwardedForHeader: "198.51.100.10, 203.0.113.1",
        trustedProxyIps: ["127.0.0.1"],
      }),
    ).toBe("198.51.100.10");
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
    expect(extractClientIp({ remoteAddress: undefined, trustedProxyIps: [] })).toBe("unknown");
  });

  it("falls back to remote address when trusted proxy has no forwarded header", () => {
    expect(
      extractClientIp({
        remoteAddress: "::ffff:10.0.0.1",
        forwardedForHeader: undefined,
        trustedProxyIps: ["10.0.0.1"],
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
