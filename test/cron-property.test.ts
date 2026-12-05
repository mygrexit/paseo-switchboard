// The minimum-interval check on generated schedules (#47, #88): `POST /schedules` is refused for a
// too-short interval or a cron expression without a first run exactly when the run times found by a
// plain reference say so, and accepted otherwise. The reference re-states the glossary ("Minimum
// interval") and Paseo's scheduler: it steps minute by minute from the first whole minute after the
// request to the expiry plus the CLI's time limit, reads each minute's wall clock in the schedule's
// time zone (UTC without one) with `Intl.DateTimeFormat`, so a wall-clock hour repeated when summer
// time ends counts twice, and collects the minutes the expression matches. Without a run before the
// request time plus the expiry the schedule never runs, whatever runs follow; otherwise no two of
// the collected runs may be closer than the minimum. It does not use the plugin's code.
//
// Each case gets a project and agent of its own, so that one plugin serves every case. Besides
// random values, the generator places requests shortly before a change of a zone's offset with the
// expression's hour at that change, sets the minimum interval to the smallest gap between the runs
// plus -1, 0 or 1 minute, and cuts the window to start (the request on the minute of a run) or end
// exactly on a run: the minimum interval's window ends on it, or the expiry falls on it or a second
// after it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fc from "fast-check";
import { propertyOptions } from "./property";
import { addAgent, waitFor } from "./stage2";
import { MINUTE, VALID, creates, ready } from "./stage3";

/** The CLI's time limit the plugin runs with here; the minimum interval's window reaches this far past the expiry. */
const CLI_MS = 90_000;
const HOUR = 60 * MINUTE;

// ---------------------------------------------------------------------------------------------
// Cron expressions, built from parts so the reference knows each field's values without parsing.
// Paseo's grammar: five fields; each a list of numbers, `*`, ranges `a-b`, each of the last two
// optionally with a step `/n`. A field whose text starts with `*` is a wildcard; when the day of
// month or the day of week is one, both day fields must match, otherwise either does.

interface Bounds {
  min: number;
  max: number;
}
const MINUTES: Bounds = { min: 0, max: 59 };
const HOURS: Bounds = { min: 0, max: 23 };
const DAYS: Bounds = { min: 1, max: 31 };
const MONTHS: Bounds = { min: 1, max: 12 };
const WEEKDAYS: Bounds = { min: 0, max: 6 };

type Part = { kind: "number"; value: number } | { kind: "star"; step: number | null } | { kind: "range"; from: number; to: number; step: number | null };

interface Field {
  text: string;
  wildcard: boolean;
  values: ReadonlySet<number>;
}

function fieldOf(parts: Part[], bounds: Bounds): Field {
  const values = new Set<number>();
  const add = (from: number, to: number, step: number) => {
    for (let v = from; v <= to; v += step) values.add(v);
  };
  const texts = parts.map((part) => {
    if (part.kind === "number") {
      values.add(part.value);
      return String(part.value);
    }
    const by = part.step === null ? "" : `/${part.step}`;
    if (part.kind === "star") {
      add(bounds.min, bounds.max, part.step ?? 1);
      return `*${by}`;
    }
    add(part.from, part.to, part.step ?? 1);
    return `${part.from}-${part.to}${by}`;
  });
  return { text: texts.join(","), wildcard: parts[0]!.kind === "star", values };
}

/** How often each kind of part comes up, how often `*` and ranges have a step, and how often the field is a list. */
interface Weights {
  number: number;
  star: number;
  range: number;
  step: number;
  list: number;
}

/** One field: a single part, or a list of two or three, against a weight of 6. Steps against a weight of 3. */
function field(bounds: Bounds, weights: Weights, number = fc.integer(bounds)) {
  const step = fc.oneof(
    { arbitrary: fc.constant(null), weight: 3 },
    { arbitrary: fc.integer({ min: 1, max: bounds.max - bounds.min + 1 }), weight: weights.step },
  );
  const part: fc.Arbitrary<Part> = fc.oneof(
    { arbitrary: number.map((value): Part => ({ kind: "number", value })), weight: weights.number },
    { arbitrary: step.map((s): Part => ({ kind: "star", step: s })), weight: weights.star },
    {
      arbitrary: fc
        .tuple(fc.integer(bounds), fc.integer(bounds), step)
        .map(([a, b, s]): Part => ({ kind: "range", from: Math.min(a, b), to: Math.max(a, b), step: s })),
      weight: weights.range,
    },
  );
  const parts = fc.oneof(
    { arbitrary: part.map((p) => [p]), weight: 6 },
    { arbitrary: fc.array(part, { minLength: 2, maxLength: 3 }), weight: weights.list },
  );
  return parts.map((p) => fieldOf(p, bounds));
}

