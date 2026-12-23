import RedisMemoryServer from 'redis-memory-server';

export interface RedisTestServer {
  url: string;
  stop(): Promise<void>;
}

/**
 * Starts a real Redis server for BullMQ, Pub/Sub, rate-limit and idempotency
 * lock integration tests.
 */
export async function setupRedisTestServer(): Promise<RedisTestServer> {
  const server = await RedisMemoryServer.create();
  const host = await server.getHost();
  const port = await server.getPort();

  return {
    url: `redis://${host}:${port}`,
    async stop(): Promise<void> {
      await server.stop();
    },
  };
}
