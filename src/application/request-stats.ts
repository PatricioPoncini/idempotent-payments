import type { RequestMetrics } from "./ports/metrics.js";

export class RequestStats implements RequestMetrics {
  private received = 0;
  private readonly keys = new Set<string>();

  onRequest(scopeKey: string | undefined): void {
    this.received++;
    if (scopeKey) this.keys.add(scopeKey);
  }

  get requestsReceived(): number {
    return this.received;
  }

  get uniqueKeys(): number {
    return this.keys.size;
  }

  reset(): void {
    this.received = 0;
    this.keys.clear();
  }
}
