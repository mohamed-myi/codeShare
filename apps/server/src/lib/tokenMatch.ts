import crypto from "node:crypto";

/** Compares 2 hex tokens in constant time. */
export function hexTokensMatch(expected: string, presented: string): boolean {
  if (expected.length === 0 || expected.length !== presented.length) return false;
  const left = Buffer.from(expected, "hex");
  const right = Buffer.from(presented, "hex");
  // Buffer.from stops at the first non-hex character, so check the decoded lengths too.
  return left.length * 2 === expected.length && left.length === right.length
    ? crypto.timingSafeEqual(left, right)
    : false;
}
