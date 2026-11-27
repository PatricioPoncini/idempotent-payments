export interface IdempotencySettings {
  header: string;
  ttlMs: number;
  lockTtlMs: number;
  required: boolean;
  onInFlight: "reject" | "wait";
  failMode: "closed" | "open";
}
