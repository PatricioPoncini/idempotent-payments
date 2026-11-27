import { z } from "zod";
import type { IdempotencySettings } from "../idempotency/settings.js";
import type { LogLevel } from "../shared/logger.js";
import type { RuntimeConfig, StoreName } from "./runtime.js";

const bool = z.enum(["true", "false"]).transform((v) => v === "true");

const envSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DATABASE_URL: z.url().default("postgres://payments:payments@localhost:5433/payments"),
  REDIS_URL: z.url().default("redis://localhost:6380/0"),
  IDEMPOTENCY_STORE: z.enum(["redis", "postgres"]).default("redis"),
  IDEMPOTENCY_HEADER: z
    .string()
    .regex(/^[A-Za-z0-9-]+$/, "must be a valid HTTP header name")
    .default("Idempotency-Key"),
  IDEMPOTENCY_TTL_SECONDS: z.coerce.number().positive().default(86400),
  IDEMPOTENCY_LOCK_TTL_SECONDS: z.coerce.number().positive().default(30),
  IDEMPOTENCY_REQUIRED: bool.default(true),
  IDEMPOTENCY_ON_IN_FLIGHT: z.enum(["reject", "wait"]).default("reject"),
  IDEMPOTENCY_FAIL_MODE: z.enum(["closed", "open"]).default("closed"),
  PROCESSOR_LATENCY_MS: z.coerce.number().int().min(0).default(300),
  PROCESSOR_IDEMPOTENT: bool.default(false),
  LOG_LEVEL: z.enum(["silent", "error", "warn", "info"]).default("info"),
});

export interface Config {
  port: number;
  databaseUrl: string;
  redisUrl: string;
  defaultStore: StoreName;
  idempotency: IdempotencySettings;
  processor: { latencyMs: number; idempotent: boolean };
  logLevel: LogLevel;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Invalid configuration:\n${details}`);
  }
  const e = parsed.data;
  return {
    port: e.PORT,
    databaseUrl: e.DATABASE_URL,
    redisUrl: e.REDIS_URL,
    defaultStore: e.IDEMPOTENCY_STORE,
    idempotency: {
      header: e.IDEMPOTENCY_HEADER,
      ttlMs: e.IDEMPOTENCY_TTL_SECONDS * 1000,
      lockTtlMs: e.IDEMPOTENCY_LOCK_TTL_SECONDS * 1000,
      required: e.IDEMPOTENCY_REQUIRED,
      onInFlight: e.IDEMPOTENCY_ON_IN_FLIGHT,
      failMode: e.IDEMPOTENCY_FAIL_MODE,
    },
    processor: { latencyMs: e.PROCESSOR_LATENCY_MS, idempotent: e.PROCESSOR_IDEMPOTENT },
    logLevel: e.LOG_LEVEL,
  };
}

export function initialRuntime(config: Config): RuntimeConfig {
  return {
    idempotencyEnabled: true,
    store: config.defaultStore,
    processorLatencyMs: config.processor.latencyMs,
    processorIdempotent: config.processor.idempotent,
    faultMode: "none",
  };
}
