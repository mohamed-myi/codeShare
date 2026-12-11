import type { RunConfig } from "../types.js";

/** Picks a base URL round-robin, so clients spread across every started instance. */
export function serverUrlFor(config: RunConfig, index: number): string {
  const urls =
    config.serverUrls && config.serverUrls.length > 0 ? config.serverUrls : [config.serverUrl];
  return urls[index % urls.length];
}
