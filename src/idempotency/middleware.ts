import type { Context, MiddlewareHandler } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { logger } from "../shared/logger.js";
import { sleep } from "../shared/sleep.js";
import type { IdempotencyEnv } from "./context.js";
import { ProcessCrashedError, StoreUnavailableError } from "./errors.js";
import { fingerprint } from "./fingerprint.js";
import type { BeginResult, IdempotencyStore } from "./ports.js";

const KEY_PATTERN = /^[A-Za-z0-9_\-:.]{1,255}$/;
const CLIENT_PATTERN = /^[A-Za-z0-9_\-:.]{1,64}$/;
const DEFAULT_CLIENT = "demo";
const WAIT_POLL_MS = 25;

export interface IdempotentOptions {
  required?: boolean;
}

function problem(c: Context, status: ContentfulStatusCode, code: string, message: string, headers?: Record<string, string>) {
  return c.json({ error: { code, message } }, status, headers);
}

export function idempotent<E extends IdempotencyEnv>(options: IdempotentOptions = {}): MiddlewareHandler<E> {
  return async (c, next) => {
    const runtime = c.var.idempotency;
    const { settings } = runtime;
    const enabled = runtime.isEnabled();
    const required = options.required ?? settings.required;
    const report = (scopeKey?: string) => runtime.observer?.onRequest(scopeKey);

    const clientId = c.req.header("X-Client-Id") ?? DEFAULT_CLIENT;
    if (!CLIENT_PATTERN.test(clientId)) {
      report();
      return problem(c, 400, "client_id_invalid", "X-Client-Id must match [A-Za-z0-9_\\-:.]{1,64}");
    }
    c.set("clientId", clientId);

    const key = c.req.header(settings.header);
    if (key !== undefined) c.header(settings.header, key);

    if (key === undefined) {
      report();
      if (enabled && required) {
        return problem(c, 400, "idempotency_key_missing", `This endpoint requires the ${settings.header} header`);
      }
      return next();
    }
    if (!KEY_PATTERN.test(key)) {
      report();
      if (!enabled) return next();
      return problem(c, 400, "idempotency_key_invalid", `${settings.header} must be 1-255 characters from [A-Za-z0-9_\\-:.]`);
    }

    const scopeKey = `idem:${clientId}:${c.req.method}:${c.req.routePath}:${key}`;
    report(scopeKey);
    c.set("idempotencyKey", key);

    if (!enabled) return next();

    const fp = fingerprint(c.req.method, c.req.path, await c.req.text());
    const store = runtime.currentStore();

    let begun: BeginResult;
    try {
      begun = await beginWithWait(store, scopeKey, fp, settings.lockTtlMs, settings.onInFlight);
    } catch (err) {
      if (!(err instanceof StoreUnavailableError)) throw err;
      if (settings.failMode === "closed") {
        return problem(c, 503, "store_unavailable", "Idempotency store is unavailable, retry later", { "Retry-After": "1" });
      }
      logger.warn(`store "${store.name}" unavailable, running ${scopeKey} WITHOUT protection (fail-open)`);
      return next();
    }

    switch (begun.kind) {
      case "replay": {
        const headers: Record<string, string> = { "Idempotent-Replayed": "true", [settings.header]: key };
        if (begun.response.contentType) headers["Content-Type"] = begun.response.contentType;
        return c.body(begun.response.body, begun.response.status as ContentfulStatusCode, headers);
      }
      case "mismatch":
        return problem(
          c,
          422,
          "idempotency_key_reused_with_different_payload",
          `This ${settings.header} was already used with a different request`,
        );
      case "in_flight":
        return problem(c, 409, "request_in_progress", "A request with this key is still being processed", {
          "Retry-After": String(Math.max(1, Math.ceil(begun.retryAfterMs / 1000))),
        });
      case "acquired":
        break;
    }

    const { token } = begun;
    c.set("transaction", store.transactionFor?.(token));

    try {
      await next();
    } catch (err) {
      await safeRelease(store, scopeKey, token);
      throw err;
    }

    if (c.error instanceof ProcessCrashedError) {
      await store.abandon(scopeKey, token);
      return;
    }

    if (c.res.status >= 500) {
      await safeRelease(store, scopeKey, token);
      return;
    }

    try {
      await store.complete(
        scopeKey,
        token,
        { status: c.res.status, body: await c.res.clone().text(), contentType: c.res.headers.get("Content-Type") },
        settings.ttlMs,
      );
    } catch (err) {
      if (store.transactionFor) {
        c.res = problem(c, 503, "store_unavailable", "Could not commit the request, retry later");
        return;
      }
      logger.warn(`could not store the result for ${scopeKey}: ${(err as Error).message}`);
    }
  };
}

async function beginWithWait(
  store: IdempotencyStore,
  scopeKey: string,
  fp: string,
  lockTtlMs: number,
  onInFlight: "reject" | "wait",
): Promise<BeginResult> {
  const deadline = Date.now() + lockTtlMs;
  for (;;) {
    const result = await store.begin(scopeKey, fp, lockTtlMs);
    if (result.kind !== "in_flight" || onInFlight === "reject" || Date.now() >= deadline) return result;
    await sleep(Math.min(WAIT_POLL_MS, Math.max(1, deadline - Date.now())));
  }
}

async function safeRelease(store: IdempotencyStore, scopeKey: string, token: string) {
  try {
    await store.release(scopeKey, token);
  } catch (err) {
    logger.warn(`could not release ${scopeKey}, it will expire with the lock TTL: ${(err as Error).message}`);
  }
}
