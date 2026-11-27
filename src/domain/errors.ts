export abstract class DomainError extends Error {
  abstract readonly code: string;
}

export class AccountNotFoundError extends DomainError {
  readonly code = "account_not_found";
  constructor(accountId: string) {
    super(`Account ${accountId} does not exist`);
  }
}

export class InsufficientFundsError extends DomainError {
  readonly code = "insufficient_funds";
  constructor() {
    super("Account balance is too low for this payment");
  }
}

export class PaymentNotFoundError extends DomainError {
  readonly code = "payment_not_found";
  constructor(paymentId: string) {
    super(`Payment ${paymentId} does not exist`);
  }
}

export class PaymentNotRefundableError extends DomainError {
  readonly code = "payment_not_refundable";
  constructor(status: string) {
    super(`Payment is ${status}`);
  }
}
