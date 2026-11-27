import type { RuntimeConfig } from "../config/runtime.js";
import type { IdempotencySettings } from "../idempotency/settings.js";
import type { ProcessorMetrics, RequestMetrics } from "./ports/metrics.js";
import type { Repositories } from "./ports/repositories.js";

export type RuntimePatch = Partial<RuntimeConfig>;

export interface DemoConfigView extends RuntimeConfig {
  header: string;
  ttlSeconds: number;
  lockTtlSeconds: number;
  required: boolean;
  onInFlight: IdempotencySettings["onInFlight"];
  failMode: IdempotencySettings["failMode"];
}

export interface DemoStats {
  processorCalls: number;
  processorCharges: number;
  duplicateCharges: number;
  paymentsCount: number;
  uniqueKeysSeen: number;
  requestsReceived: number;
}

export interface DemoServiceDeps {
  runtime: RuntimeConfig;
  settings: IdempotencySettings;
  processor: ProcessorMetrics;
  requests: RequestMetrics;
  reader: Repositories;
  resetters: Array<() => Promise<void> | void>;
}

export class DemoService {
  constructor(private readonly deps: DemoServiceDeps) {}

  config(): DemoConfigView {
    const s = this.deps.settings;
    return {
      ...this.deps.runtime,
      header: s.header,
      ttlSeconds: s.ttlMs / 1000,
      lockTtlSeconds: s.lockTtlMs / 1000,
      required: s.required,
      onInFlight: s.onInFlight,
      failMode: s.failMode,
    };
  }

  updateConfig(patch: RuntimePatch): { config: DemoConfigView; changed: Partial<RuntimeConfig> } {
    const runtime = this.deps.runtime;
    const changed = Object.fromEntries(
      Object.entries(patch).filter(([key, value]) => runtime[key as keyof RuntimeConfig] !== value),
    ) as Partial<RuntimeConfig>;
    Object.assign(runtime, patch);
    return { config: this.config(), changed };
  }

  async stats(): Promise<DemoStats> {
    const { processor, requests, reader } = this.deps;
    return {
      processorCalls: processor.calls,
      processorCharges: processor.charges,
      duplicateCharges: processor.duplicateCharges,
      paymentsCount: await reader.payments.count(),
      uniqueKeysSeen: requests.uniqueKeys,
      requestsReceived: requests.requestsReceived,
    };
  }

  async reset(): Promise<void> {
    for (const reset of this.deps.resetters) await reset();
  }
}
