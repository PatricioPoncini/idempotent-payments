import type { Db } from "../infrastructure/postgres/client.js";
import type { IdempotencyObserver, IdempotencyStore } from "./ports.js";
import type { IdempotencySettings } from "./settings.js";

export interface IdempotencyRuntime {
  settings: IdempotencySettings;
  isEnabled(): boolean;
  currentStore(): IdempotencyStore;
  observer?: IdempotencyObserver;
}

export type IdempotencyVariables = {
  idempotency: IdempotencyRuntime;
  idempotencyKey: string | undefined;
  clientId: string;
  transaction: Db | undefined;
};

export type IdempotencyEnv = { Variables: IdempotencyVariables };
