import { describe, expect, it } from "vitest";
import { isRedisUrlAllowedInProduction } from "../urlPolicy.js";

describe("isRedisUrlAllowedInProduction", () => {
  it.each([
    [
      "TLS to a public host",
      "rediss://default:secret@redis-12345.c1.us-central1-1.gce.cloud.redislabs.com:12345",
    ],
    ["TLS with an upper-case host", "rediss://Cache.Example.com:6380"],
    ["an upper-case TLS scheme", "REDISS://cache.example.com:6380"],
    ["TLS to a host with a trailing dot", "rediss://cache.example.com.:6380"],
    ["an IPv4-mapped IPv6 loopback", "redis://[::ffff:127.0.0.1]:6379"],
    ["localhost", "redis://localhost:6379"],
    ["upper-case localhost", "redis://LOCALHOST:6379"],
    ["localhost with a userinfo part", "redis://user:secret@localhost:6379"],
    ["IPv4 loopback", "redis://127.0.0.1:6379"],
    ["IPv6 loopback", "redis://[::1]:6379"],
    ["a Docker Compose service name", "redis://redis:6379"],
    ["a 10.0.0.0/8 address with a password", "redis://:secret@10.12.0.3:6379"],
    ["a 172.16.0.0/12 address", "redis://172.31.255.1:6379"],
    ["a 192.168.0.0/16 address", "redis://192.168.1.10:6379"],
  ])("allows %s", (_case, url) => {
    expect(isRedisUrlAllowedInProduction(url)).toBe(true);
  });

  it.each([
    ["cleartext to a public host", "redis://cache.example.com:6379"],
    [
      "cleartext with a password",
      "redis://default:secret@redis-12345.c1.cloud.redislabs.com:12345",
    ],
    ["a host that starts with localhost.", "redis://localhost.evil.example:6379"],
    ["localhost as the userinfo part", "redis://localhost@evil.example:6379"],
    ["a host that starts with a loopback address", "redis://127.0.0.1.evil.example:6379"],
    ["localhost with a trailing dot", "redis://localhost.:6379"],
    ["a Compose name with a trailing dot", "redis://redis.:6379"],
    ["another single-label name", "redis://cache:6379"],
    ["an IPv4-mapped public address", "redis://[::ffff:8.8.8.8]:6379"],
    ["the redis+tls scheme", "redis+tls://cache.example.com:6380"],
    ["a public IPv6 host", "redis://[2001:db8::1]:6379"],
    ["a public IPv4 host", "redis://8.8.8.8:6379"],
    ["an address just past 172.16.0.0/12", "redis://172.32.0.1:6379"],
    ["an IPv4 address written as a hex number", "redis://0x08080808:6379"],
    ["an IPv4 address written as a decimal number", "redis://134744072:6379"],
    ["another scheme", "http://localhost:6379"],
    ["text that isn't a URL", "not a url"],
  ])("rejects %s", (_case, url) => {
    expect(isRedisUrlAllowedInProduction(url)).toBe(false);
  });
});
