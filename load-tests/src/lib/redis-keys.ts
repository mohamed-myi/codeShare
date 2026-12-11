import { createRequire } from "node:module";
import { resolve } from "node:path";

/** The part of the server's Redis client this file uses. */
interface RedisClient {
  on(event: "error", listener: () => void): unknown;
  connect(): Promise<unknown>;
  scanIterator(options: { MATCH: string; COUNT: number }): AsyncIterable<string | string[]>;
  del(keys: string[]): Promise<number>;
  quit(): Promise<unknown>;
  disconnect(): Promise<unknown>;
}

interface RedisModule {
  createClient(options: {
    url: string;
    socket: { connectTimeout: number; reconnectStrategy: false };
  }): RedisClient;
}

// The server workspace has the Redis client, so load tests add no dependency.
const requireServer = createRequire(
  resolve(import.meta.dirname, "../../../apps/server/package.json"),
);

/** Deletes every key under the prefix. Returns how many it deleted. */
export async function deleteKeyPrefix(redisUrl: string, prefix: string): Promise<number> {
  const { createClient } = requireServer("redis") as RedisModule;
  const client = createClient({
    url: redisUrl,
    socket: { connectTimeout: 5_000, reconnectStrategy: false },
  });
  client.on("error", () => undefined);
  await client.connect();
  try {
    let deleted = 0;
    for await (const batch of client.scanIterator({ MATCH: `${prefix}*`, COUNT: 200 })) {
      const keys = Array.isArray(batch) ? batch : [batch];
      if (keys.length > 0) deleted += await client.del(keys);
    }
    return deleted;
  } finally {
    await client.quit().catch(() => client.disconnect());
  }
}
