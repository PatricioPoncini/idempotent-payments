# Notas para el post

Decisiones no obvias, sorpresas y números medidos durante el desarrollo. Los números completos están en [scenarios.md](./scenarios.md).

## La huella incluye el body

La key sola dice "esto es un reintento", pero no dice **de qué**. Si un cliente tiene un bug y reutiliza la key para otro pago (otro monto, otra cuenta), sin huella el servidor respondería el resultado del pago anterior. El cliente creería que pagó 99 cuando en realidad se registró uno de 25. Con la huella eso es un `422 idempotency_key_reused_with_different_payload`: un error ruidoso en lugar de un dato incorrecto.

La huella es `sha256(METHOD + path concreto + JSON canónico)`. El JSON canónico (claves ordenadas a cualquier profundidad) hace que `{"a":1,"b":2}` y `{"b":2,"a":1}` sean el mismo request: un reintento no debería fallar porque otra librería serializó las claves en otro orden.

El alcance usa el **patrón** de ruta (`/payments/:id/refund`) y la huella usa el path **concreto** (`/payments/123/refund`). Así, reutilizar una key para reembolsar otro pago es un `422`, no un replay del reembolso anterior.

## TTL y LOCK_TTL son cosas distintas

- `IDEMPOTENCY_TTL_SECONDS` (default 24 h): cuánto se **recuerda un resultado terminado**. Define la ventana en la que un reintento recibe replay. Tiene que cubrir lo que tarda el cliente más lento en reintentar.
- `IDEMPOTENCY_LOCK_TTL_SECONDS` (default 30 s): cuánto vive el **lock de un request en curso** si su dueño nunca termina (se cayó). Tiene que ser más largo que el handler más lento.

Si se usara un solo número, habría que elegir entre un lock de 24 horas (un crash deja la key trabada un día) o recordar resultados 30 segundos (un reintento al minuto cobra de nuevo). Hay un test para cada uno: TTL vencido → la key es nueva; lock vencido → el segundo request no queda bloqueado.

El costo de un `LOCK_TTL` demasiado corto quedó medido en el test 9: con un lock de 1 s y un handler de 1,5 s, entra un segundo request y **se cobra dos veces**. El lock no reemplaza a un handler rápido.

## Por qué los 5xx no se guardan y los 4xx sí

Un `5xx` dice "algo falló de mi lado, probá de nuevo". Si se guardara, el reintento recibiría el mismo error para siempre (o por 24 h): la idempotencia convertiría un error transitorio en uno permanente. Por eso con `5xx` (o una excepción) se libera el lock y el reintento ejecuta de nuevo.

Un `4xx` dice "tu request está mal". Si la validación falla o no hay saldo, repetir el mismo request da lo mismo. Guardarlo además garantiza que **una key siempre responde lo mismo**: en el test 7 se carga saldo después del primer `422` y el reintento sigue recibiendo `422`. Para intentar de nuevo con otro estado, el cliente usa otra key.

Ojo con el `409 request_in_progress`: no se guarda porque lo responde el middleware antes de que exista un resultado.

## La ventana de crash: Redis vs. Postgres transaccional

Con Redis, el efecto (cobro + commit en Postgres) y el guardado del resultado (en Redis) son dos sistemas distintos. Si el proceso muere entre los dos, queda:

- El cobro hecho.
- En Redis, el lock `in_progress`, que vence a los `LOCK_TTL` segundos.

El cliente reintenta, recibe `409` hasta que vence el lock y después **el request se ejecuta de nuevo**: doble cobro y dos débitos. El test 11 lo muestra.

Con la estrategia Postgres, la fila de la key, los débitos y la respuesta se escriben en **la misma transacción**. Si el proceso muere antes del `COMMIT`, Postgres deshace todo. El reintento entra enseguida (no hay lock que esperar) y la base termina con un solo débito.

**Lo que el plan no decía y los tests mostraron:** el procesador es externo y no participa de nuestra transacción. Con Postgres y un procesador que no deduplica, el crash igual deja **2 cobros en el procesador** y 1 débito en la base. La base queda consistente, pero la plata se movió dos veces. La única combinación sin doble cobro es Postgres transaccional **más** un procesador que deduplica por la key.

Detalle de implementación: para que la transacción abarque al handler, el store reserva una conexión (`sql.reserve()`), hace `BEGIN` e inserta la fila. El handler recibe esa conexión con `c.get("tx")`. `complete` hace el `UPDATE` y el `COMMIT`; `release` hace `ROLLBACK`.

La fila `in_progress` nunca se ve desde afuera porque nunca se commitea en ese estado. Un request concurrente con la misma key se bloquea en el `INSERT ... ON CONFLICT` hasta que el dueño termina. `LOCK_TTL` se traduce a `SET LOCAL lock_timeout`: cuánto espera ese request antes de rendirse con un `409`. Con Postgres, `ON_IN_FLIGHT=reject` en la práctica se comporta como `wait`.

Costo: cada request en espera ocupa una conexión. Con 50 concurrentes y un pool de 20, 19 esperan en el lock y 30 esperan una conexión. Funciona, pero es una conexión por request duplicado.

## fail-open vs. fail-closed

Si el store no responde:

- **fail-closed** (`503 store_unavailable`): nadie paga mientras Redis esté caído. Medido: 250 requests, 0 cobros.
- **fail-open** (ejecuta sin protección y loguea un warning): se sigue vendiendo, pero cada reintento cobra. Medido: 250 requests con 5 keys, **250 cobros**.

