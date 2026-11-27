import { randomUUID } from "node:crypto";
import type postgres from "postgres";
import type { Sql } from "../../infrastructure/postgres/client.js";
import { StoreUnavailableError } from "../errors.js";
import type { BeginResult, IdempotencyStore, StoredResponse } from "../ports.js";

interface Row {
  fingerprint: string;
  status: "in_progress" | "completed";
  response_status: number | null;
  response_body: string | null;
  response_type: string | null;
}

const LOCK_NOT_AVAILABLE = "55P03";

export class PostgresStore implements IdempotencyStore {
  readonly name = "postgres";
  private open = new Map<string, postgres.ReservedSql>();

  constructor(private readonly sql: Sql) {}

  async begin(scopeKey: string, fp: string, lockTtlMs: number): Promise<BeginResult> {
    let conn: postgres.ReservedSql;
    try {
      conn = await this.sql.reserve();
    } catch (err) {
      throw new StoreUnavailableError(err);
    }
    try {
      await conn`BEGIN`;
      await conn.unsafe(`SET LOCAL lock_timeout = '${Math.max(1, Math.ceil(lockTtlMs))}ms'`);
      const inserted = await conn`
        INSERT INTO idempotency_keys (scope_key, fingerprint, status, expires_at)
        VALUES (${scopeKey}, ${fp}, 'in_progress', now() + ${lockTtlMs} * interval '1 millisecond')
        ON CONFLICT (scope_key) DO UPDATE
          SET fingerprint = EXCLUDED.fingerprint,
              status = 'in_progress',
              response_status = NULL,
              response_body = NULL,
              response_type = NULL,
              created_at = now(),
              expires_at = EXCLUDED.expires_at
          WHERE idempotency_keys.expires_at <= now()
        RETURNING scope_key`;
      if (inserted.length === 1) {
        const token = randomUUID();
        this.open.set(token, conn);
        return { kind: "acquired", token };
      }

      const [row] = await conn<Row[]>`
        SELECT fingerprint, status, response_status, response_body, response_type
        FROM idempotency_keys WHERE scope_key = ${scopeKey}`;
      await this.finish(conn, "ROLLBACK");
      if (!row) return this.begin(scopeKey, fp, lockTtlMs);
      if (row.fingerprint !== fp) return { kind: "mismatch" };
      return {
        kind: "replay",
        response: { status: row.response_status!, body: row.response_body ?? "", contentType: row.response_type },
      };
    } catch (err) {
      await this.finish(conn, "ROLLBACK").catch(() => {});
      if ((err as { code?: string }).code === LOCK_NOT_AVAILABLE) {
        return { kind: "in_flight", retryAfterMs: 1000 };
      }
      throw new StoreUnavailableError(err);
    }
  }

  transactionFor(token: string) {
    return this.open.get(token);
  }

  async complete(scopeKey: string, token: string, res: StoredResponse, ttlMs: number): Promise<void> {
    const conn = this.take(token);
    if (!conn) return;
    try {
      await conn`
        UPDATE idempotency_keys
        SET status = 'completed',
            response_status = ${res.status},
            response_body = ${res.body},
            response_type = ${res.contentType},
            expires_at = now() + ${ttlMs} * interval '1 millisecond'
        WHERE scope_key = ${scopeKey}`;
      await this.finish(conn, "COMMIT");
    } catch (err) {
      await this.finish(conn, "ROLLBACK").catch(() => {});
      throw new StoreUnavailableError(err);
    }
  }

  async release(_scopeKey: string, token: string): Promise<void> {
    const conn = this.take(token);
    if (conn) await this.finish(conn, "ROLLBACK");
  }

  async abandon(scopeKey: string, token: string): Promise<void> {
    await this.release(scopeKey, token);
  }

  private take(token: string) {
    const conn = this.open.get(token);
    this.open.delete(token);
    return conn;
  }

  private async finish(conn: postgres.ReservedSql, cmd: "COMMIT" | "ROLLBACK") {
    try {
      await conn.unsafe(cmd);
    } finally {
      conn.release();
    }
  }
}
