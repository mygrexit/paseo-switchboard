// The agent schedules as Paseo has them (ticket #115). Switchboard keeps no file about them: an agent
// schedule of project P is a schedule in `paseo schedule ls --json` whose name ends in a mark only
// Switchboard can make for P, a random value and the requested expiry signed with the badge secret
// over P. The cap, `GET /schedules`, deletes, the settings screen and stage 1 read the list each time.
// Only schedule IDs reach the CLI, and never anything an agent sent. Deletes are writes, in
// `server/writes.ts`.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { runPaseo, type CliFailure, type CliLimits } from "./cli";
import { MARK_IN_NAME, withoutMark, type ListedForAgent } from "./texts";

/** A Paseo schedule ID as the plugin passes it: no path or option characters. */
export const SCHEDULE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

/** One row of `paseo schedule ls --json`, reduced to what the plugin uses. Never a prompt. */
export interface ListedSchedule {
  id: string;
  name: string | null;
  /** The cadence string, e.g. `cron:0 9 * * *` or `cron:0 9 * * * (Europe/Berlin)`. */
  cadence: string | null;
  /** The cron expression without the `cron:` prefix and the time zone; null for any other cadence. */
  cron: string | null;
  timezone: string | null;
  /** `new-agent:<provider>[/<model>]`. */
  target: string | null;
  status: string | null;
  nextRunAt: string | null;
}

/** What a CLI call needs: the plugin's environment (the CLI gets it without `PASEO_AGENT_ID`) and the limits. */
export interface CliDeps {
  env: NodeJS.ProcessEnv;
  limits: CliLimits;
}

/** What stage 3 needs: the CLI, the badge secret its marks are signed with, and the unclear creates. */
export interface Stage3Deps extends CliDeps {
  secret: Buffer;
  unclear: UnclearCreates;
}

/** A schedule whose mark verifies for a project: Paseo's row, the mark's random value and its expiry. */
export interface AgentSchedule {
  listed: ListedSchedule;
  random: string;
  /** ISO time of the requested expiry, on the plugin's clock; Paseo's own is a few seconds later. */
  expiresAt: string;
}

/** The signature of a mark: HMAC-SHA256 with the badge secret over the project, the random value and the expiry, 16 hex digits. */
function signature(secret: Buffer, projectId: string, random: string, expiry: string): string {
  return createHmac("sha256", secret).update(JSON.stringify(["schedule-mark", projectId, random, expiry]), "utf8").digest("hex").slice(0, 16);
}

/** A new mark for one create in `projectId` that expires at `expiresAt`: `<random>.<expiry in ms>.<signature>`. */
export function newMark(secret: Buffer, projectId: string, expiresAt: Date): { mark: string; random: string } {
  const random = randomBytes(8).toString("hex");
  const expiry = String(expiresAt.getTime());
  return { mark: `${random}.${expiry}.${signature(secret, projectId, random, expiry)}`, random };
}

/**
 * The schedule as an agent schedule of `projectId`, whatever its status: its name ends in a mark whose
 * signature verifies for that project. Null for any other name.
 */
export function agentScheduleOf(secret: Buffer, listed: ListedSchedule, projectId: string): AgentSchedule | null {
  const found = MARK_IN_NAME.exec(listed.name ?? "");
  if (found === null || projectId === "") return null;
  const [, random, expiry, signed] = found as unknown as [string, string, string, string];
  const expected = Buffer.from(signature(secret, projectId, random, expiry), "utf8");
  if (!timingSafeEqual(expected, Buffer.from(signed, "utf8"))) return null;
  const expiresAt = new Date(Number(expiry));
  if (Number.isNaN(expiresAt.getTime())) return null;
  return { listed, random, expiresAt: expiresAt.toISOString() };
}

/** The agent schedules of `projectId` among `rows`, in Paseo's order. Completed schedules do not count. */
export function agentSchedulesOf(secret: Buffer, rows: ReadonlyMap<string, ListedSchedule>, projectId: string): AgentSchedule[] {
  const own: AgentSchedule[] = [];
  for (const row of rows.values()) {
    if (row.status === "completed") continue;
    const schedule = agentScheduleOf(secret, row, projectId);
    if (schedule !== null) own.push(schedule);
  }
  return own;
}

