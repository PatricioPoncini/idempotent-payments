export interface ProcessorMetrics {
  readonly calls: number;
  readonly charges: number;
  readonly duplicateCharges: number;
}

export interface RequestMetrics {
  readonly requestsReceived: number;
  readonly uniqueKeys: number;
}
