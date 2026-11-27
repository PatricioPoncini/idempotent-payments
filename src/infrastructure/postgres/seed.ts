import type { Sql } from "./client.js";

export const SEED_ACCOUNTS = [
  { id: "acc_alice", name: "Alice", balanceCents: 100_000 },
  { id: "acc_bob", name: "Bob", balanceCents: 100_000 },
  { id: "acc_carol", name: "Carol", balanceCents: 100_000 },
] as const;

export async function seedAccounts(sql: Sql): Promise<void> {
  for (const a of SEED_ACCOUNTS) {
    await sql`INSERT INTO accounts (id, name, balance_cents)
              VALUES (${a.id}, ${a.name}, ${a.balanceCents})
              ON CONFLICT (id) DO NOTHING`;
  }
}

export async function resetDatabase(sql: Sql): Promise<void> {
  await sql.begin(async (tx) => {
    await tx`TRUNCATE ledger_entries, payments, idempotency_keys, accounts`;
    for (const a of SEED_ACCOUNTS) {
      await tx`INSERT INTO accounts (id, name, balance_cents) VALUES (${a.id}, ${a.name}, ${a.balanceCents})`;
    }
  });
}
