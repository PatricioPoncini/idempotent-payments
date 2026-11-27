import type { MiddlewareHandler } from "hono";
import type { AppEnv, HttpDependencies } from "../context.js";

export function bindDependencies(deps: HttpDependencies): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    c.set("services", deps.services);
    c.set("idempotency", deps.idempotency);
    c.set("unitOfWorkFor", deps.unitOfWorkFor);
    c.set("faults", deps.faults);
    await next();
  };
}
