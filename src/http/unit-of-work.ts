import type { Context } from "hono";
import type { UnitOfWork } from "../application/ports/unit-of-work.js";
import type { AppEnv } from "./context.js";

export function requestUnitOfWork(c: Context<AppEnv>): UnitOfWork {
  return c.var.unitOfWorkFor(c.var.transaction);
}