/** Hours near the changes of summer time come up more often. */
const hour = fc.oneof({ arbitrary: fc.integer({ min: 0, max: 3 }), weight: 2 }, { arbitrary: fc.integer(HOURS), weight: 2 });
/** Days of month that some months lack come up more often. */
const dayOfMonth = fc.oneof({ arbitrary: fc.constantFrom(1, 28, 29, 30, 31), weight: 1 }, { arbitrary: fc.integer(DAYS), weight: 2 });

const cron = fc.tuple(
  field(MINUTES, { number: 10, star: 2, range: 1, step: 3, list: 2 }),
  field(HOURS, { number: 6, star: 3, range: 2, step: 3, list: 2 }, hour),
  field(DAYS, { number: 1, star: 10, range: 1, step: 1, list: 1 }, dayOfMonth),
  field(MONTHS, { number: 1, star: 12, range: 1, step: 1, list: 1 }),
  field(WEEKDAYS, { number: 2, star: 10, range: 2, step: 1, list: 1 }),
);
type Cron = [Field, Field, Field, Field, Field];

// ---------------------------------------------------------------------------------------------
// Reference: the run times, minute by minute.

const WEEKDAY = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 } as const;

function wallClock(timeZone: string | undefined) {
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone: timeZone ?? "UTC",
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    weekday: "short",
  });
  return (ms: number) => {
    const parts: Record<string, string> = {};
    for (const part of format.formatToParts(ms)) parts[part.type] = part.value;
    return {
      year: Number(parts.year),
      minute: Number(parts.minute),
      hour: Number(parts.hour),
      day: Number(parts.day),
      month: Number(parts.month),
      weekday: WEEKDAY[parts.weekday as keyof typeof WEEKDAY],
    };
  };
}

/** The minutes the expression matches, from the first whole minute after `fromMs` up to and including `untilMs`. */
function runTimes([minute, hourField, day, month, weekday]: Cron, timeZone: string | undefined, fromMs: number, untilMs: number): number[] {
  const read = wallClock(timeZone);
  const either = !(day.wildcard || weekday.wildcard);
  const runs: number[] = [];
  for (let ms = Math.floor(fromMs / MINUTE) * MINUTE + MINUTE; ms <= untilMs; ms += MINUTE) {
    const at = read(ms);
    const dom = day.values.has(at.day);
    const dow = weekday.values.has(at.weekday);
    if (!(either ? dom || dow : dom && dow)) continue;
    if (minute.values.has(at.minute) && hourField.values.has(at.hour) && month.values.has(at.month)) runs.push(ms);
  }
  return runs;
}

/** Whether two runs fall on the same wall-clock time, as when summer time ends. Only runs next to a change of offset are read. */
function twice(runs: readonly number[], timeZone: string | undefined): boolean {
  const changes = changesOf(timeZone);
  const read = wallClock(timeZone);
  const seen = new Set<string>();
  for (const ms of runs) {
    if (!changes.some((change) => Math.abs(ms - change) <= 3 * HOUR)) continue;
    const at = read(ms);
    const key = `${at.year}-${at.month}-${at.day} ${at.hour}:${at.minute}`;
    if (seen.has(key)) return true;
    seen.add(key);
  }
  return false;
}

/**
 * What the glossary says of a request at `now` with `expiry` seconds: never without a run before the
 * earliest moment the schedule can expire, whatever runs follow; else too close when two of the runs
 * up to the expiry plus the CLI's time limit (`runs`, in order) are closer than the minimum.
 */
function verdict(runs: readonly number[], now: number, expiry: number, minIntervalMinutes: number): "ok" | "too-close" | "never" {
  const first = runs[0];
  if (first === undefined || first >= now + expiry * 1000) return "never";
  const smallest = smallestGap(runs);
  return smallest !== null && smallest < minIntervalMinutes ? "too-close" : "ok";
}

