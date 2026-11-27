export type StoreName = "redis" | "postgres";
export type FaultMode = "none" | "processor_error" | "crash_after_effect" | "redis_down";

export interface RuntimeConfig {
  idempotencyEnabled: boolean;
  store: StoreName;
  processorLatencyMs: number;
  processorIdempotent: boolean;
  faultMode: FaultMode;
}
