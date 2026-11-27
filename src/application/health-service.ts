import type { HealthProbe } from "./ports/health.js";

export type DependencyStatus = "ok" | "down";

export interface HealthReport {
  status: "ok" | "degraded";
  dependencies: Record<string, DependencyStatus>;
}

export class HealthService {
  constructor(private readonly probes: HealthProbe[]) {}

  async check(): Promise<HealthReport> {
    const results = await Promise.allSettled(this.probes.map((p) => p.check()));
    const dependencies = Object.fromEntries(
      this.probes.map((p, i) => [p.name, results[i]?.status === "fulfilled" ? "ok" : "down"] as const),
    );
    const ok = Object.values(dependencies).every((s) => s === "ok");
    return { status: ok ? "ok" : "degraded", dependencies };
  }
}
