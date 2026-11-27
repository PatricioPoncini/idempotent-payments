import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { serve } from "@hono/node-server";
import { loadConfig, type Config } from "../../src/config/env.js";
import type { RuntimeConfig } from "../../src/config/runtime.js";
import { createContainer, type Container } from "../../src/container.js";
import { createApp } from "../../src/http/app.js";
import { migrate } from "../../src/infrastructure/postgres/migrate.js";

export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? "postgres://payments:payments@localhost:5433/payments_test";
export const TEST_REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://localhost:6380/1";

export type IdempotencyOverrides = Partial<Config["idempotency"]>;

export interface Harness {
  deps: Container;
  url: string;
  pay(body: Record<string, unknown>, headers?: Record<string, string>): Promise<Response>;
  stats(): Promise<{ processorCalls: number; processorCharges: number; paymentsCount: number; uniqueKeysSeen: number }>;
  debits(): Promise<number>;
  balance(accountId: string): Promise<number>;
  setRuntime(patch: Partial<RuntimeConfig>): void;
  reset(): Promise<void>;
  close(): Promise<void>;
}

export const PAYMENT = { accountId: "acc_alice", amountCents: 2500, description: "Concert ticket" };

let migrated = false;

export async function startHarness(
  idempotency: IdempotencyOverrides = {},
  runtime: Partial<RuntimeConfig> = {},
): Promise<Harness> {
  const base = loadConfig({ DATABASE_URL: TEST_DATABASE_URL, REDIS_URL: TEST_REDIS_URL });
  const config: Config = {
    ...base,
    idempotency: { ...base.idempotency, ...idempotency },
    processor: { ...base.processor, latencyMs: 20 },
  };
  const deps = createContainer(config);
  Object.assign(deps.runtime, { processorLatencyMs: 20, ...runtime });
  if (!migrated) {
    await migrate(deps.sql);
    migrated = true;
  }
  await deps.http.services.demo.reset();

  const server = await new Promise<Server>((resolve) => {
    const s = serve({ fetch: createApp(deps.http).fetch, port: 0 }, () => resolve(s as Server));
  });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const initialRuntime = { ...deps.runtime };

  return {
    deps,
    url,
    pay: (body, headers = {}) =>
      fetch(`${url}/payments`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify(body),
      }),
    stats: async () => (await (await fetch(`${url}/demo/stats`)).json()) as Awaited<ReturnType<Harness["stats"]>>,
    debits: async () => {
      const [r] = await deps.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM ledger_entries WHERE type = 'debit'`;
      return r!.n;
    },
    balance: async (accountId) => {
      const [r] = await deps.sql<{ balance_cents: number }[]>`SELECT balance_cents FROM accounts WHERE id = ${accountId}`;
      return r!.balance_cents;
    },
    setRuntime: (patch) => Object.assign(deps.runtime, patch),
    reset: async () => {
      Object.assign(deps.runtime, initialRuntime);
      await deps.http.services.demo.reset();
    },
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
      await deps.close();
    },
  };
}

let seq = 0;
export const newKey = (label = "key") => `${label}-${Date.now().toString(36)}-${++seq}`;
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
