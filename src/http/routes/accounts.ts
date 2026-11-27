import { Hono } from "hono";
import type { AppEnv } from "../context.js";

export const accountRoutes = new Hono<AppEnv>().get("/", async (c) =>
  c.json({ accounts: await c.var.services.accounts.list() }),
);
