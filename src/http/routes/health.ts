import { Hono } from "hono";
import type { AppEnv } from "../context.js";

export const healthRoutes = new Hono<AppEnv>().get("/", async (c) => {
  const report = await c.var.services.health.check();
  return c.json({ status: report.status, ...report.dependencies }, report.status === "ok" ? 200 : 503);
});
