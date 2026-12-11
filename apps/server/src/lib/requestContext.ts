import { AsyncLocalStorage } from "node:async_hooks";

interface RequestContext {
  requestId: string;
}

// Follows each socket event through its awaits, so overlapping events keep their own id.
const requestContext = new AsyncLocalStorage<RequestContext>();

/** Runs fn, and everything it starts, with this request id. */
export function runWithRequestId<T>(requestId: string, fn: () => T): T {
  return requestContext.run({ requestId }, fn);
}

/** The id of the socket event this code runs for. Undefined outside one. */
export function currentRequestId(): string | undefined {
  return requestContext.getStore()?.requestId;
}
