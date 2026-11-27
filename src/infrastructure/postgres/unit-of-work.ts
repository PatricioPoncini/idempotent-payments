import type { Repositories } from "../../application/ports/repositories.js";
import type { UnitOfWork } from "../../application/ports/unit-of-work.js";
import type { Db, Sql } from "./client.js";
import { createRepositories } from "./repositories.js";

export class PostgresUnitOfWork implements UnitOfWork {
  constructor(private readonly sql: Sql) {}

  async run<T>(work: (repositories: Repositories) => Promise<T>): Promise<T> {
    return (await this.sql.begin((tx) => work(createRepositories(tx)))) as T;
  }
}

export class ExistingTransactionUnitOfWork implements UnitOfWork {
  constructor(private readonly tx: Db) {}

  run<T>(work: (repositories: Repositories) => Promise<T>): Promise<T> {
    return work(createRepositories(this.tx));
  }
}
