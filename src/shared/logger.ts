import { styleText } from "node:util";

type Color = Parameters<typeof styleText>[0];
export type LogLevel = "silent" | "error" | "warn" | "info";

const RANK: Record<LogLevel, number> = { silent: 0, error: 1, warn: 2, info: 3 };

let level: LogLevel = (process.env.LOG_LEVEL as LogLevel | undefined) ?? (process.env.VITEST ? "warn" : "info");

export const paint = (color: Color, text: string) => styleText(color, text);

const time = () => paint("gray", new Date().toLocaleTimeString("en-GB", { hour12: false }));

export const logger = {
  setLevel(next: LogLevel) {
    level = next;
  },
  info(message: string) {
    if (RANK[level] >= RANK.info) console.log(`${time()} ${message}`);
  },
  warn(message: string) {
    if (RANK[level] >= RANK.warn) console.warn(`${time()} ${paint(["yellow", "bold"], "WARN")} ${paint("yellow", message)}`);
  },
  error(message: string, err?: unknown) {
    if (RANK[level] < RANK.error) return;
    console.error(`${time()} ${paint(["red", "bold"], "ERROR")} ${paint("red", message)}`);
    if (err) console.error(err);
  },
};

export function shortKey(key: string | undefined): string {
  if (!key) return "";
  return key.length > 16 ? `${key.slice(0, 8)}…${key.slice(-6)}` : key;
}

export function banner(lines: [string, string][], title: string, url: string) {
  const width = Math.max(...lines.map(([k, v]) => k.length + v.length + 3), title.length, url.length) + 4;
  const bar = "─".repeat(width);
  const row = (raw: string, styled: string) => `${paint("gray", "│")}  ${styled}${" ".repeat(width - raw.length - 2)}${paint("gray", "│")}`;
  const out = [
    paint("gray", `╭${bar}╮`),
    row(title, paint(["bold", "cyan"], title)),
    row(url, paint(["underline", "green"], url)),
    row("", ""),
    ...lines.map(([k, v]) => row(`${k}   ${v}`, `${paint("gray", k)}   ${paint("white", v)}`)),
    paint("gray", `╰${bar}╯`),
  ];
  console.log(out.join("\n"));
}