/** The smallest gap between two runs, in minutes; null with fewer than two runs. */
function smallestGap(runs: readonly number[]): number | null {
  let smallest: number | null = null;
  for (let i = 1; i < runs.length; i++) smallest = Math.min(smallest ?? Infinity, (runs[i]! - runs[i - 1]!) / MINUTE);
  return smallest;
}

// ---------------------------------------------------------------------------------------------
// Time zones, and the instants in 2026 and 2027 at which their offset from UTC changes.

const TIME_ZONES = [
  undefined,
  "UTC",
  "Europe/Berlin",
  "Europe/London",
  "America/New_York",
  "America/St_Johns",
  "America/Santiago",
  "Australia/Sydney",
  "Australia/Lord_Howe",
  "Pacific/Chatham",
  "Africa/Casablanca",
  "Asia/Tokyo",
  "Asia/Kolkata",
  "Asia/Kathmandu",
];
const YEARS = { from: Date.UTC(2026, 0, 1), to: Date.UTC(2028, 0, 1) };

/** The zone's offset from UTC at `ms`, in minutes. */
function offsetAt(read: ReturnType<typeof wallClock>, ms: number): number {
  const at = read(ms);
  return (Date.UTC(at.year, at.month - 1, at.day, at.hour, at.minute) - Math.floor(ms / MINUTE) * MINUTE) / MINUTE;
}

const changesCache = new Map<string, number[]>();
/** The first minute of each new offset, found hour by hour and then narrowed to the minute. */
function changesOf(timeZone: string | undefined): number[] {
  if (timeZone === undefined) return [];
  const cached = changesCache.get(timeZone);
  if (cached) return cached;
  const read = wallClock(timeZone);
  const changes: number[] = [];
  let before = offsetAt(read, YEARS.from);
  for (let ms = YEARS.from + HOUR; ms < YEARS.to; ms += HOUR) {
    const offset = offsetAt(read, ms);
    if (offset === before) continue;
    let [low, high] = [ms - HOUR, ms];
    while (high - low > MINUTE) {
      const mid = low + Math.floor((high - low) / 2 / MINUTE) * MINUTE;
      if (offsetAt(read, mid) === before) low = mid;
      else high = mid;
    }
    changes.push(high);
    before = offset;
  }
  changesCache.set(timeZone, changes);
  return changes;
}

// ---------------------------------------------------------------------------------------------
// A case: rules, expiry, time zone and the moment of the request.

const maxExpiryDays = fc.oneof({ arbitrary: fc.constantFrom(1, 2, 3, 7, 14, 30, 90), weight: 3 }, { arbitrary: fc.integer({ min: 1, max: 90 }), weight: 1 });
const minIntervalMinutes = fc.oneof(
  { arbitrary: fc.constantFrom(5, 30, 59, 60, 61, 90, 120, 1439, 1440, 1441, 10080), weight: 3 },
  { arbitrary: fc.integer({ min: 5, max: 180 }), weight: 2 },
  { arbitrary: fc.integer({ min: 5, max: 10080 }), weight: 1 },
);
/** The expiry in seconds, at most the maximum: at it, just under it, short, or anywhere. */
const expirySeconds = (maxDays: number) => {
  const max = maxDays * 86_400;
  return fc.oneof(
    { arbitrary: fc.constant(max), weight: 2 },
    { arbitrary: fc.integer({ min: max - 3600, max }), weight: 1 },
    { arbitrary: fc.integer({ min: 1, max: 3 * 3600 }), weight: 1 },
    { arbitrary: fc.integer({ min: 1, max }), weight: 3 },
  );
};
/** Within a minute, in whole seconds: on the minute, or anywhere in it. */
const withinMinute = fc.oneof(fc.constant(0), fc.integer({ min: 0, max: 59 }).map((s) => s * 1000));
/** The minimum interval: a value of its own, or the smallest gap between the runs plus -1, 0 or 1 minute. */
const interval = fc.record({
  minutes: minIntervalMinutes,
  nearSmallestGap: fc.oneof(fc.constant(null), fc.constantFrom(-1, 0, 0, 1)),
});
/** Whether the window is cut short to start exactly on a run, and on which. */
const startOnRun = fc.oneof({ arbitrary: fc.constant(null), weight: 3 }, { arbitrary: fc.nat(), weight: 1 });
/**
 * Whether the window is cut short to end on a run, on which (the first one as often as any other),
 * and what ends there: the minimum interval's window, so the run is its last; the expiry, so the run
 * is no first run; or the expiry a second later, so it is one.
 */
