const $ = (id) => document.getElementById(id);
const INITIAL_BALANCE = 100_000;
const money = (cents) => (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
const shortKey = (k) => (!k ? "—" : k.length > 16 ? `${k.slice(0, 8)}…${k.slice(-6)}` : k);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const FAULT_TEXT = {
  processor_error: "Failure injection is on: the processor fails every charge (502).",
  crash_after_effect: "Failure injection is on: the server charges and then drops the connection without answering.",
  redis_down: "Failure injection is on: the Redis key store is not answering.",
};
const STORE_HINT = {
  redis: "Keys live in Redis with a lock and an owner token. Fast, but separate from the payment's database transaction.",
  postgres: "Keys live in Postgres, in the same transaction as the debit. Duplicates wait for the first request to commit.",
};

let config = { header: "Idempotency-Key" };

function newKey() {
  $("key").value = `pay_${crypto.randomUUID()}`;
}

function amountCents() {
  return Math.max(1, Math.round(Number($("amount").value || 0) * 100));
}

function currentBody(overrides = {}) {
  return { accountId: $("account").value, amountCents: amountCents(), description: $("description").value, ...overrides };
}

async function sendPayment(body) {
  const key = $("key").value;
  const started = performance.now();
  try {
    const res = await fetch("/payments", {
      method: "POST",
      headers: { "Content-Type": "application/json", [config.header]: key },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    log({ key, status: res.status, replayed: res.headers.get("Idempotent-Replayed") === "true", data, ms: performance.now() - started });
    return res.status;
  } catch {
    log({ key, status: 0, replayed: false, data: {}, ms: performance.now() - started });
    return 0;
  }
}

function sendParallel(n, body) {
  return Promise.all(Array.from({ length: n }, () => sendPayment(body)));
}

function classify({ status, replayed, data }) {
  const code = data?.error?.code;
  if (status === 0) return ["t-error", "dropped", "Connection dropped, no response"];
  if (replayed) return ["t-replay", `${status} replay`, `Stored response returned, no charge${data?.payment ? ` · ${data.payment.processorRef}` : ""}`];
  if (status === 201) return ["t-new", "201", `Charged · ${data.payment.processorRef}`];
  if (status === 409) return ["t-progress", "409", "Same key still in progress"];
  if (code === "idempotency_key_reused_with_different_payload") return ["t-reject", "422", "Key reused with a different body"];
  if (code === "insufficient_funds") return ["t-reject", "422", "Insufficient funds"];
  if (status === 502) return ["t-error", "502", "Processor failed, not cached"];
  if (status === 503) return ["t-error", "503", "Key store unavailable"];
  if (status >= 500) return ["t-error", String(status), code ?? "Server error"];
  return ["t-reject", String(status), code ?? "Rejected"];
}

function log(entry) {
  const [cls, label, text] = classify(entry);
  const tr = document.createElement("tr");
  tr.className = "flash";
  const cells = [
    new Date().toLocaleTimeString("en-GB", { hour12: false }),
    shortKey(entry.key),
    null,
    text,
    `${Math.round(entry.ms)} ms`,
  ];
  cells.forEach((value, i) => {
    const td = document.createElement("td");
    if (i === 2) {
      const tag = document.createElement("span");
      tag.className = `tag ${cls}`;
      tag.textContent = label;
      td.append(tag);
    } else {
      td.textContent = value;
    }
    if (i === 4) td.className = "num";
    tr.append(td);
  });
  $("log-body").prepend(tr);
  $("log-empty").hidden = true;
  scheduleRefresh();
}

let refreshTimer;
function scheduleRefresh() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(refresh, 80);
}

async function refresh() {
  const [stats, { accounts }, { payments }] = await Promise.all(
    ["/demo/stats", "/accounts", "/payments"].map((u) => fetch(u).then((r) => r.json())),
  );
  renderStats(stats);
  renderAccounts(accounts);
  renderPayments(payments);
}

function renderStats(stats) {
  $("m-charges").textContent = stats.processorCharges;
  $("m-keys").textContent = stats.uniqueKeysSeen;
  $("m-calls").textContent = stats.processorCalls;
  $("m-requests").textContent = stats.requestsReceived;
  const double = stats.duplicateCharges > 0;
  $("stat-charges").classList.toggle("bad", double);
  const verdict = $("verdict");
  if (double) {
    verdict.className = "verdict bad";
    verdict.textContent = `⚠ Double charge: ${stats.duplicateCharges} extra charge${stats.duplicateCharges === 1 ? "" : "s"} for keys that had already been paid.`;
  } else if (stats.processorCharges > 0) {
    verdict.className = "verdict ok";
    verdict.textContent = "✓ Every key was charged at most once.";
  } else {
    verdict.className = "verdict neutral";
    verdict.textContent = stats.requestsReceived ? "No money has moved yet." : "Send a payment to start.";
  }
}

function renderAccounts(accounts) {
  const select = $("account");
  const selected = select.value;
  select.replaceChildren(...accounts.map((a) => new Option(`${a.name} · ${money(a.balanceCents)}`, a.id)));
  select.value = selected || accounts[0]?.id;

  $("accounts").replaceChildren(
    ...accounts.map((a) => {
      const row = document.createElement("div");
      row.className = "balance-row";
      const name = document.createElement("span");
      name.className = "name";
      name.textContent = a.name;
      const id = document.createElement("small");
      id.textContent = a.id;
      name.append(id);
      const amount = document.createElement("span");
      amount.className = "amount";
      amount.textContent = money(a.balanceCents);
      const bar = document.createElement("div");
      bar.className = "bar";
      const fill = document.createElement("i");
      fill.style.width = `${Math.min(100, (a.balanceCents / INITIAL_BALANCE) * 100)}%`;
      bar.append(fill);
      row.append(name, amount, bar);
      return row;
    }),
  );
}

function renderPayments(payments) {
  const perKey = new Map();
  for (const p of payments) if (p.idempotencyKey) perKey.set(p.idempotencyKey, (perKey.get(p.idempotencyKey) ?? 0) + 1);
  $("payments").replaceChildren(
    ...payments.slice(0, 15).map((p) => {
      const tr = document.createElement("tr");
      if ((perKey.get(p.idempotencyKey) ?? 0) > 1) {
        tr.className = "dup";
        tr.title = "More than one payment with this key: a double charge";
      }
      for (const [text, cls] of [
        [shortKey(p.idempotencyKey), ""],
        [money(p.amountCents), "num"],
        [p.status, ""],
        [p.processorRef, ""],
      ]) {
        const td = tr.insertCell();
        td.textContent = text;
        if (cls) td.className = cls;
      }
      return tr;
    }),
  );
  $("payments-empty").hidden = payments.length > 0;
}

function renderConfig() {
  $("cfg-enabled").checked = config.idempotencyEnabled;
  $("cfg-proc-idem").checked = config.processorIdempotent;
  $(`store-${config.store}`).checked = true;
  $("store-hint").textContent = STORE_HINT[config.store];
  $("cfg-latency").value = config.processorLatencyMs;
  $("latency-value").textContent = `${config.processorLatencyMs} ms`;
  document.querySelector(`input[name="fault"][value="${config.faultMode}"]`).checked = true;

  const banner = $("fault-banner");
  banner.hidden = config.faultMode === "none";
  banner.textContent = FAULT_TEXT[config.faultMode] ?? "";

  const duration = (s) => (s >= 3600 ? `${s / 3600}h` : s >= 60 ? `${s / 60}m` : `${s}s`);
  const chips = [
    ["TTL", duration(config.ttlSeconds), "How long a finished response is remembered. A retry within this window gets a replay; after it, the same key is a new payment."],
    ["Lock TTL", duration(config.lockTtlSeconds), "How long a request in progress holds the key if it never finishes (for example, the server crashed)."],
    ["In flight", config.onInFlight, "What a duplicate gets while the first request is still running: reject answers 409, wait blocks and returns the replay."],
    ["Store down", `fail-${config.failMode}`, "What happens if the key store is unreachable: closed answers 503, open runs the payment without protection."],
    ["Header", config.header, "Name of the request header that carries the key."],
  ];
  $("env-chips").replaceChildren(
    ...chips.map(([label, value, help]) => {
      const chip = document.createElement("span");
      chip.className = "chip";
      chip.title = help;
      chip.textContent = label;
      const b = document.createElement("b");
      b.textContent = value;
      chip.append(b);
      return chip;
    }),
  );
}

async function loadConfig() {
  config = await fetch("/demo/config").then((r) => r.json());
  renderConfig();
}

async function updateConfig(patch) {
  config = await fetch("/demo/config", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  }).then((r) => r.json());
  renderConfig();
}

async function checkHealth() {
  try {
    const health = await fetch("/health").then((r) => r.json());
    $("h-postgres").className = `dot ${health.postgres === "ok" ? "ok" : "down"}`;
    $("h-redis").className = `dot ${health.redis === "ok" ? "ok" : "down"}`;
  } catch {
    $("h-postgres").className = "dot down";
    $("h-redis").className = "dot down";
  }
}

const scenarios = {
  async problem() {
    await updateConfig({ idempotencyEnabled: false, faultMode: "none" });
    newKey();
    await sendParallel(10, currentBody());
  },
  async fix() {
    await updateConfig({ idempotencyEnabled: true, faultMode: "none" });
    newKey();
    await sendParallel(10, currentBody());
  },
  async mismatch() {
    await updateConfig({ idempotencyEnabled: true, faultMode: "none" });
    newKey();
    await sendPayment(currentBody());
    await sleep(300);
    await sendPayment(currentBody({ amountCents: amountCents() + 100 }));
  },
};

document.querySelectorAll("[data-scenario]").forEach((button) => {
  button.onclick = async () => {
    const original = button.textContent;
    button.disabled = true;
    button.textContent = "Running…";
    try {
      await scenarios[button.dataset.scenario]();
    } finally {
      button.disabled = false;
      button.textContent = original;
    }
  };
});

$("new-key").onclick = newKey;
$("send").onclick = () => {
  newKey();
  sendPayment(currentBody());
};
$("retry").onclick = () => sendPayment(currentBody());
$("parallel").onclick = () => sendParallel(Math.max(2, Math.min(200, Number($("n").value) || 10)), currentBody());
$("other-amount").onclick = () => sendPayment(currentBody({ amountCents: amountCents() + 100 }));
$("clear-log").onclick = () => {
  $("log-body").replaceChildren();
  $("log-empty").hidden = false;
};
$("reset").onclick = async () => {
  await fetch("/demo/reset", { method: "POST" });
  $("clear-log").onclick();
  newKey();
  refresh();
};

const guide = $("guide");
guide.hidden = localStorage.getItem("guide-hidden") === "1";
$("toggle-guide").onclick = () => {
  guide.hidden = !guide.hidden;
  localStorage.setItem("guide-hidden", guide.hidden ? "1" : "0");
};

$("cfg-enabled").onchange = (e) => updateConfig({ idempotencyEnabled: e.target.checked });
$("cfg-proc-idem").onchange = (e) => updateConfig({ processorIdempotent: e.target.checked });
document.querySelectorAll('input[name="store"]').forEach((el) => (el.onchange = () => updateConfig({ store: el.value })));
document.querySelectorAll('input[name="fault"]').forEach((el) => (el.onchange = () => updateConfig({ faultMode: el.value })));
$("cfg-latency").oninput = (e) => ($("latency-value").textContent = `${e.target.value} ms`);
$("cfg-latency").onchange = (e) => updateConfig({ processorLatencyMs: Number(e.target.value) });

newKey();
await Promise.all([loadConfig(), refresh(), checkHealth()]);
setInterval(checkHealth, 5000);
setInterval(refresh, 3000);
