import crypto from "node:crypto";

export type BearerTokenCheck = "valid" | "missing_token" | "invalid_token";

export type BearerTokenVerifier = (authorizationHeader: string | undefined) => BearerTokenCheck;

// The scheme is case-insensitive (RFC 7235).
const BEARER_CREDENTIALS = /^Bearer +(\S+)$/i;

export function createBearerTokenVerifier(expectedToken: string): BearerTokenVerifier {
  const expectedDigest = sha256(expectedToken);

  return (authorizationHeader) => {
    const presented = authorizationHeader ? BEARER_CREDENTIALS.exec(authorizationHeader) : null;
    if (!presented?.[1]) {
      return "missing_token";
    }

    // Hash both sides so the compare doesn't leak the length.
    return crypto.timingSafeEqual(sha256(presented[1]), expectedDigest) ? "valid" : "invalid_token";
  };
}

function sha256(value: string): Buffer {
  return crypto.createHash("sha256").update(value, "utf8").digest();
}
