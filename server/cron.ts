// The minimum-interval check for agent schedules (spec #1 "Stage 3", guard rails; GLOSSARY "Minimum
// interval"): every run Paseo would start between now and the expiry, found the way Paseo finds
// them, and refused when none comes before the expiry or any two are closer than the minimum.
//
// Paseo 0.18.2 and 0.19.1 read a cron expression with `@getpaseo/protocol/schedule/cron-expression`
// and find the next run with a minute-by-minute scan over the wall clock of the schedule's time zone
// (UTC without one; `packages/server/src/server/schedule/cron.ts`). 0.20.3 finds the same runs with a
// search over the day's UTC offsets (docs/agents/paseo-facts.md, "Scheduler"). This file accepts the same
// grammar, minus nothing Paseo would read differently, and scans the same way, so the check sees
// exactly the runs Paseo will start, repeated wall-clock times after a DST change included. It is
// written here rather than imported: the protocol package is 18 MB with its own dependencies, and
// its scan is not published at all.

/** Paseo's five fields and their bounds. Names, `?`, `L`, `#`, 7 for Sunday and seconds are not Paseo's grammar. */
const FIELDS = [
  { min: 0, max: 59 },
  { min: 0, max: 23 },
  { min: 1, max: 31 },
  { min: 1, max: 12 },
  { min: 0, max: 6 },
] as const;

interface Field {
  /** Paseo: a field starting with `*` is a wildcard; it decides how day of month and day of week combine. */
  wildcard: boolean;
  values: ReadonlySet<number>;
}

/** The longest expression read; Paseo's grammar needs far less for anything useful. */
const EXPRESSION_LIMIT = 200;
const NUMBER = /^\d{1,2}$/;
const STEP = /^[1-9]\d{0,1}$/;

function range(start: number, end: number, step: number): number[] {
  const values: number[] = [];
  for (let value = start; value <= end; value += step) values.push(value);
  return values;
}

/** One field as Paseo reads it, or null. A step after a plain number (`5/10`) is refused, as Paseo's validation does. */
function parseField(source: string, bounds: { min: number; max: number }): Field | null {
  const values = new Set<number>();
  for (const part of source.split(",")) {
    const [base, step, extra] = part.split("/");
    if (base === undefined || base === "" || extra !== undefined) return null;
    if (step !== undefined && !STEP.test(step)) return null;
    const by = step === undefined ? 1 : Number(step);
    if (base === "*") {
      for (const value of range(bounds.min, bounds.max, by)) values.add(value);
      continue;
    }
    const span = /^(\d{1,2})-(\d{1,2})$/.exec(base);
    if (span) {
      const start = Number(span[1]);
      const end = Number(span[2]);
      if (start > end || start < bounds.min || end > bounds.max) return null;
      for (const value of range(start, end, by)) values.add(value);
      continue;
    }
    if (step !== undefined || !NUMBER.test(base)) return null;
    const value = Number(base);
    if (value < bounds.min || value > bounds.max) return null;
    values.add(value);
  }
  return { wildcard: source.startsWith("*"), values };
}

/** A cron expression in Paseo's grammar, normalised to single spaces; null when Paseo's grammar does not cover it. */
export interface Cron {
  expression: string;
  fields: readonly [Field, Field, Field, Field, Field];
}

export function parseCron(source: string): Cron | null {
  if (source.length > EXPRESSION_LIMIT || !/^[0-9*,\-/ ]+$/.test(source)) return null;
  const parts = source.trim().split(/ +/);
  if (parts.length !== 5) return null;
  const fields: Field[] = [];
  for (const [i, part] of parts.entries()) {
    const field = parseField(part, FIELDS[i]!);
    if (field === null) return null;
    fields.push(field);
  }
  return { expression: parts.join(" "), fields: fields as unknown as Cron["fields"] };
}

/** A time zone name Paseo accepts (it asks `Intl` the same way), or null. Kept to name characters only. */
export function validTimeZone(name: string): boolean {
  if (name.length > 64 || !/^[A-Za-z][A-Za-z0-9_+\-/]*$/.test(name)) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: name }).format(new Date(0));
    return true;
  } catch {
    return false;
  }
}

