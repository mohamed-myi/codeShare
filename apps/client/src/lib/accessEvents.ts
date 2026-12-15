export const ACCESS_REQUIRED_EVENT = "codeshare:access-required";

export function notifyAccessRequired(detail?: { reason?: string }) {
  window.dispatchEvent(new CustomEvent(ACCESS_REQUIRED_EVENT, { detail }));
}

export class AccessRequiredError extends Error {}
export class RateLimitedError extends Error {}
