import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    url: { type: "string", default: "http://localhost:3000" },
    path: { type: "string", default: "/payments" },
    body: { type: "string", default: '{"accountId":"acc_alice","amountCents":100,"description":"idemcheck"}' },
    concurrency: { type: "string", short: "c", default: "50" },
    rounds: { type: "string", short: "r", default: "10" },
    header: { type: "string", default: "Idempotency-Key" },
    "client-id": { type: "string", default: "idemcheck" },
    json: { type: "boolean", default: false },
  },
});

const base = values.url.replace(/\/$/, "");
const concurrency = Number(values.concurrency);
const rounds = Number(values.rounds);
if (!Number.isInteger(concurrency) || concurrency < 1 || !Number.isInteger(rounds) || rounds < 1) {
  console.error("--concurrency and --rounds must be positive integers");
  process.exit(2);
}
JSON.parse(values.body);

interface Stats { processorCalls: number; processorCharges: number; paymentsCount: number }
const stats = async (): Promise<Stats> => (await fetch(`${base}/demo/stats`)).json() as Promise<Stats>;

const statusCount = new Map<string, number>();
let replays = 0;
let badRounds = 0;
let totalCalls = 0;
let totalCharges = 0;
const latencies: number[] = [];

for (let round = 1; round <= rounds; round++) {
  const key = `idemcheck-${randomUUID()}`;
  const before = await stats();
  const results = await Promise.all(
    Array.from({ length: concurrency }, async () => {
      const t0 = performance.now();
      try {
        const res = await fetch(`${base}${values.path}`, {
          method: "POST",
          headers: { "Content-Type": "application/json", [values.header]: key, "X-Client-Id": values["client-id"] },
          body: values.body,
        });
        await res.arrayBuffer();
        return { status: String(res.status), replayed: res.headers.get("Idempotent-Replayed") === "true", ms: performance.now() - t0 };
      } catch {
        return { status: "conn_error", replayed: false, ms: performance.now() - t0 };
      }
    }),
  );
  const after = await stats();

  const charges = after.processorCharges - before.processorCharges;
  totalCharges += charges;
  totalCalls += after.processorCalls - before.processorCalls;
  if (charges > 1) badRounds++;
  for (const r of results) {
    statusCount.set(r.status, (statusCount.get(r.status) ?? 0) + 1);
    if (r.replayed) replays++;
    latencies.push(r.ms);
  }
  if (!values.json) {
    const dist = [...new Set(results.map((r) => r.status))].map((s) => `${s}×${results.filter((r) => r.status === s).length}`).join(" ");
    console.log(`round ${String(round).padStart(3)}: charges=${charges}${charges > 1 ? " ← DOUBLE CHARGE" : ""}  ${dist}`);
  }
}

latencies.sort((a, b) => a - b);
const pct = (p: number) => Math.round(latencies[Math.min(latencies.length - 1, Math.floor((p / 100) * latencies.length))] ?? 0);
const summary = {
  requests: concurrency * rounds,
  rounds,
  concurrency,
  statuses: Object.fromEntries([...statusCount].sort()),
  replays,
  processorCalls: totalCalls,
  processorCharges: totalCharges,
  roundsWithDoubleCharge: badRounds,
  latencyMs: { p50: pct(50), p95: pct(95), max: Math.round(latencies.at(-1) ?? 0) },
};

if (values.json) console.log(JSON.stringify(summary, null, 2));
else {
  console.log("\nstatus distribution:", summary.statuses);
  console.log(`replays: ${replays}  processorCalls: ${totalCalls}  charges: ${totalCharges}  latency p50/p95/max: ${summary.latencyMs.p50}/${summary.latencyMs.p95}/${summary.latencyMs.max} ms`);
  console.log(badRounds ? `FAIL: ${badRounds}/${rounds} rounds charged more than once` : `OK: every round charged at most once`);
}
process.exit(badRounds > 0 ? 1 : 0);