/**
 * What both lists show of an agent schedule, to agents and on the settings screen: Paseo's ID, name
 * (without the mark), cron, time zone and next run, and the expiry from the mark. Built from fixed
 * fields only, so no prompt can be among them.
 */
export function scheduleRow(schedule: AgentSchedule): ListedForAgent {
  const { listed } = schedule;
  return {
    id: listed.id,
    name: listed.name === null ? null : withoutMark(listed.name),
    cron: listed.cron,
    timezone: listed.timezone,
    nextRunAt: listed.nextRunAt,
    expiresAt: schedule.expiresAt,
  };
}

const text = (value: unknown): string | null => (typeof value === "string" ? value : null);

const CRON_CADENCE = /^cron:(.+?)(?: \(([^()]+)\))?$/;

function listedRow(value: unknown): ListedSchedule | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (typeof row.id !== "string" || !SCHEDULE_ID.test(row.id)) return null;
  const cadence = text(row.cadence);
  const cron = CRON_CADENCE.exec(cadence ?? "");
  return {
    id: row.id,
    name: text(row.name),
    cadence,
    cron: cron?.[1] ?? null,
    timezone: cron?.[2] ?? null,
    target: text(row.target),
    status: text(row.status),
    nextRunAt: text(row.nextRunAt),
  };
}

export type Listed = { ok: true; rows: ReadonlyMap<string, ListedSchedule> } | { ok: false; why: CliFailure };

/**
 * Paseo's schedules from one `paseo schedule ls --json`, by ID; a row without a schedule ID is left
 * out. Output that is not a list fails. Paseo's list is not paged: one answer holds every schedule.
 */
export async function readListed(deps: CliDeps): Promise<Listed> {
  const result = await runPaseo(["schedule", "ls", "--json"], deps.env, deps.limits);
  if (!result.ok) return { ok: false, why: result.why };
  if (!Array.isArray(result.output)) return { ok: false, why: { kind: "unexpected-output" } };
  const rows = new Map<string, ListedSchedule>();
  for (const value of result.output) {
    const row = listedRow(value);
    if (row !== null) rows.set(row.id, row);
  }
  return { ok: true, rows };
}

/**
 * Whether `scheduleId` is an agent schedule of `projectId`: one `ls` shows it with a mark that
 * verifies for that project (also once completed, so the run of its last turn is still its own).
 * False when the list cannot be read.
 */
export async function isAgentSchedule(deps: CliDeps & { secret: Buffer }, scheduleId: string, projectId: string): Promise<boolean> {
  const listed = await readListed(deps);
  if (!listed.ok) return false;
  const row = listed.rows.get(scheduleId);
  return row !== undefined && agentScheduleOf(deps.secret, row, projectId) !== null;
}

/**
 * The creates with an unclear outcome (no answer in time, no usable ID, an error exit after which
 * Paseo may still create), in memory only. Each counts toward its project's cap until its window ends
 * or Paseo's list shows a schedule with its mark, whichever comes first; after that, the list alone
 * counts. A restart forgets them.
 */
export interface UnclearCreates {
  /** A create of `projectId` whose mark carried `random`, counted until `until` (ms on the plugin's clock). */
  add(projectId: string, random: string, until: number): void;
  /** How many of `projectId`'s unclear creates count at `now` that the list does not show (`listed`: their random values). */
  count(projectId: string, now: Date, listed: ReadonlySet<string>): number;
}

export function createUnclearCreates(): UnclearCreates {
  let entries: Array<{ projectId: string; random: string; until: number }> = [];
  const prune = (now: number) => {
    entries = entries.filter((entry) => entry.until > now);
  };
  return {
    add(projectId, random, until) {
      entries.push({ projectId, random, until });
    },
    count(projectId, now, listed) {
      prune(now.getTime());
      return entries.filter((entry) => entry.projectId === projectId && !listed.has(entry.random)).length;
    },
  };
}