interface WallClock {
  minute: number;
  hour: number;
  dayOfMonth: number;
  month: number;
  dayOfWeek: number;
}

const QUARTER = 15 * 60_000;

/**
 * The wall clock at a UTC minute, as Paseo reads it. Formatting every minute of 90 days takes most of
 * a second, so the time zone is asked once per quarter hour: every offset in use is a multiple of 15
 * minutes, so the minutes of a quarter follow its first one. A zone where that does not hold is
 * asked every minute.
 */
function wallClockReader(timeZone: string | undefined): (ms: number) => WallClock {
  if (timeZone === undefined) {
    return (ms) => {
      const d = new Date(ms);
      return { minute: d.getUTCMinutes(), hour: d.getUTCHours(), dayOfMonth: d.getUTCDate(), month: d.getUTCMonth() + 1, dayOfWeek: d.getUTCDay() };
    };
  }
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
  const read = (ms: number): WallClock => {
    const values: Record<string, string> = {};
    for (const part of formatter.formatToParts(new Date(ms))) if (part.type !== "literal") values[part.type] = part.value;
    const year = Number(values.year);
    const month = Number(values.month);
    const dayOfMonth = Number(values.day);
    return {
      minute: Number(values.minute),
      hour: Number(values.hour),
      dayOfMonth,
      month,
      dayOfWeek: new Date(Date.UTC(year, month - 1, dayOfMonth)).getUTCDay(),
    };
  };
  let quarter = Number.NaN;
  let start: WallClock | null = null;
  return (ms) => {
    const q = Math.floor(ms / QUARTER);
    if (q !== quarter) {
      quarter = q;
      start = read(q * QUARTER);
    }
    if (start === null || start.minute % 15 !== 0) return read(ms);
    return { ...start, minute: start.minute + Math.floor((ms - quarter * QUARTER) / 60_000) };
  };
}

function matches(cron: Cron, at: WallClock): boolean {
  const [minute, hour, dayOfMonth, month, dayOfWeek] = cron.fields;
  const dom = dayOfMonth.values.has(at.dayOfMonth);
  const dow = dayOfWeek.values.has(at.dayOfWeek);
  // Paseo: both day fields must match when one is a wildcard; otherwise either does.
  const day = dayOfMonth.wildcard || dayOfWeek.wildcard ? dom && dow : dom || dow;
  return day && minute.values.has(at.minute) && hour.values.has(at.hour) && month.values.has(at.month);
}

/** How a schedule's runs compare with its expiry and the minimum interval. */
export type Spacing = "ok" | "too-close" | "never";

/** When a schedule's runs are looked for (GLOSSARY "Minimum interval"), in milliseconds. */
export interface RunWindow {
  /** The request; runs come after it. */
  from: number;
  /** The earliest moment the schedule can expire; the first run must come before it. */
  expires: number;
  /** The latest moment it can expire; the minimum interval holds for every run up to it. */
  until: number;
}

/**
 * Walks every minute after `from` up to `until`, as Paseo does. "never" without a run before
 * `expires`, whatever runs follow; else it stops at the first run closer than `minGapMs` to the one
 * before. The walk is bounded by the window, which the caller bounds by the longest expiry; the runs
 * counted are bounded by the window over the minimum.
 */
export function spacing(cron: Cron, timeZone: string | undefined, { from, expires, until }: RunWindow, minGapMs: number): Spacing {
  const wallClock = wallClockReader(timeZone);
  let previous: number | null = null;
  // Paseo's first run is the first matching minute after the creation.
  for (let ms = (Math.floor(from / 60_000) + 1) * 60_000; ms <= until; ms += 60_000) {
    // Paseo completes a schedule at its expiry before it starts a run due at the same moment.
    if (previous === null && ms >= expires) return "never";
    if (!matches(cron, wallClock(ms))) continue;
    if (previous !== null && ms - previous < minGapMs) return "too-close";
    previous = ms;
  }
  return previous === null ? "never" : "ok";
}
