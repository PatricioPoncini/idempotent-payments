import type { Account } from "../domain/account.js";
import type { Repositories } from "./ports/repositories.js";

export class AccountService {
  constructor(private readonly reader: Repositories) {}

  list(): Promise<Account[]> {
    return this.reader.accounts.list();
  }
}