const endOnRun = fc.oneof(
  { arbitrary: fc.constant(null), weight: 3 },
  {
    arbitrary: fc.record({
      run: fc.oneof(fc.constant(0), fc.nat()),
      edge: fc.constantFrom("window" as const, "expiry" as const, "second after" as const),
    }),
    weight: 2,
  },
);

const scenario = fc
  .record({
    cron,
    timeZone: fc.constantFrom(...TIME_ZONES),
    maxExpiryDays,
    interval,
    startOnRun,
    endOnRun,
    /** Which change of the zone's offset the window covers, if it has any; else a random moment. */
    change: fc.option(fc.nat(), { nil: null, freq: 4 }),
    /** With a change: whether the expression's hour becomes the wall-clock hour the change leads into, or one either side. */
    hourOfChange: fc.oneof({ arbitrary: fc.constant(null), weight: 1 }, { arbitrary: fc.constantFrom(-1, 0, 0, 1), weight: 2 }),
    /** How long before the change the request comes: up to four hours, or a share of the window in thousandths. */
    lead: fc.oneof(
      fc.integer({ min: 0, max: 240 }).map((minutes) => ({ minutes })),
      fc.integer({ min: 0, max: 1000 }).map((thousandths) => ({ thousandths })),
    ),
    anyMoment: fc.integer({ min: YEARS.from / MINUTE, max: YEARS.to / MINUTE - 100 * 24 * 60 }),
    withinMinute,
  })
  .chain((c) => expirySeconds(c.maxExpiryDays).map((expiry) => ({ ...c, expiry })))
  .map(({ cron, timeZone, maxExpiryDays, interval, startOnRun, endOnRun, change, hourOfChange, lead, anyMoment, withinMinute, expiry }) => {
    const changes = changesOf(timeZone);
    const windowMs = expiry * 1000 + CLI_MS;
    const instant = change !== null && changes.length > 0 ? changes[change % changes.length]! : null;
    const leadMs = "minutes" in lead ? lead.minutes * MINUTE : Math.floor((lead.thousandths * windowMs) / 1000 / MINUTE) * MINUTE;
    const anchor = instant !== null ? instant - leadMs : anyMoment * MINUTE;
    const fields = [...cron] as Cron;
    if (instant !== null && hourOfChange !== null) {
      const hour = (wallClock(timeZone)(instant).hour + hourOfChange + 24) % 24;
      fields[1] = fieldOf([{ kind: "number", value: hour }], HOURS);
    }
    return { cron: fields, timeZone, maxExpiryDays, interval, startOnRun, endOnRun, expiry, now: anchor + withinMinute };
  });

// ---------------------------------------------------------------------------------------------

