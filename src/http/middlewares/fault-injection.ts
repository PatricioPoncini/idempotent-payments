import type { MiddlewareHandler } from "hono";
import { ProcessCrashedError } from "../../idempotency/errors.js";
import type { AppEnv } from "../context.js";

export function crashAfterEffect(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    await next();
    if (c.var.faults.crashAfterEffect() && c.res.status < 300) throw new ProcessCrashedError();
  };
}
