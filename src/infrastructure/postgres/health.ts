import type { HealthProbe } from "../../application/ports/health.js";
import type { Sql } from "./client.js";

export class PostgresHealthProbe implements HealthProbe {
  readonly name = "postgres";
  constructor(private readonly sql: Sql) {}

  async check(): Promise<void> {
    await this.sql`SELECT 1`;
  }
}
