import { randomUUID } from "node:crypto";
import type { BeginResult, IdempotencyStore, StoredResponse } from "../ports.js";

interface Entry {
  status: "in_progress" | "completed";
  fingerprint: string;
  token: string;
  response?: StoredResponse;
  expiresAt: number;
}

export class MemoryStore implements IdempotencyStore {
  readonly name = "memory";
  private entries = new Map<string, Entry>();

  constructor(private readonly now: () => number = Date.now) {}

  private live(key: string): Entry | undefined {
    const e = this.entries.get(key);
    if (e && e.expiresAt <= this.now()) {
      this.entries.delete(key);
      return undefined;
    }
    return e;
  }

  async begin(scopeKey: string, fp: string, lockTtlMs: number): Promise<BeginResult> {
    const e = this.live(scopeKey);
    if (!e) {
      const token = randomUUID();
      this.entries.set(scopeKey, { status: "in_progress", fingerprint: fp, token, expiresAt: this.now() + lockTtlMs });
      return { kind: "acquired", token };
    }
    if (e.fingerprint !== fp) return { kind: "mismatch" };
    if (e.status === "in_progress") return { kind: "in_flight", retryAfterMs: e.expiresAt - this.now() };
    return { kind: "replay", response: e.response! };
  }

  async complete(scopeKey: string, token: string, res: StoredResponse, ttlMs: number): Promise<void> {
    const e = this.live(scopeKey);
    if (!e || e.token !== token) return;
    this.entries.set(scopeKey, { ...e, status: "completed", response: res, expiresAt: this.now() + ttlMs });
  }

  async release(scopeKey: string, token: string): Promise<void> {
    if (this.live(scopeKey)?.token === token) this.entries.delete(scopeKey);
  }

  async abandon(): Promise<void> {}

  clear(): void {
    this.entries.clear();
  }
}
