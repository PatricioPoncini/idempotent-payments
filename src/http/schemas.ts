import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { errorJson } from "./errors.js";

export const createPaymentSchema = z.object({
  accountId: z.string().min(1).max(64),
  amountCents: z.number().int().positive().max(10_000_000),
  description: z.string().min(1).max(200),
});

export const runtimePatchSchema = z
  .object({
    idempotencyEnabled: z.boolean(),
    store: z.enum(["redis", "postgres"]),
    processorLatencyMs: z.number().int().min(0).max(60_000),
    processorIdempotent: z.boolean(),
    faultMode: z.enum(["none", "processor_error", "crash_after_effect", "redis_down"]),
  })
  .partial()
  .strict();

export const isUuid = (value: string) => z.uuid().safeParse(value).success;

export function jsonBody<T extends z.ZodType>(schema: T) {
  return zValidator("json", schema, (result, c) => {
    if (!result.success) {
      const message = result.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ");
      return errorJson(c, 400, "validation_error", message);
    }
  });
}
