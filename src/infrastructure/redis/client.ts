import { Redis } from "ioredis";
import type { HealthProbe } from "../../application/ports/health.js";

export function createRedis(url: string): Redis {
  const redis = new Redis(url, {
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    commandTimeout: 1000,
  });
  redis.on("error", () => {});
  return redis;
}

export class RedisHealthProbe implements HealthProbe {
  readonly name = "redis";
  constructor(private readonly redis: Redis) {}

  async check(): Promise<void> {
    await this.redis.ping();
  }
}
