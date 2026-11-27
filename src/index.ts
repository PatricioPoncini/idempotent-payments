import { serve } from "@hono/node-server";
import { loadConfig } from "./config/env.js";
import { createContainer } from "./container.js";
import { createApp } from "./http/app.js";
import { migrate } from "./infrastructure/postgres/migrate.js";
import { seedAccounts } from "./infrastructure/postgres/seed.js";
import { banner, logger, paint } from "./shared/logger.js";

const config = loadConfig();
logger.setLevel(config.logLevel);

const container = createContainer(config);
const applied = await migrate(container.sql);
if (applied.length) logger.info(`${paint("green", "✓")} migrations applied: ${applied.join(", ")}`);
await seedAccounts(container.sql);

const server = serve({ fetch: createApp(container.http).fetch, port: config.port }, (info) => {
  const s = config.idempotency;
  banner(
    [
      ["store        ", config.defaultStore],
      ["header       ", s.header],
      ["ttl          ", `${s.ttlMs / 1000}s (finished results)`],
      ["lock ttl     ", `${s.lockTtlMs / 1000}s (requests in progress)`],
      ["in flight    ", s.onInFlight],
      ["store down   ", `fail-${s.failMode}`],
      ["processor    ", `${config.processor.latencyMs}ms${config.processor.idempotent ? ", deduplicates by ref" : ""}`],
    ],
    "💳 idempotent-payments",
    `http://localhost:${info.port}`,
  );
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    logger.info(paint("gray", "shutting down…"));
    server.close();
    void container.close().then(() => process.exit(0));
  });
}
