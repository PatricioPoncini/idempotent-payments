import type { ProcessorMetrics } from "../../application/ports/metrics.js";
import {
  PaymentGatewayError,
  type ChargeRequest,
  type ChargeResult,
  type PaymentGateway,
} from "../../application/ports/payment-gateway.js";
import type { RuntimeConfig } from "../../config/runtime.js";
import { sleep } from "../../shared/sleep.js";

export class SimulatedProcessor implements PaymentGateway, ProcessorMetrics {
  calls = 0;
  charges = 0;
  private readonly chargesByRef = new Map<string, number>();
  private readonly processorRefs = new Map<string, string>();
  private sequence = 0;

  constructor(private readonly runtime: Pick<RuntimeConfig, "processorLatencyMs" | "processorIdempotent" | "faultMode">) {}

  async charge({ reference, amountCents }: ChargeRequest): Promise<ChargeResult> {
    this.calls++;
    await sleep(this.runtime.processorLatencyMs);
    if (this.runtime.faultMode === "processor_error") {
      throw new PaymentGatewayError("processor declined the request (simulated failure)");
    }
    if (!Number.isInteger(amountCents) || amountCents <= 0) throw new PaymentGatewayError("invalid amount");

    if (this.runtime.processorIdempotent) {
      const previous = this.processorRefs.get(reference);
      if (previous) return { processorRef: previous, charged: false };
    }
    const processorRef = `ch_${(++this.sequence).toString().padStart(6, "0")}`;
    this.processorRefs.set(reference, processorRef);
    this.charges++;
    this.chargesByRef.set(reference, (this.chargesByRef.get(reference) ?? 0) + 1);
    return { processorRef, charged: true };
  }

  get duplicateCharges(): number {
    let extra = 0;
    for (const count of this.chargesByRef.values()) extra += Math.max(0, count - 1);
    return extra;
  }

  reset(): void {
    this.calls = 0;
    this.charges = 0;
    this.sequence = 0;
    this.chargesByRef.clear();
    this.processorRefs.clear();
  }
}
