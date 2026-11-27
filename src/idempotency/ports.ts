import type { Db } from "../infrastructure/postgres/client.js";

export interface StoredResponse {
  status: number;
  body: string;
  contentType: string | null;
}

export type BeginResult =
  | { kind: "acquired"; token: string }
  | { kind: "replay"; response: StoredResponse }
  | { kind: "in_flight"; retryAfterMs: number }
  | { kind: "mismatch" };

export interface IdempotencyStore {
  readonly name: string;
  begin(scopeKey: string, fingerprint: string, lockTtlMs: number): Promise<BeginResult>;
  complete(scopeKey: string, token: string, res: StoredResponse, ttlMs: number): Promise<void>;
  release(scopeKey: string, token: string): Promise<void>;
  abandon(scopeKey: string, token: string): Promise<void>;
  transactionFor?(token: string): Db | undefined;
}

export interface IdempotencyObserver {
  onRequest(scopeKey: string | undefined): void;
}