Para pagos, closed. Para algo como "marcar notificación como leída", open puede estar bien. Es una decisión de negocio: qué es peor, no cobrar o cobrar de más.

Detalle: con la configuración por defecto de `ioredis`, si Redis está caído los comandos **se encolan y esperan** la reconexión, en lugar de fallar. El request queda colgado. Hubo que poner `enableOfflineQueue: false`, `maxRetriesPerRequest: 1` y `commandTimeout: 1000` para que el `503` llegue en milisegundos. Un test corta la conexión real (`redis.disconnect()`), además del fallo simulado.

## Por qué el lock necesita un token de dueño

Request A toma el lock (TTL 1 s) y tarda 1,5 s. Al segundo vence el lock, entra B y toma la key. A termina y hace `complete`. Sin token, A pisaría el registro de B. Peor: si A falla y hace `release`, **borraría el lock de B** mientras B sigue trabajando, y un tercer request entraría a cobrar.

Por eso `complete` y `release` son scripts Lua que leen el registro, comparan el token y recién ahí escriben o borran, todo de forma atómica. Hecho en dos pasos (GET, comparar, SET) volvería a tener la misma carrera. Test 9: A termina mientras B es dueño, su `complete` se descarta y el replay devuelve el pago de B.

`complete` también lo hace un script Lua que decodifica el registro existente y solo cambia `status` y `response`, así la huella original se conserva sin una lectura extra.

## Propagar la key al procesador es la última línea de defensa

Todo lo anterior protege **nuestra** base. El cobro real ocurre en el procesador, y ahí ninguna transacción nuestra llega. El handler le pasa la key como `ref` (`{clientId}:{key}`), y con `PROCESSOR_IDEMPOTENT=true` el procesador no cobra dos veces el mismo `ref`. Es lo que hacen Stripe y otros proveedores con su propio header `Idempotency-Key`.

Medido con idempotencia **apagada** pero procesador idempotente: 500 requests, 10 keys, 10 cobros. Pero **500 pagos y 500 débitos en nuestra base**. El procesador salva la plata del cliente, pero no nuestra contabilidad. Hacen falta las dos capas.

## Otros detalles que aparecieron en el camino

- **Hono atrapa los errores del handler adentro de `compose`.** Cuando el handler lanza, `await next()` en el middleware **no** lanza: Hono llama a `onError`, deja la respuesta de error en `c.res` y la excepción en `c.error`. Por eso el middleware decide solo por `c.res.status`: los casos de uso lanzan errores de dominio, `onError` los traduce a 4xx (se guardan) y cualquier error inesperado termina en 500 (no se guarda). La única excepción es el crash simulado, que se reconoce por su tipo (`ProcessCrashedError`).
- **`c.req.routePath`** devuelve el patrón registrado (`/payments/:id/refund`) también dentro de un middleware de ruta. Es lo que se usa para el alcance de la key.
- **El body se lee una sola vez.** El middleware llama a `c.req.text()` para la huella y Hono cachea el body, así que después `zValidator` y el handler lo leen sin problema.
- **`SET NX` y después `GET` tiene una carrera:** la key puede vencer entre los dos comandos. Si el `GET` devuelve `null`, se reintenta el `SET NX` (hasta 3 veces).
- **El crash se simula** con `socket.destroy()` en el `onError` de Hono, y el middleware no toca el store (no hace `complete` ni `release`). Para Postgres, "morir" significa perder la conexión, así que el store hace `ROLLBACK` (lo mismo que haría el servidor). Es el único método de la interfaz que existe solo para la demo (`abandon`).
- **El handler bloquea la fila de la cuenta mientras llama al procesador** (`SELECT ... FOR UPDATE`). Es simple y evita sobregirar la cuenta, pero serializa los pagos de una misma cuenta. Sin idempotencia, los 50 duplicados se cobran de a uno (p50 8 s). En producción convendría no tener una transacción abierta durante una llamada externa.
- **Estabilidad de los tests de concurrencia:** 6 corridas seguidas de la suite completa, 42/42 en todas. No apareció ningún test intermitente.

## Arquitectura

El backend está separado en capas con puertos y adaptadores. El dominio no depende de nada. Los casos de uso dependen del dominio y de interfaces propias (repositorios, `UnitOfWork`, `PaymentGateway`). La infraestructura implementa esas interfaces, y el `container.ts` es el único lugar que crea clases concretas. ESLint bloquea los imports que rompen esa regla.

La pieza interesante para idempotencia es el `UnitOfWork`. El caso de uso "crear pago" no sabe si corre en una transacción nueva (store Redis) o en la transacción que ya abrió el middleware (store Postgres). Eso es lo que permite que la estrategia transaccional exista sin meter código de idempotencia en el negocio.

## Dependencias fuera del stack del plan

- `eslint`, `@eslint/js`, `typescript-eslint`: para el `pnpm lint` que pide el CI.
- **TypeScript 7 y 6 lado a lado.** `typescript-eslint` todavía no soporta la API de TS 7.0 (falla al arrancar). El proyecto type-checkea con TS 7 (`typescript7` → `tsc`) y el paquete `typescript` apunta a `@typescript/typescript6`, que es lo que usa el linter. Es la forma que recomienda el anuncio de TS 7.
