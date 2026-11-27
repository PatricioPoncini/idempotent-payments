export interface Account {
  id: string;
  name: string;
  balanceCents: number;
}

export function canAfford(account: Account, amountCents: number): boolean {
  return account.balanceCents >= amountCents;
}
