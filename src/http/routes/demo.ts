import { Hono } from "hono";
import { logger, paint } from "../../shared/logger.js";
import type { AppEnv } from "../context.js";
import { jsonBody, runtimePatchSchema } from "../schemas.js";

export const demoRoutes = new Hono<AppEnv>()
  .get("/config", (c) => c.json(c.var.services.demo.config()))
  .put("/config", jsonBody(runtimePatchSchema), (c) => {
    const { config, changed } = c.var.services.demo.updateConfig(c.req.valid("json"));
    const summary = Object.entries(changed).map(([k, v]) => `${paint("gray", `${k}=`)}${paint("cyan", String(v))}`);
    if (summary.length) logger.info(`${paint("blue", "⚙ config")}  ${summary.join("  ")}`);
    return c.json(config);
  })
  .get("/stats", async (c) => c.json(await c.var.services.demo.stats()))
  .post("/reset", async (c) => {
    await c.var.services.demo.reset();
    logger.info(paint("blue", "🧹 demo reset: balances restored, keys and counters cleared"));
    return c.json({ ok: true });
  });
