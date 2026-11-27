# idempotent-payments

A simulated payments API that demonstrates **idempotency in HTTP APIs**: what happens when the same `POST /payments` arrives two, fifty or a hundred times, and how to avoid charging more than once.

It includes:

- An `idempotent()` middleware for Hono with a pluggable store: **Redis** (lock with an owner token and Lua scripts) or **transactional Postgres** (the key, the effect and the response commit together).
- A simulated payment processor that counts every charge, which is the metric that matters.
- A UI to trigger retries, parallel requests and failures (processor down, crash after charging, Redis down), and see live whether anything was charged twice.
- Tests against real Postgres and Redis, and `idemcheck`, a load script that exits with an error if any key was charged more than once.

It is not an npm package. The middleware lives in [`src/idempotency/`](src/idempotency) so you can read it and copy it.

## Getting started

You need Node 24+, pnpm and Docker.

```bash
pnpm install
docker compose up -d --wait
cp .env.example .env
pnpm dev
```

`docker compose` starts Postgres on port 5433 and Redis on 6380. Copying `.env.example` is optional: the defaults already point to those services. `pnpm dev` runs the migrations, seeds 3 accounts and serves http://localhost:3000.

- UI: http://localhost:3000
- Health: `curl localhost:3000/health`

```bash
pnpm test
pnpm test:unit
pnpm test:integration
pnpm typecheck
pnpm lint
pnpm idemcheck --url http://localhost:3000 --concurrency 50 --rounds 20
```

The tests use the `payments_test` database and Redis db 1, so they never touch the development data.

## Try it in two minutes

The page opens with a short guide and three scenarios you can run with one click:

1. **See the problem**: idempotency off, 10 identical requests at once. The counter shows 10 charges for 1 key and turns red: a double charge.
2. **See the fix**: idempotency on, same thing. 1 charge, the rest `409` (or replays with `IDEMPOTENCY_ON_IN_FLIGHT=wait`).
3. **Reuse a key by mistake**: same key, different amount → `422`.
4. **Break things**: pick a failure under *Server settings* (for example *Crash after charging*), send, switch it back to *None* and press *Retry*. Compare the Redis and Postgres stores.

Every control has a short explanation next to it, and the bottom of the page lists what each response means.

The server logs every request with colors: status, outcome (created, replayed, in progress, rejected, crashed), duration and key. Set `LOG_LEVEL` to `warn`, `error` or `silent` to reduce it.

With curl:

```bash
curl -i localhost:3000/payments \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: order-1234' \
  -d '{"accountId":"acc_alice","amountCents":2500,"description":"Ticket"}'
```

Run it again and you get the same response, with `Idempotent-Replayed: true`.

## API

| Method and route | Description | Idempotency-Key |
|---|---|---|
| `POST /payments` | `{ accountId, amountCents, description }`. Charges, debits and records the payment and ledger entry. `201` | Required |
| `POST /payments/:id/refund` | Refunds a `succeeded` payment. `200` | Required |
| `GET /payments`, `GET /payments/:id` | Read | — |
| `GET /accounts` | Accounts and balances | — |
| `GET /demo/config`, `PUT /demo/config` | `{ idempotencyEnabled, store, processorLatencyMs, processorIdempotent, faultMode }` | — |
| `GET /demo/stats` | `{ processorCalls, processorCharges, duplicateCharges, paymentsCount, uniqueKeysSeen, requestsReceived }` | — |
| `POST /demo/reset` | Resets the database, Redis and counters | — |
| `GET /health` | Postgres and Redis status | — |

Errors: `{ "error": { "code": "...", "message": "..." } }`.

### Semantics

| Case | Response |
|---|---|
| Missing header | `400 idempotency_key_missing` |
| Empty key, longer than 255 characters or outside `[A-Za-z0-9_\-:.]` | `400 idempotency_key_invalid` |
| New key | Takes the lock and runs |
| Finished key, same request | Replays status and body, with `Idempotent-Replayed: true` |
| Finished key, different request | `422 idempotency_key_reused_with_different_payload` |
| Key in progress | `reject`: `409 request_in_progress` + `Retry-After`. `wait`: waits up to `LOCK_TTL` and replays |
| The handler returns `5xx` or throws | Not stored. The retry runs again |
| The handler returns `2xx` or `4xx` | Stored and replayed |
| The store does not answer | `closed`: `503 store_unavailable`. `open`: runs unprotected and logs a warning |

