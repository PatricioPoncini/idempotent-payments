export class StoreUnavailableError extends Error {
  constructor(cause?: unknown) {
    super("idempotency store unavailable", { cause });
    this.name = "StoreUnavailableError";
  }
}

export class ProcessCrashedError extends Error {
  constructor() {
    super("simulated crash after effect");
    this.name = "ProcessCrashedError";
  }
}
