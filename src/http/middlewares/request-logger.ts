import type { MiddlewareHandler } from "hono";
import { ProcessCrashedError } from "../../idempotency/errors.js";
import { logger, paint, shortKey } from "../../shared/logger.js";
import type { AppEnv } from "../context.js";

function statusBadge(status: number, crashed: boolean): string {
  if (crashed) return paint(["bgRed", "white", "bold"], " --- ");
  const text = ` ${status} `;
  if (status >= 500) return paint(["bgRed", "white", "bold"], text);
  if (status >= 400) return paint(["bgYellow", "black", "bold"], text);
  return paint(["bgGreen", "black", "bold"], text);
}

function outcome(status: number, replayed: boolean, crashed: boolean): string {
  if (crashed) return paint(["red", "bold"], "💥 crashed after charging (simulated)");
  if (replayed) return paint("magenta", "↺ replayed");
  if (status === 201) return paint("green", "✓ created");
  if (status === 409) return paint("yellow", "⏳ in progress");
  if (status === 503) return paint("red", "✗ store unavailable");
  if (status >= 500) return paint("red", "✗ failed");
  if (status >= 400) return paint("yellow", "✗ rejected");
  return paint("green", "✓ ok");
}

async function errorCode(res: Response): Promise<string | undefined> {
  if (res.status < 400 || !res.headers.get("Content-Type")?.includes("json")) return undefined;
  return res
    .clone()
    .json()
    .then((body: { error?: { code?: string } }) => body.error?.code)
    .catch(() => undefined);
}

export function requestLogger(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const started = performance.now();
    await next();
    if (c.req.method === "GET" || c.req.path.startsWith("/demo/")) return;

    const crashed = c.error instanceof ProcessCrashedError;
    const ms = performance.now() - started;
    const code = crashed ? undefined : await errorCode(c.res);
    const key = c.req.header(c.var.idempotency.settings.header);

    const parts = [
      paint(["cyan", "bold"], c.req.method.padEnd(4)),
      c.req.path.padEnd(18),
      statusBadge(c.res.status, crashed),
      paint(ms > 1000 ? "yellow" : "gray", `${Math.round(ms)}ms`.padStart(6)),
      ` ${outcome(c.res.status, c.res.headers.get("Idempotent-Replayed") === "true", crashed)}`,
      code ? paint("gray", `(${code})`) : "",
      key ? paint("gray", `key=${shortKey(key)}`) : "",
    ];
    logger.info(parts.filter(Boolean).join(" "));
  };
}
