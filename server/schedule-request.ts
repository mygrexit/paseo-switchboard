// The body of `POST /schedules` checked against a project's stage-3 rules (spec #1 "Stage 3:
// schedules created by agents"): every guard rail that needs no read. Part of the decision of the
// schedule create (`server/request-decision.ts`). Nothing in the request chooses the project or the
// working directory.
import { pairApproved, type AgentScheduleRules } from "../shared/settings";
import { asArgument } from "./cli";
import { parseCron, spacing, validTimeZone } from "./cron";
import { RESPONSES, SCHEDULE_NAME_LIMIT, type DecisionReason, type Response } from "./texts";

/** The longest prompt: 4096 UTF-8 bytes, as a message's text. */
export const PROMPT_CAP = 4096;

const SECOND = 1000;
const DAY = 24 * 60 * 60 * SECOND;

/** A request that meets the rules, in the form the CLI receives it. */
export interface CheckedSchedule {
  /** The prompt and the name as the CLI will receive them (`asArgument`). */
  prompt: string;
  name: string | null;
  cron: string;
  timeZone: string | null;
  provider: string;
  mode: string;
  expiryMs: number;
}

export type ScheduleCheck =
  | { ok: true; checked: CheckedSchedule; promptBytes: number }
  | { ok: false; reason: DecisionReason; response: Response; promptBytes: number | null };

/**
 * Paseo's duration grammar (`CLI/utils/duration.ts`): whole seconds, or units `s`, `m`, `h`, `d` in
 * any sequence. Read here so the plugin checks the expiry itself and hands Paseo seconds; null when
 * the value is not one, or zero.
 */
function durationMs(value: unknown): number | null {
  if (typeof value !== "string" || value.length > 40) return null;
  let seconds = 0;
  if (/^\d{1,10}$/.test(value)) {
    seconds = Number(value);
  } else {
    if (!/^(?:\d{1,7}[smhd])+$/.test(value)) return null;
    const unit = { s: 1, m: 60, h: 3600, d: 86400 } as const;
    for (const [, amount, u] of value.matchAll(/(\d+)([smhd])/g)) seconds += Number(amount) * unit[u as keyof typeof unit];
  }
  return seconds > 0 ? seconds * SECOND : null;
}

/** An optional string field: absent and null mean none; anything but a string is refused. */
function optionalText(value: unknown): string | null | undefined {
  if (value === undefined || value === null) return null;
  return typeof value === "string" ? value : undefined;
}

/**
 * Checks the body against `rules` at the request time `from`; `cliMs` is the CLI's time limit, by
 * which Paseo's own clock may set the expiry later.
 */
export function checkSchedule(fields: Record<string, unknown>, rules: AgentScheduleRules, from: number, cliMs: number): ScheduleCheck {
  let promptBytes: number | null = null;
  const refused = (reason: DecisionReason, response: Response = RESPONSES.notFound): ScheduleCheck => ({ ok: false, reason, response, promptBytes });

  // The prompt: a string is check 6, its length the spec's guard rail. From here on the prompt and
  // the name are held as the CLI will receive them: the arguments, the pending clean-up and its MAC
  // are all built from these two values.
  if (typeof fields.prompt !== "string") return refused("bad-body", RESPONSES.badRequest);
  const prompt = asArgument(fields.prompt);
  promptBytes = Buffer.byteLength(prompt, "utf8");
  if (promptBytes > PROMPT_CAP) return refused("prompt-too-large");
  // Paseo refuses an empty prompt; no argument can carry a NUL byte.
  if (prompt.trim() === "" || prompt.includes("\0")) return refused("bad-prompt");

  const givenName = optionalText(fields.name);
  if (givenName === undefined) return refused("bad-name");
  const name = givenName === null ? null : asArgument(givenName);
  if (name !== null && ([...name].length > SCHEDULE_NAME_LIMIT || name.includes("\0"))) return refused("bad-name");

  // Provider and mode: exactly a pair the owner approved for this project. No default.
  const { provider, mode } = fields;
  if (typeof provider !== "string" || typeof mode !== "string" || !pairApproved(rules, provider, mode)) return refused("pair-not-approved");

  // The expiry: mandatory, at most the project's maximum.
  if (fields.expiresIn === undefined || fields.expiresIn === null) return refused("no-expiry");
  const expiryMs = durationMs(fields.expiresIn);
  if (expiryMs === null) return refused("no-expiry");
  if (expiryMs > rules.maxExpiryDays * DAY) return refused("expiry-too-long");

  // The cadence: Paseo's cron grammar, an optional time zone, and no two runs closer than the minimum.
  const timeZone = optionalText(fields.timezone);
  if (timeZone === undefined || (timeZone !== null && !validTimeZone(timeZone))) return refused("bad-time-zone");
  const cron = typeof fields.cron === "string" ? parseCron(fields.cron) : null;
  if (cron === null) return refused("bad-cron");
  // The CLI sets the expiry on its own clock, up to one CLI time limit later: the first run must come
  // before the earliest expiry, and the minimum interval holds up to the latest.
  const window = { from, expires: from + expiryMs, until: from + expiryMs + cliMs };
  const runs = spacing(cron, timeZone ?? undefined, window, rules.minIntervalMinutes * 60 * SECOND);
  if (runs === "too-close") return refused("interval-too-short");
  if (runs === "never") return refused("never-runs");

  return { ok: true, checked: { prompt, name, cron: cron.expression, timeZone, provider, mode, expiryMs }, promptBytes };
}
