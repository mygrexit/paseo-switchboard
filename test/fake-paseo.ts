// A fake `paseo` executable for the stage-3 tests, placed first on the PATH the plugin hands to its
// CLI calls. It records each call's argument list and environment and answers as told: Paseo's
// `--json` output for `schedule create` and `schedule delete`, a failure with Paseo's error shape,
// output that is no JSON, output over any sane buffer, or no answer at all. The plugin's real
// `execFile` call runs it.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** How the fake answers one subcommand. */
export type CliAnswer =
  /** As Paseo: `create` prints a schedule row with a new ID, `delete` prints `{ id, status: "deleted" }`. */
  | { kind: "paseo" }
  /** Prints `stdout` and `stderr` as given and exits with `code`. */
  | { kind: "exit"; code: number; stdout?: string; stderr?: string }
  /** Never answers and never exits by itself. */
  | { kind: "hang" }
  /** Prints `bytes` bytes of output and exits 0. */
  | { kind: "flood"; bytes: number };

export interface CliCall {
  argv: string[];
  env: Record<string, string>;
}

const SCRIPT = String.raw`
const fs = require("node:fs");
const path = require("node:path");
const dir = __dirname;
const argv = process.argv.slice(2);
fs.appendFileSync(path.join(dir, "calls.jsonl"), JSON.stringify({ argv, env: process.env }) + "\n");
const plan = JSON.parse(fs.readFileSync(path.join(dir, "plan.json"), "utf8"));
const sub = argv[0] === "schedule" ? argv[1] : "other";
const answer = plan[sub] || { kind: "exit", code: 1, stderr: JSON.stringify({ error: { code: "UNKNOWN", message: "unknown command" } }) };
function value(flag) {
  const end = argv.indexOf("--");
  const i = argv.indexOf(flag);
  return i >= 0 && (end < 0 || i < end) ? argv[i + 1] : undefined;
}
if (answer.kind === "hang") {
  setInterval(() => {}, 1 << 30);
} else if (answer.kind === "flood") {
  process.stdout.write("x".repeat(answer.bytes), () => process.exit(0));
} else if (answer.kind === "exit") {
  process.stderr.write(answer.stderr || "");
  process.stdout.write(answer.stdout || "", () => process.exit(answer.code));
} else if (sub === "create") {
  const counter = path.join(dir, "counter");
  const n = (fs.existsSync(counter) ? Number(fs.readFileSync(counter, "utf8")) : 0) + 1;
  fs.writeFileSync(counter, String(n));
  const id = (0xa0000000 + n).toString(16);
  const tz = value("--timezone");
  const row = {
    id,
    name: value("--name") || null,
    cadence: "cron:" + value("--cron") + (tz ? " (" + tz + ")" : ""),
    target: "new-agent:" + value("--provider"),
    status: "active",
    nextRunAt: "2026-12-06T09:00:00.000Z",
    lastRunAt: null,
  };
  process.stdout.write(JSON.stringify(row, null, 2) + "\n");
} else if (sub === "delete") {
  process.stdout.write(JSON.stringify({ id: argv[2], status: "deleted" }) + "\n");
} else {
  process.stderr.write(JSON.stringify({ error: { code: "UNKNOWN", message: "unknown command" } }));
  process.exit(1);
}
`;

/** Puts a fake `paseo` into `<dir>/bin` and returns how to steer and read it. */
export function installFakePaseo(dir: string) {
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  const executable = join(bin, "paseo");
  writeFileSync(executable, `#!${process.execPath}\n${SCRIPT}`);
  chmodSync(executable, 0o755);
  const planFile = join(bin, "plan.json");
  const callsFile = join(bin, "calls.jsonl");
  const plan: Record<string, CliAnswer> = { create: { kind: "paseo" }, delete: { kind: "paseo" } };
  writeFileSync(planFile, JSON.stringify(plan));
  return {
    bin,
    /** The PATH with the fake first. */
    path: `${bin}:${process.env.PATH ?? ""}`,
    /** How the fake answers `schedule <sub>` from now on. */
    answer(sub: "create" | "delete", answer: CliAnswer) {
      plan[sub] = answer;
      writeFileSync(planFile, JSON.stringify(plan));
    },
    /** Every call so far, in order. */
    calls(): CliCall[] {
      if (!existsSync(callsFile)) return [];
      return readFileSync(callsFile, "utf8")
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => JSON.parse(line) as CliCall);
    },
  };
}

export type FakePaseo = ReturnType<typeof installFakePaseo>;
