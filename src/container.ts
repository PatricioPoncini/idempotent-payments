import type { Redis } from "ioredis";
import { AccountService } from "./application/account-service.js";
import { DemoService } from "./application/demo-service.js";
import { HealthService } from "./application/health-service.js";
import { PaymentService } from "./application/payment-service.js";
import { RequestStats } from "./application/request-stats.js";
import { initialRuntime, type Config } from "./config/env.js";
import type { RuntimeConfig, StoreName } from "./config/runtime.js";
import type { HttpDependencies } from "./http/context.js";
import type { IdempotencyStore } from "./idempotency/ports.js";
import { PostgresStore } from "./idempotency/stores/postgres.js";
import { RedisStore } from "./idempotency/stores/redis.js";
import { createSql, type Sql } from "./infrastructure/postgres/client.js";
import { PostgresHealthProbe } from "./infrastructure/postgres/health.js";
import { createRepositories } from "./infrastructure/postgres/repositories.js";
import { resetDatabase } from "./infrastructure/postgres/seed.js";
import { ExistingTransactionUnitOfWork, PostgresUnitOfWork } from "./infrastructure/postgres/unit-of-work.js";
import { SimulatedProcessor } from "./infrastructure/processor/simulated-processor.js";
import { createRedis, RedisHealthProbe } from "./infrastructure/redis/client.js";

export interface Container {
  config: Config;
  runtime: RuntimeConfig;
  sql: Sql;
  redis: Redis;
  processor: SimulatedProcessor;
  stores: Record<StoreName, IdempotencyStore>;
  http: HttpDependencies;
  close(): Promise<void>;
}

export function createContainer(config: Config): Container {
  const runtime = initialRuntime(config);
  const sql = createSql(config.databaseUrl);
  const redis = createRedis(config.redisUrl);

  const processor = new SimulatedProcessor(runtime);
  const requestStats = new RequestStats();
  const redisStore = new RedisStore(redis, () => runtime.faultMode === "redis_down");
  const stores: Record<StoreName, IdempotencyStore> = { redis: redisStore, postgres: new PostgresStore(sql) };

  const reader = createRepositories(sql);
  const poolUnitOfWork = new PostgresUnitOfWork(sql);

  const services = {
    payments: new PaymentService({ gateway: processor, reader }),
    accounts: new AccountService(reader),
    health: new HealthService([new PostgresHealthProbe(sql), new RedisHealthProbe(redis)]),
    demo: new DemoService({
      runtime,
      settings: config.idempotency,
      processor,
      requests: requestStats,
      reader,
      resetters: [() => resetDatabase(sql), () => redisStore.clear(), () => processor.reset(), () => requestStats.reset()],
    }),
  };

  return {
    config,
    runtime,
    sql,
    redis,
    processor,
    stores,
    http: {
      services,
      idempotency: {
        settings: config.idempotency,
        isEnabled: () => runtime.idempotencyEnabled,
        currentStore: () => stores[runtime.store],
        observer: requestStats,
      },
      unitOfWorkFor: (transaction) => (transaction ? new ExistingTransactionUnitOfWork(transaction) : poolUnitOfWork),
      faults: { crashAfterEffect: () => runtime.faultMode === "crash_after_effect" },
    },
    async close() {
      await Promise.allSettled([sql.end({ timeout: 2 }), redis.quit()]);
    },
  };
}