- **Scope:** `idem:{X-Client-Id}:{METHOD}:{route pattern}:{key}`. Two clients with the same key don't collide.
- **Fingerprint:** `sha256(METHOD + path + canonical JSON body)`.
- The key is always echoed back in the response header.

Usage in a route:

```ts
payments.post("/", idempotent(), zValidator("json", schema), async (c) => {
  const payment = await createPayment(c.req.valid("json"));
  return c.json({ payment }, 201);
});
```

## Environment variables

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3000` | HTTP port |
| `DATABASE_URL` | `postgres://payments:payments@localhost:5433/payments` | Postgres |
| `REDIS_URL` | `redis://localhost:6380/0` | Redis |
| `IDEMPOTENCY_STORE` | `redis` | `redis` or `postgres` |
| `IDEMPOTENCY_HEADER` | `Idempotency-Key` | Header name |
| `IDEMPOTENCY_TTL_SECONDS` | `86400` | How long a **finished** result is remembered |
| `IDEMPOTENCY_LOCK_TTL_SECONDS` | `30` | How long the lock of a request **in progress** lives if its owner never finishes |
| `IDEMPOTENCY_REQUIRED` | `true` | Require the header on protected routes |
| `IDEMPOTENCY_ON_IN_FLIGHT` | `reject` | `reject` or `wait` |
| `IDEMPOTENCY_FAIL_MODE` | `closed` | `closed` or `open` |
| `PROCESSOR_LATENCY_MS` | `300` | Simulated processor latency |
| `PROCESSOR_IDEMPOTENT` | `false` | The processor doesn't charge the same `ref` twice |
| `LOG_LEVEL` | `info` | `info`, `warn`, `error` or `silent` |

The configuration is validated with zod at startup: if a value is invalid, the process does not start.

## Flow

```mermaid
sequenceDiagram
    autonumber
    participant C as Client
    participant M as idempotent()
    participant S as Store (Redis)
    participant H as Handler
    participant P as Processor
    participant DB as Postgres

    C->>M: POST /payments + Idempotency-Key
    M->>M: fingerprint = sha256(method + path + canonical body)
    M->>S: SET idem:… {in_progress, fingerprint, token} NX PX lockTtl
    alt new key
        S-->>M: OK (owner = token)
        M->>H: next()
        H->>DB: BEGIN, SELECT account FOR UPDATE
        H->>P: charge(ref = clientId:key)
        P-->>H: ch_000123
        H->>DB: debit + payment + ledger entry, COMMIT
        H-->>M: 201
        M->>S: Lua: if the token matches → {completed, response} EX ttl
        M-->>C: 201
    else finished, same fingerprint
        S-->>M: {completed, response}
        M-->>C: same response + Idempotent-Replayed: true
    else finished, different fingerprint
        M-->>C: 422
    else in progress
        M-->>C: 409 + Retry-After (or wait, with wait)
    end
```

With `IDEMPOTENCY_STORE=postgres`, steps 3 and 11 are an `INSERT ... ON CONFLICT` and an `UPDATE` **inside the same transaction** as the debit. There is a single `COMMIT`.

## Architecture

The backend is split in layers following a ports and adapters (hexagonal) style. Dependencies only point inwards: the domain knows nothing about the rest, the use cases only know the domain and their own interfaces (ports), and the outer layers implement those interfaces.

```mermaid
flowchart LR
    subgraph http["http (Hono)"]
        routes["routes / controllers"]
        mw["middlewares"]
    end
    subgraph idem["idempotency (cross-cutting)"]
        middleware["idempotent()"]
        stores["stores: redis, postgres, memory"]
    end
    subgraph app["application"]
        services["PaymentService, AccountService,<br/>DemoService, HealthService"]
        ports["ports: repositories, UnitOfWork,<br/>PaymentGateway, metrics, health"]
    end
    subgraph domain["domain"]
        entities["Account, Payment, LedgerEntry,<br/>rules and errors"]
    end
    subgraph infra["infrastructure"]
        pg["Postgres repositories<br/>and UnitOfWork"]
        proc["SimulatedProcessor"]
        redis["Redis client"]
    end
    container["container.ts<br/>(composition root)"]

    routes --> services
    routes --> middleware
    middleware --> stores
    services --> ports
    services --> entities
    pg -. implements .-> ports
    proc -. implements .-> ports
    container --> http
    container --> app
    container --> infra
    container --> idem
```

