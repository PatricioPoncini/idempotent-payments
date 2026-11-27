import type { HttpBindings } from "@hono/node-server";
import type { AccountService } from "../application/account-service.js";
import type { DemoService } from "../application/demo-service.js";
import type { HealthService } from "../application/health-service.js";
import type { PaymentService } from "../application/payment-service.js";
import type { UnitOfWork } from "../application/ports/unit-of-work.js";
import type { IdempotencyRuntime, IdempotencyVariables } from "../idempotency/context.js";
import type { Db } from "../infrastructure/postgres/client.js";

export interface AppServices {
  payments: PaymentService;
  accounts: AccountService;
  demo: DemoService;
  health: HealthService;
}

export interface Faults {
  crashAfterEffect(): boolean;
}

export interface HttpDependencies {
  services: AppServices;
  idempotency: IdempotencyRuntime;
  unitOfWorkFor(transaction: Db | undefined): UnitOfWork;
  faults: Faults;
}

export type AppEnv = {
  Bindings: Partial<HttpBindings>;
  Variables: IdempotencyVariables & {
    services: AppServices;
    unitOfWorkFor: HttpDependencies["unitOfWorkFor"];
    faults: Faults;
  };
};
