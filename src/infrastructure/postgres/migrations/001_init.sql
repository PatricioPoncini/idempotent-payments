CREATE TABLE accounts (
  id            text PRIMARY KEY,
  name          text NOT NULL,
  balance_cents bigint NOT NULL CHECK (balance_cents >= 0)
);

CREATE TABLE payments (
  id              uuid PRIMARY KEY,
  account_id      text NOT NULL REFERENCES accounts(id),
  amount_cents    bigint NOT NULL CHECK (amount_cents > 0),
  description     text NOT NULL,
  status          text NOT NULL CHECK (status IN ('succeeded', 'refunded', 'failed')),
  processor_ref   text NOT NULL,
  idempotency_key text NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX payments_idempotency_key_idx ON payments (idempotency_key);

CREATE TABLE ledger_entries (
  id           uuid PRIMARY KEY,
  account_id   text NOT NULL REFERENCES accounts(id),
  payment_id   uuid NOT NULL REFERENCES payments(id),
  type         text NOT NULL CHECK (type IN ('debit', 'credit')),
  amount_cents bigint NOT NULL CHECK (amount_cents > 0),
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE idempotency_keys (
  scope_key       text PRIMARY KEY,
  fingerprint     text NOT NULL,
  status          text NOT NULL CHECK (status IN ('in_progress', 'completed')),
  response_status integer NULL,
  response_body   text NULL,
  response_type   text NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL
);