| Layer | Folder | Responsibility | May depend on |
|---|---|---|---|
| Domain | `src/domain` | Entities, business rules (`canAfford`, `isRefundable`) and domain errors | Nothing |
| Application | `src/application` | Use cases and the ports they need (`UnitOfWork`, repositories, `PaymentGateway`) | Domain |
| Infrastructure | `src/infrastructure` | Adapters: Postgres repositories and transactions, the simulated processor, Redis client, health probes | Application ports, domain |
| HTTP | `src/http` | Hono app, routes, request validation, error mapping, request logging, fault injection | Application, idempotency |
| Idempotency | `src/idempotency` | The `idempotent()` middleware and its stores. Reusable, it knows nothing about payments | Shared |
| Composition root | `src/container.ts` | The only place that creates concrete classes and wires them together | Everything |

These rules are enforced with ESLint (`no-restricted-imports`): for example, importing `hono` or `postgres` from `src/domain` fails `pnpm lint`.

A few decisions worth knowing:

- **Unit of work.** Use cases receive a `UnitOfWork` and run their writes through it. With the Redis store it opens a new transaction. With the Postgres store it reuses the transaction the idempotency middleware already opened, so the payment, the ledger entry and the stored response commit together. The use case doesn't know which one it got.
- **Errors.** Use cases throw domain errors (`InsufficientFundsError`, `PaymentNotFoundError`…) and the HTTP layer maps them to status codes in one place (`src/http/errors.ts`). The idempotency middleware only looks at the final status: 4xx are stored, 5xx are not.
- **Fault injection** is an HTTP middleware (`crashAfterEffect()`) and a flag in the simulated processor, so the use cases contain no demo code.
- **Testing.** Use cases are unit tested with in-memory fakes of the ports (`tests/unit`), without Postgres or Redis. The HTTP behavior and the idempotency guarantees are tested end to end against real Postgres and Redis (`tests/integration`).

## Structure

```
src/
  index.ts                     startup
  container.ts                 composition root
  config/                      env validation (zod) and runtime settings
  domain/                      account.ts, payment.ts, errors.ts
  application/
    ports/                     repositories, unit-of-work, payment-gateway, metrics, health
    payment-service.ts         create, refund, list, get
    account-service.ts
    demo-service.ts            live config, stats, reset
    health-service.ts
    request-stats.ts
  infrastructure/
    postgres/                  client, migrations, migrate, seed, repositories, unit-of-work, health
    redis/                     client and health probe
    processor/                 simulated payment processor
  idempotency/
    middleware.ts              idempotent()
    ports.ts                   IdempotencyStore, BeginResult, StoredResponse
    context.ts, settings.ts, errors.ts, fingerprint.ts
    stores/                    redis.ts, postgres.ts, memory.ts
  http/
    app.ts                     createApp(deps): Hono without opening a port
    context.ts, errors.ts, schemas.ts, unit-of-work.ts
    middlewares/               bind-dependencies, request-logger, fault-injection
    routes/                    payments, accounts, demo, health
  shared/                      logger, sleep
public/                        UI (HTML, CSS and JS, no build step)
scripts/idemcheck.ts           concurrent load
tests/
  unit/                        use cases and fingerprint, no infrastructure
  integration/                 HTTP and stores against real Postgres and Redis
  support/                     test harness and in-memory fakes
docs/                          measured scenarios and notes (in Spanish)
```

## What this implementation does NOT guarantee

- **That the external charge happens only once if the process dies at the worst moment.** With Redis, if the process dies after charging and before storing the result, the retry charges again once the lock expires. With Postgres the database stays correct, but the processor is outside the transaction. The only thing that closes that window is the processor also deduplicating by key (`PROCESSOR_IDEMPOTENT`). See [docs/scenarios.md](docs/scenarios.md).
- **Mutual exclusion if the handler takes longer than `LOCK_TTL`.** Once the lock expires, another request can get in and run in parallel. The token keeps the results from overwriting each other, but it doesn't prevent the second effect.
- **That a key is remembered forever.** After the `TTL`, the same key is a new request.
- **Protection with the store down in `open` mode.** It does exactly what it says: no protection.
- **Consistency across Redis replicas.** It uses a single instance. With asynchronous failover, a freshly written lock can be lost.
- **That retrying with a different body is safe.** It's a `422`: the client has to use a new key.
- **Idempotency for GET requests or routes without `idempotent()`.** Only routes where the middleware is mounted are protected.
- **Persistence of the demo counters.** They live in memory and are lost on restart.

## License

MIT
