// A fake `paseo` executable for the stage-3 tests, placed first on the PATH the plugin hands to its
// CLI calls. It records each call's argument list and environment and answers as told: Paseo's
// `--json` output for `schedule create`, `schedule ls` and `schedule delete`, a failure with Paseo's
// error shape, output that is no JSON, output over any sane buffer, or no answer at all. The plugin's
// real `execFile` call runs it. It keeps Paseo's schedules in `schedules.json`: `create` adds one,
// `delete` removes one, `ls` prints them all, `inspect` prints one in full. Unlike Paseo's `ls`,
// every row also carries the schedule's prompt, so a prompt passed on to an agent would show.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** How the fake answers one subcommand. */
export type CliAnswer =
  /**
   * As Paseo: `create` adds a schedule and prints its row with a new ID, `ls` prints every row,
   * `delete` removes the schedule (an unknown ID too) and prints `{ id, status: "deleted" }`. With
   * `delayMs`, the answer comes that much later, from the schedules as they were when the call began.
   */
  | { kind: "paseo"; delayMs?: number }
  /** Prints `stdout` and `stderr` as given and exits with `code`. */
  | { kind: "exit"; code: number; stdout?: string; stderr?: string }
  /** Never answers and never exits by itself. */
  | { kind: "hang" }
  /** Prints `bytes` bytes of output and exits 0. */
  | { kind: "flood"; bytes: number }
  /** `create` only: adds the schedule as Paseo would, then fails as `then` says (exit 0 for "not-json" and "no-id"). */
  | { kind: "created-then"; then: "hang" | "not-json" | "no-id" | "exit" }
  /**
   * `create` only: never answers, and Paseo makes the schedule only later: it appears in the list
   * right after the next `ls` has printed, as when the daemon finishes a create the CLI gave up on.
   */
  | { kind: "late" };

/**
 * One schedule as the fake keeps it: the fields of Paseo's `ScheduleRow` that `ls` prints (plus the
 * prompt, which Paseo's `ls` leaves out), and the parts of its `StoredSchedule` that `inspect` adds.
 */
