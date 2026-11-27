import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { PaymentNotFoundError } from "../../domain/errors.js";
import { idempotent } from "../../idempotency/middleware.js";
import type { AppEnv } from "../context.js";
import { crashAfterEffect } from "../middlewares/fault-injection.js";
import { createPaymentSchema, isUuid, jsonBody } from "../schemas.js";
import { requestUnitOfWork } from "../unit-of-work.js";

function paymentId(id: string): string {
  if (!isUuid(id)) throw new PaymentNotFoundError(id);
  return id;
}

export const paymentRoutes = new Hono<AppEnv>()
  .post("/", idempotent(), crashAfterEffect(), jsonBody(createPaymentSchema), async (c) => {
    const key = c.var.idempotencyKey;
    const payment = await c.var.services.payments.create(
      {
        ...c.req.valid("json"),
        reference: key ? `${c.var.clientId}:${key}` : randomUUID(),
        idempotencyKey: key ?? null,
      },
      requestUnitOfWork(c),
    );
    return c.json({ payment }, 201);
  })
  .post("/:id/refund", idempotent(), async (c) => {
    const payment = await c.var.services.payments.refund(paymentId(c.req.param("id")), requestUnitOfWork(c));
    return c.json({ payment }, 200);
  })
  .get("/", async (c) => c.json({ payments: await c.var.services.payments.list() }))
  .get("/:id", async (c) => c.json({ payment: await c.var.services.payments.get(paymentId(c.req.param("id"))) }));
