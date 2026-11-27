import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { ProcessCrashedError } from "../idempotency/errors.js";
import { logger } from "../shared/logger.js";
import type { AppEnv, HttpDependencies } from "./context.js";
import { errorJson, toHttpError } from "./errors.js";
import { bindDependencies } from "./middlewares/bind-dependencies.js";
import { requestLogger } from "./middlewares/request-logger.js";
import { accountRoutes } from "./routes/accounts.js";
import { demoRoutes } from "./routes/demo.js";
import { healthRoutes } from "./routes/health.js";
import { paymentRoutes } from "./routes/payments.js";

export function createApp(deps: HttpDependencies) {
  const app = new Hono<AppEnv>();

  app.use("*", bindDependencies(deps));
  app.use("*", requestLogger());

  app.route("/health", healthRoutes);
  app.route("/payments", paymentRoutes);
  app.route("/accounts", accountRoutes);
  app.route("/demo", demoRoutes);

  app.use("/*", serveStatic({ root: "./public" }));

  app.notFound((c) => errorJson(c, 404, "not_found", `No route for ${c.req.method} ${c.req.path}`));

  app.onError((err, c) => {
    if (err instanceof ProcessCrashedError) {
      c.env?.incoming?.socket.destroy();
      return c.body(null, 500);
    }
    const known = toHttpError(err);
    if (known) return errorJson(c, known.status, known.code, known.message);
    logger.error(`unhandled error on ${c.req.method} ${c.req.path}`, err);
    return errorJson(c, 500, "internal_error", "Unexpected error");
  });

  return app;
}