test("property: POST /schedules refuses a too-short interval or a cron without a run before the expiry exactly when the run times found minute by minute say so", async (t) => {
  const options = propertyOptions();
  const inputs = createHash("sha256");
  const seen = {
    ok: 0,
    "too-close": 0,
    never: 0,
    "runs only from the expiry on": 0,
    "exactly the minimum apart": 0,
    "a request on the minute of a run": 0,
    "a run at the window's end": 0,
    "a run at the expiry": 0,
    "a run a second before the expiry": 0,
    "a wall-clock time twice": 0,
  };
  let clock = 0;
  const { host, cli, settle, create } = await ready(t, {}, { now: () => new Date(clock), limits: { cliMs: CLI_MS } });
  let run = 0;
  await fc.assert(
    fc.asyncProperty(scenario, async (c) => {
      const expression = c.cron.map((f) => f.text).join(" ");
      let expiry = c.expiry;
      let now = c.now;
      let runs = runTimes(c.cron, c.timeZone, now, now + expiry * 1000 + CLI_MS);
      // A request made on the very minute of a run, with the window's end kept: that run is not one of the schedule's.
      if (c.startOnRun !== null) {
        const starts = runs.filter((ms) => ms <= now + expiry * 1000 - 1000);
        const start = starts[c.startOnRun % Math.max(starts.length, 1)];
        if (start !== undefined) {
          expiry -= (start - now) / 1000;
          now = start;
          runs = runs.filter((ms) => ms > start);
          seen["a request on the minute of a run"]++;
        }
      }
      // The expiry only gets shorter here, so it stays within the project's maximum.
      if (c.endOnRun !== null) {
        const { run: which, edge } = c.endOnRun;
        const pick = (ends: number[]) => ends[which % Math.max(ends.length, 1)];
        if (edge === "window") {
          const end = pick(runs.filter((ms) => ms - CLI_MS - now >= 1000));
          if (end !== undefined) {
            expiry = (end - CLI_MS - now) / 1000;
            seen["a run at the window's end"]++;
          }
        } else {
          const after = edge === "expiry" ? 0 : 1;
          const end = pick(runs.filter((ms) => (ms - now) / 1000 + after <= expiry));
          if (end !== undefined) {
            expiry = (end - now) / 1000 + after;
            seen[edge === "expiry" ? "a run at the expiry" : "a run a second before the expiry"]++;
          }
        }
        const until = now + expiry * 1000 + CLI_MS;
        runs = runs.filter((ms) => ms <= until);
      }
      if (twice(runs, c.timeZone)) seen["a wall-clock time twice"]++;
      const smallest = smallestGap(runs);
      const minIntervalMinutes =
        c.interval.nearSmallestGap === null || smallest === null ? c.interval.minutes : Math.min(Math.max(smallest + c.interval.nearSmallestGap, 5), 10080);
      inputs.update(JSON.stringify([expression, c.timeZone ?? null, c.maxExpiryDays, minIntervalMinutes, expiry, now]));
      const expected = verdict(runs, now, expiry, minIntervalMinutes);
      seen[expected]++;
      if (expected === "never" && runs.length > 0) seen["runs only from the expiry on"]++;
      if (smallest === minIntervalMinutes) seen["exactly the minimum apart"]++;
      const close = runs.findIndex((ms, i) => i > 0 && ms - runs[i - 1]! < minIntervalMinutes * MINUTE);
      const evidence =
        expected === "never" && runs.length > 0
          ? `first run ${new Date(runs[0]!).toISOString()}, not before the expiry`
          : close > 0
            ? `runs ${new Date(runs[close - 1]!).toISOString()} and ${new Date(runs[close]!).toISOString()}`
            : `${runs.length} runs, smallest gap ${smallest} min`;

      // A project and agent of its own for each case, so that neither the rate limit nor the cap ever decides.
      run++;
      const projectId = `prj_${run.toString(16).padStart(16, "0")}`;
      const agentId = `agent-case-${run}`;
      host.projects.set(projectId, { projectId, name: `Case ${run}`, rootPath: `/projects/case-${run}` });
      addAgent(host, agentId, { id: projectId, name: `Case ${run}` });
      const rules = { enabled: true, cap: 20, minIntervalMinutes, maxExpiryDays: c.maxExpiryDays, allowed: [{ provider: VALID.provider, mode: VALID.mode }] };
      await settle({ agentSchedules: { [projectId]: rules } });

      clock = now;
      const before = creates(cli).length;
      const body = { ...VALID, cron: expression, expiresIn: `${expiry}s`, ...(c.timeZone === undefined ? {} : { timezone: c.timeZone }) };
      const answer = await create(body, agentId);
      const what = `${expression} ${c.timeZone ?? "(UTC)"}, from ${new Date(now).toISOString()} for ${expiry}s, minimum ${minIntervalMinutes} min: reference ${expected}, ${evidence}`;
      const line = () => host.logs.find((l) => l.includes(`request from agent ${agentId} `));
      await waitFor(() => line() !== undefined, `the log line of ${agentId}`);
      if (expected === "ok") {
        assert.equal(answer.status, 202, `${what}; ${line()}`);
        assert.equal(creates(cli).length, before + 1, what);
      } else {
        const reason = expected === "too-close" ? "interval-too-short" : "never-runs";
        assert.equal(answer.status, 404, `${what}; ${line()}`);
        assert.ok(line()!.endsWith(`: 404 (${reason})`), `${what}; ${line()}`);
        assert.equal(creates(cli).length, before, `${what}: no CLI create`);
      }
    }),
    options,
  );
  t.diagnostic(`seed ${options.seed}, ${options.numRuns} runs, inputs sha256 ${inputs.digest("hex").slice(0, 16)}`);
  t.diagnostic(`cases: ${Object.entries(seen).map(([kind, n]) => `${n} ${kind}`).join(", ")}`);
});
