// A fake `paseo` executable for the stage-3 tests, placed first on the PATH the plugin hands to its
// CLI calls. It records each call's argument list and environment and answers as told: Paseo's
// `--json` output for `schedule create`, `schedule ls` and `schedule delete`, a failure with Paseo's
// error shape, output that is no JSON, output over any sane buffer, or no answer at all. The plugin's
// real `execFile` call runs it. It keeps Paseo's schedules in `schedules.json`: `create` adds one,
// `delete` removes one, `ls` prints them all, `inspect` prints one in full. Unlike Paseo's `ls`,
// every row also carries the schedule's prompt, so a prompt passed on to an agent would show, and
// errors are printed on one line, not pretty-printed. Facts in `docs/agents/paseo-facts.md`.
//
// What blocker tests rely on, as in Paseo 0.18.2 (CLI = `packages/cli/src/commands/schedule/`,
// daemon = `packages/server/src/server/`):
// - Name and prompt: `create` keeps both trimmed at both ends and otherwise as given; a blank name is
//   none (CLI shared.ts:159 and :236 in `parseScheduleCreateInput`; daemon schedule/service.ts:68-89
//   `trimOptionalName`, `normalizePrompt`, used at :359-366). Every `create` makes a new schedule,
//   whatever its name (CLI create.ts:55 calls the daemon's plain `create`, not the MCP tools'
//   `createOrReplace`).
// - The list: `ls` prints every schedule that targets a new agent in one answer, unpaged, in
//   creation order (CLI ls.ts:18-24; daemon session/schedule/schedule-session.ts:97-110,
//   schedule/store.ts:142-171).
// - A create the CLI gave up on: the daemon carries it out all the same; nothing cancels it when the
//   CLI goes away (schedule-session.ts:67-95). `late` and `inProcessPaseo` stand in for that.
// - A delete answers `{ id, status: "deleted" }`, for an unknown ID too (CLI delete.ts:30-41; daemon
//   schedule/store.ts:257 removes the file with `force`).
import childProcess from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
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
    name: (value("--name") || "").trim() || null,
    cadence: "cron:" + value("--cron") + (tz ? " (" + tz + ")" : ""),
    target: "new-agent:" + value("--provider"),
    status: "active",
    nextRunAt: "2026-12-06T09:00:00.000Z",
    lastRunAt: null,
  };
  const kept = { ...row, prompt: argv[argv.length - 1].trim(), cwd: value("--cwd"), mode: value("--mode") || null, createdAt: plan.now };
  if (answer.kind === "late") fs.writeFileSync(lateFile, JSON.stringify(kept));
  else fs.writeFileSync(store, JSON.stringify([...schedules, kept]));
  if (then === "hang" || answer.kind === "late") setInterval(() => {}, 1 << 30);
  else if (then === "not-json") process.stdout.write("Created schedule " + id + "\n");
  else if (then === "no-id") process.stdout.write(JSON.stringify({ ...row, id: undefined }) + "\n");
  else if (then === "exit") process.stderr.write(JSON.stringify({ error: { code: "SCHEDULE_CREATE_FAILED", message: "x" } }), () => process.exit(1));
  else process.stdout.write(JSON.stringify(row, null, 2) + "\n");
} else if (sub === "ls") {
  const shown = argv.includes("--all") ? schedules : schedules.filter((s) => s.target.startsWith("new-agent:"));
  const out = JSON.stringify(shown.map(pick), null, 2) + "\n";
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

/** How the in-process fake answers one call, chosen when the call begins. */
export type InProcessAnswer =
  /** As Paseo, like `{ kind: "paseo" }` above. */
  | "paseo"
  /** Fails with Paseo's error shape and exit code 1, without effect. */
  | "exit"
  /** `create` only: makes the schedule, then fails with exit code 1, like `created-then` "exit". */
  | "made-then-exit";

/** One `paseo` call of the in-process fake. */
export interface InProcessCall {
  argv: string[];
  answer: InProcessAnswer;
  /** The plugin's time limit for the call, from `execFile`'s `timeout`. */
  timeoutMs: number;
  /** The CLI gave up on the call at its time limit; Paseo may still carry it out. */
  killed: boolean;
  /** Paseo carried the call out (or refused it); it has no further effect. */
  done: boolean;
  /** When the CLI started, on the fake's clock: the CLI sets a schedule's expiry from it. */
  startedAt: string;
}

type ExecFileCallback = (error: Error | null, stdout: string, stderr: string) => void;

/**
 * The fake `paseo` inside the test process, for tests that must decide when each CLI call answers:
 * it stands in for `execFile("paseo", …)` and keeps Paseo's schedules in memory with the answers of
 * the executable above. `begin` is called as each call starts (after `call.answer` may be set by it)
 * and resolves when the call is to answer. A call whose `timeout` passes first (on whatever clock
 * `setTimeout` runs) ends as the CLI's kill does; Paseo carries it out when it is released, or when
 * `carryOut` is called.
 */
export function inProcessPaseo(hooks: { now(): string; begin(call: InProcessCall): Promise<void> }) {
  const schedules: Array<ScheduleRow & { expiresAt: string | null }> = [];
  const calls: InProcessCall[] = [];
  let counter = 0;
  const LS_FIELDS = ["id", "name", "cadence", "target", "status", "nextRunAt", "lastRunAt", "prompt"] as const;
  const failed = (code: string) => ({ code: 1, stdout: "", stderr: JSON.stringify({ error: { code, message: "failed" } }) });

  function value(argv: string[], flag: string): string | undefined {
    const end = argv.indexOf("--");
    const i = argv.indexOf(flag);
    return i >= 0 && (end < 0 || i < end) ? argv[i + 1] : undefined;
  }

  /** Paseo carries the call out once; its output and exit code. */
  function carryOut(call: InProcessCall): { code: number; stdout: string; stderr: string } {
    const argv = call.argv;
    const sub = argv[0] === "schedule" ? argv[1] : "other";
    if (call.done || call.answer === "exit") {
      call.done = true;
      return failed("SCHEDULE_FAILED");
    }
    call.done = true;
    if (sub === "create") {
      counter++;
      const id = (0xa0000000 + counter).toString(16);
      const tz = value(argv, "--timezone");
      const seconds = /^(\d+)s$/.exec(value(argv, "--expires-in") ?? "")?.[1];
      const row = {
        id,
        name: value(argv, "--name")?.trim() || null,
        cadence: `cron:${value(argv, "--cron")}${tz ? ` (${tz})` : ""}`,
        target: `new-agent:${value(argv, "--provider")}`,
        status: "active" as const,
        nextRunAt: "2026-12-06T09:00:00.000Z",
        lastRunAt: null,
        prompt: argv[argv.length - 1]!.trim(),
        cwd: value(argv, "--cwd") ?? "",
        mode: value(argv, "--mode") ?? null,
        createdAt: hooks.now(),
        expiresAt: seconds === undefined ? null : new Date(Date.parse(call.startedAt) + Number(seconds) * 1000).toISOString(),
      };
      schedules.push(row);
      if (call.answer === "made-then-exit") return failed("SCHEDULE_CREATE_FAILED");
      const { prompt: _p, cwd: _c, mode: _m, createdAt: _a, expiresAt: _e, ...printed } = row;
      return { code: 0, stdout: `${JSON.stringify(printed, null, 2)}\n`, stderr: "" };
    }
    if (sub === "ls") {
      const shown = argv.includes("--all") ? schedules : schedules.filter((s) => s.target.startsWith("new-agent:"));
      const rows = shown.map((s) => Object.fromEntries(LS_FIELDS.map((k) => [k, s[k]])));
      return { code: 0, stdout: `${JSON.stringify(rows, null, 2)}\n`, stderr: "" };
    }
    if (sub === "inspect") {
      const found = schedules.find((s) => s.id === argv[2]);
      if (!found) return failed("SCHEDULE_INSPECT_FAILED");
      const cadence = /^cron:(.+?)(?: \(([^()]+)\))?$/.exec(found.cadence)!;
      const provider = /^new-agent:([^/]+)(?:\/(.+))?$/.exec(found.target)!;
      const full = {
        id: found.id,
        name: found.name,
        prompt: found.prompt,
        cadence: { type: "cron", expression: cadence[1], ...(cadence[2] ? { timezone: cadence[2] } : {}) },
        target: {
          type: "new-agent",
          config: { provider: provider[1], ...(provider[2] ? { model: provider[2] } : {}), cwd: found.cwd, ...(found.mode ? { modeId: found.mode } : {}), archiveOnFinish: false },
        },
        status: found.status,
        createdAt: found.createdAt,
        updatedAt: found.createdAt,
        nextRunAt: found.nextRunAt,
        lastRunAt: found.lastRunAt,
        pausedAt: null,
        expiresAt: found.expiresAt,
        maxRuns: null,
        runs: [],
      };
      return { code: 0, stdout: `${JSON.stringify(full, null, 2)}\n`, stderr: "" };
    }
    if (sub === "delete") {
      const i = schedules.findIndex((s) => s.id === argv[2]);
      if (i >= 0) schedules.splice(i, 1);
      return { code: 0, stdout: `${JSON.stringify({ id: argv[2], status: "deleted" })}\n`, stderr: "" };
    }
    return failed("UNKNOWN");
  }

  function execFile(args: readonly string[], options: { timeout?: number }, callback: ExecFileCallback) {
    const call: InProcessCall = {
      argv: [...args],
      answer: "paseo",
      timeoutMs: options.timeout ?? 0,
      killed: false,
      done: false,
      startedAt: hooks.now(),
    };
    calls.push(call);
    let answered = false;
    // As `execFile` with `timeout` and `killSignal: "SIGKILL"`.
    const timer =
      call.timeoutMs > 0
        ? setTimeout(() => {
            if (answered) return;
            answered = true;
            call.killed = true;
            callback(Object.assign(new Error("Command failed"), { killed: true, signal: "SIGKILL", code: null }), "", "");
          }, call.timeoutMs)
        : undefined;
    void hooks.begin(call).then(() => {
      const result = carryOut(call);
      if (answered) return;
      answered = true;
      clearTimeout(timer);
      if (result.code === 0) callback(null, result.stdout, result.stderr);
      else callback(Object.assign(new Error("Command failed"), { code: result.code, killed: false, signal: null }), result.stdout, result.stderr);
    });
    return { pid: 0 };
  }

  return {
    /** Paseo's schedules, with their prompts and expiry. */
    schedules,
    /** Every call so far, in order. */
    calls,
    /** Paseo carries out a call the CLI gave up on, now. */
    carryOut,
    /** As Paseo once time passed: every schedule whose expiry is at or before `now` is completed. */
    expire(now: string) {
      for (const s of schedules) if (s.expiresAt !== null && Date.parse(s.expiresAt) <= Date.parse(now)) s.status = "completed";
    },
    /**
     * Puts the fake in place of `execFile` for every `paseo` call of this process, and returns how
     * to put the real one back. Other programs still run.
     */
    install(): () => void {
      const real = childProcess.execFile;
      const fake = (file: string, args: readonly string[], options: { timeout?: number }, callback: ExecFileCallback) =>
        file === "paseo" ? execFile(args, options, callback) : (real as (...a: unknown[]) => unknown)(file, args, options, callback);
      (childProcess as { execFile: unknown }).execFile = fake;
      syncBuiltinESMExports();
      return () => {
        (childProcess as { execFile: unknown }).execFile = real;
        syncBuiltinESMExports();
      };
    },
  };
}

export type InProcessPaseo = ReturnType<typeof inProcessPaseo>;
