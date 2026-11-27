export interface ChargeRequest {
  reference: string;
  amountCents: number;
}

export interface ChargeResult {
  processorRef: string;
  charged: boolean;
}

export interface PaymentGateway {
  charge(request: ChargeRequest): Promise<ChargeResult>;
}

export class PaymentGatewayError extends Error {
  readonly code = "processor_error";
}
