# Escenarios medidos

Todos los números salen de correr el código de este repo en local (MacBook, Postgres 17 y Redis 7 en Docker), el 26/11/2026.

- **Carga** (`pnpm idemcheck`): 50 requests simultáneas con la **misma** `Idempotency-Key` por ronda, 20 rondas (1.000 requests) salvo donde se indica. Latencia del procesador: 300 ms. Un "cobro" es una llamada al procesador que movió plata.
- **Crash** (`tests/failures.test.ts`, test 11): un request cobra, hace commit y el proceso "se muere" antes de guardar el resultado. Después el cliente reintenta con la misma key. `LOCK_TTL` = 0,8 s.

## Requests concurrentes con la misma key

| Escenario | Estrategia | Esperado | Observado |
|---|---|---|---|
| Idempotencia apagada | ninguna | 1 cobro por ronda | **500 cobros en 10 rondas** (50 por ronda). 500×`201`. p50 8,0 s, p95 14,8 s. `idemcheck` sale con código 1 |
| Idempotencia apagada, procesador deduplica por `ref` | solo procesador | 1 cobro por ronda | 10 cobros en 10 rondas, pero **500 pagos y 500 débitos en la base** |
| `ON_IN_FLIGHT=reject` | Redis | 1 cobro por ronda, el resto `409` | 20 cobros en 20 rondas. 20×`201`, 980×`409`. p50 14 ms, p95 21 ms |
| `ON_IN_FLIGHT=wait` | Redis | 1 cobro por ronda, el resto replay | 20 cobros en 20 rondas. 1.000×`201` (980 replays). p50 342 ms, p95 353 ms |
| Transaccional | Postgres | 1 cobro por ronda, el resto replay | 20 cobros en 20 rondas. 1.000×`201` (980 replays). p50 333 ms, p95 350 ms |
| Transaccional, procesador con 1 s de latencia | Postgres | 1 cobro por ronda | 5 cobros en 5 rondas. 250×`201` (245 replays). p50 1.041 ms |
| Redis caído, `FAIL_MODE=closed` | Redis | 0 cobros, `503` | 0 cobros. 250×`503` en 5 rondas. p50 3 ms |
| Redis caído, `FAIL_MODE=open` | Redis | sin protección | **250 cobros en 5 rondas**. 250×`201`. `idemcheck` sale con código 1 |

¿Por qué la latencia sin idempotencia es de 8 segundos? Cada pago bloquea la fila de la cuenta (`SELECT ... FOR UPDATE`) mientras llama al procesador, así que los 50 duplicados se cobran **de a uno**: 50 × 300 ms = 15 s para el último. Los duplicados no solo cobran de más, también hacen cola.

## Crash entre el efecto y el guardado

| Escenario | Estrategia | Esperado | Observado |
|---|---|---|---|
| Crash, reintento inmediato | Redis | `409` (el lock sigue tomado) | `409` |
| Crash, reintento después de `LOCK_TTL` | Redis | se ejecuta de nuevo | `201` nuevo: **2 cobros en el procesador y 2 débitos** |
| Crash, reintento inmediato | Postgres | se ejecuta (la transacción se deshizo) | `201` nuevo: **1 débito** en la base, **2 cobros** en el procesador |
| Crash + procesador idempotente | Postgres | 1 cobro, 1 débito | 1 cobro, 1 débito |
| Crash + procesador idempotente | Redis | 1 cobro | 1 cobro, pero **2 débitos**: el ledger ya no coincide con la plata que se movió |

La única combinación sin doble cobro y con el ledger correcto es **Postgres transaccional + procesador que deduplica por la key**.

## Otros comportamientos verificados por los tests

| Escenario | Resultado |
|---|---|
| Reintento secuencial, mismo body con las claves en otro orden | Replay byte a byte, `Idempotent-Replayed: true`, 1 llamada al procesador |
| Misma key, otro monto | `422 idempotency_key_reused_with_different_payload`, sin efectos |
| Falta el header / key inválida | `400 idempotency_key_missing` / `400 idempotency_key_invalid` |
| El procesador falla (`502`) y después se reintenta | Se vuelve a ejecutar: 2 llamadas, 1 cobro |
| Saldo insuficiente (`422`), después se carga saldo y se reintenta | Sigue respondiendo el mismo `422` (replay): los 4xx se guardan |
| TTL de 1 s vencido | La misma key se trata como nueva |
| Lock de 1 s vencido con un handler de 1,5 s | El segundo request no queda bloqueado. El primero termina tarde y no pisa el resultado del segundo (el token no coincide). Costo: 2 cobros |
| Misma key, distinto `X-Client-Id` | No colisionan: 2 pagos, cada uno con su replay |

Para reproducirlo:

```bash
pnpm test                                   # tests 1-12
pnpm idemcheck --url http://localhost:3000 -c 50 -r 20
```
