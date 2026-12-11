// @ts-check
import { createRequire } from "node:module";

// The server workspace has the Redis client.
const requireServer = createRequire(new URL("../../apps/server/package.json", import.meta.url));
const { createClient } = requireServer("redis");

/**
 * @typedef {{
 *   exists: (key: string) => Promise<boolean>,
 *   pttl: (key: string) => Promise<number>,
 *   deletePrefix: (prefix: string) => Promise<number>,
 *   close: () => Promise<void>,
 * }} RedisProbe
 */

/**
 * Connects a small client for checks the scenario can't make through the app.
 * @param {string} url
 * @returns {Promise<RedisProbe>}
 */
export async function connectRedisProbe(url) {
  const client = createClient({ url, socket: { connectTimeout: 5_000, reconnectStrategy: false } });
  client.on("error", () => undefined);
  await client.connect();
  return {
    exists: async (key) => (await client.exists(key)) === 1,
    // Milliseconds left, -1 with no TTL, -2 when the key is missing.
    pttl: (key) => client.pTTL(key),
    deletePrefix: async (prefix) => {
      let deleted = 0;
      for await (const batch of client.scanIterator({ MATCH: `${prefix}*`, COUNT: 200 })) {
        const keys = Array.isArray(batch) ? batch : [batch];
        if (keys.length > 0) deleted += await client.del(keys);
      }
      return deleted;
    },
    close: async () => {
      await client.quit().catch(() => client.disconnect());
    },
  };
}