export interface ScheduleRow {
  id: string;
  name: string | null;
  cadence: string;
  target: string;
  status: "active" | "paused" | "completed";
  nextRunAt: string | null;
  lastRunAt: string | null;
  prompt: string;
  /** For `inspect`: the working directory, mode and creation time. */
  cwd: string;
  mode: string | null;
  createdAt: string;
}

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
const store = path.join(dir, "schedules.json");
const schedules = JSON.parse(fs.readFileSync(store, "utf8"));
const sub = argv[0] === "schedule" ? argv[1] : "other";
const lateFile = path.join(dir, "late.json");
const LS_FIELDS = ["id", "name", "cadence", "target", "status", "nextRunAt", "lastRunAt", "prompt"];
const pick = (s) => Object.fromEntries(LS_FIELDS.map((k) => [k, s[k]]));
function stored(s) {
  const cadence = /^cron:(.+?)(?: \(([^()]+)\))?$/.exec(s.cadence);
  const provider = /^new-agent:([^/]+)(?:\/(.+))?$/.exec(s.target);
  return {
    id: s.id,
    name: s.name,
    prompt: s.prompt,
    cadence: { type: "cron", expression: cadence[1], ...(cadence[2] ? { timezone: cadence[2] } : {}) },
    target: {
      type: "new-agent",
      config: { provider: provider[1], ...(provider[2] ? { model: provider[2] } : {}), cwd: s.cwd, ...(s.mode ? { modeId: s.mode } : {}), archiveOnFinish: false },
    },
    status: s.status,
    createdAt: s.createdAt,
    updatedAt: s.createdAt,
    nextRunAt: s.nextRunAt,
    lastRunAt: s.lastRunAt,
    pausedAt: null,
    expiresAt: null,
    maxRuns: null,
    runs: [],
  };
}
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
  const then = answer.kind === "created-then" ? answer.then : null;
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
  const kept = { ...row, prompt: argv[argv.length - 1], cwd: value("--cwd"), mode: value("--mode") || null, createdAt: plan.now };
  if (answer.kind === "late") fs.writeFileSync(lateFile, JSON.stringify(kept));
  else fs.writeFileSync(store, JSON.stringify([...schedules, kept]));
  if (then === "hang" || answer.kind === "late") setInterval(() => {}, 1 << 30);
  else if (then === "not-json") process.stdout.write("Created schedule " + id + "\n");
  else if (then === "no-id") process.stdout.write(JSON.stringify({ ...row, id: undefined }) + "\n");
  else if (then === "exit") process.stderr.write(JSON.stringify({ error: { code: "SCHEDULE_CREATE_FAILED", message: "x" } }), () => process.exit(1));
  else process.stdout.write(JSON.stringify(row, null, 2) + "\n");
} else if (sub === "ls") {
  const out = JSON.stringify(schedules.map(pick), null, 2) + "\n";
  setTimeout(() => process.stdout.write(out, () => {
    // A create the CLI gave up on lands now, after this list was printed.
    if (!fs.existsSync(lateFile)) return;
    const late = JSON.parse(fs.readFileSync(lateFile, "utf8"));
    fs.rmSync(lateFile);
    fs.writeFileSync(store, JSON.stringify([...JSON.parse(fs.readFileSync(store, "utf8")), late]));
  }), answer.delayMs || 0);
} else if (sub === "inspect") {
  const found = schedules.find((s) => s.id === argv[2]);
  if (!found) {
    process.stderr.write(JSON.stringify({ error: { code: "SCHEDULE_INSPECT_FAILED", message: "Schedule not found" } }));
    process.exit(1);
  }
  process.stdout.write(JSON.stringify(stored(found), null, 2) + "\n");
} else if (sub === "delete") {
  fs.writeFileSync(store, JSON.stringify(schedules.filter((s) => s.id !== argv[2])));
  process.stdout.write(JSON.stringify({ id: argv[2], status: "deleted" }) + "\n");
} else {
  process.stderr.write(JSON.stringify({ error: { code: "UNKNOWN", message: "unknown command" } }));
  process.exit(1);
}
`;

/** Puts a fake `paseo` into `<dir>/bin` and returns how to steer and read it. */
export function installFakePaseo(dir: string, now = "2026-12-05T10:00:00.000Z") {
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  const executable = join(bin, "paseo");
  writeFileSync(executable, `#!${process.execPath}\n${SCRIPT}`);
  chmodSync(executable, 0o755);
  const planFile = join(bin, "plan.json");
  const callsFile = join(bin, "calls.jsonl");
  const storeFile = join(bin, "schedules.json");
  const plan: Record<string, CliAnswer | string> = {
    create: { kind: "paseo" },
    ls: { kind: "paseo" },
    inspect: { kind: "paseo" },
    delete: { kind: "paseo" },
    now,
  };
  writeFileSync(planFile, JSON.stringify(plan));
  writeFileSync(storeFile, "[]");
  const schedules = (): ScheduleRow[] => JSON.parse(readFileSync(storeFile, "utf8")) as ScheduleRow[];
  const keep = (rows: ScheduleRow[]) => writeFileSync(storeFile, JSON.stringify(rows));
  return {
    bin,
    /** The PATH with the fake first. */
    path: `${bin}:${process.env.PATH ?? ""}`,
    /** How the fake answers `schedule <sub>` from now on. */
    answer(sub: "create" | "ls" | "inspect" | "delete", answer: CliAnswer) {
      plan[sub] = answer;
      writeFileSync(planFile, JSON.stringify(plan));
    },
    /** The creation time Paseo gives the schedules created from now on. */
    setNow(iso: string) {
      plan.now = iso;
      writeFileSync(planFile, JSON.stringify(plan));
    },
    /** Paseo's schedules as the fake keeps them, with their prompts. */
    schedules,
    /** Adds a schedule to Paseo's, as the owner would in the app; returns its row. */
    add(row: Partial<ScheduleRow> & { id: string }): ScheduleRow {
      const full: ScheduleRow = {
        name: null,
        cadence: "cron:0 7 * * *",
        target: "new-agent:claude",
        status: "active",
        nextRunAt: "2026-12-06T07:00:00.000Z",
        lastRunAt: null,
        prompt: "The owner's own prompt, never for agents",
        cwd: "/projects/alpha",
        mode: null,
        createdAt: now,
        ...row,
      };
      keep([...schedules(), full]);
      return full;
    },
    /** Changes a schedule as Paseo would, for example to `status: "completed"`. */
    change(id: string, over: Partial<ScheduleRow>) {
      keep(schedules().map((s) => (s.id === id ? { ...s, ...over } : s)));
    },
    /** Removes a schedule behind the plugin's back, as a delete in the app would. */
    remove(id: string) {
      keep(schedules().filter((s) => s.id !== id));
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
