import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { PaymentGatewayError } from "../application/ports/payment-gateway.js";
import { DomainError } from "../domain/errors.js";

export interface ErrorBody {
  error: { code: string; message: string };
}

export interface HttpError {
  status: ContentfulStatusCode;
  code: string;
  message: string;
}

const DOMAIN_STATUS: Record<string, ContentfulStatusCode> = {
  account_not_found: 404,
  payment_not_found: 404,
  insufficient_funds: 422,
  payment_not_refundable: 409,
};

export function errorJson(
  c: Context,
  status: ContentfulStatusCode,
  code: string,
  message: string,
  headers?: Record<string, string>,
) {
  return c.json<ErrorBody>({ error: { code, message } }, status, headers);
}

export function toHttpError(err: unknown): HttpError | undefined {
  if (err instanceof DomainError) {
    return { status: DOMAIN_STATUS[err.code] ?? 400, code: err.code, message: err.message };
  }
  if (err instanceof PaymentGatewayError) {
    return { status: 502, code: err.code, message: err.message };
  }
  return undefined;
}
