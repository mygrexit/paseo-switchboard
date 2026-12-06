// The agent schedules as Paseo has them (tickets #115, #129). Switchboard keeps no file about them: an
// agent schedule is a schedule in `paseo schedule ls --json` whose name ends in a mark only Switchboard
// can make, naming the project it was signed for: a random value and the requested expiry signed with
// the secret over that project. It belongs to the project its mark names. This module alone builds and
// reads the mark. The cap, `GET /schedules`, deletes, the settings screen and stage 1 read the list
// each time. Only schedule IDs reach the CLI, and never anything an agent sent. Deletes are writes,
// in `server/writes.ts`.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { runPaseo, type CliFailure, type CliLimits } from "./cli";
import { oneLine, type ListedForAgent } from "./texts";

/** A Paseo schedule ID as the plugin passes it: no path or option characters. */
export const SCHEDULE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

/** One row of `paseo schedule ls --json`, reduced to what the plugin uses. Never a prompt. */
export interface ListedSchedule {
  id: string;
  name: string | null;
  /**
   * The cron expression of the cadence (`cron:0 9 * * *` or `cron:0 9 * * * (Europe/Berlin)`) without
   * the `cron:` prefix and the time zone; null for any other cadence.
   */
  cron: string | null;
  timezone: string | null;
  status: string | null;
  nextRunAt: string | null;
}

/** What a CLI call needs: the plugin's environment (the CLI gets it without `PASEO_AGENT_ID`) and the limits. */
export interface CliDeps {
  env: NodeJS.ProcessEnv;
  limits: CliLimits;
}

/** What stage 3 needs: the CLI, the secret its marks are signed with, and the unclear creates. */
export interface Stage3Deps extends CliDeps {
  secret: Buffer;
  unclear: UnclearCreates;
}

/** A schedule whose mark verifies: Paseo's row, the project the mark names, its random value and its expiry. */
export interface AgentSchedule {
  listed: ListedSchedule;
  /** The project the mark names and was signed for: the project the schedule belongs to. */
  projectId: string;
  random: string;
  /** ISO time of the requested expiry, on the plugin's clock; Paseo's own is a few seconds later. */
  expiresAt: string;
}

/** A project ID as a mark can carry it: ASCII digits, lower-case letters and `_` (Paseo's are `prj_` and 16 hex digits). */
const MARK_PROJECT = /^[0-9a-z_]{1,64}$/;

/**
 * A mark at the end of a schedule's name, after " #": the project ID, a random value (16 hex digits),
 * the requested expiry (ms since 1970, decimal) and the signature (16 hex digits), separated by full
 * stops. Only ASCII digits, lower-case letters, `_`, `#` and `.`, ending in a hex digit, so trimming
 * and encoding cannot change it. An earlier version's mark, without the project, does not match.
 */
export const MARK_IN_NAME = / #([0-9a-z_]{1,64})\.([0-9a-f]{16})\.([1-9][0-9]{0,15})\.([0-9a-f]{16})$/;

/** Whether a mark can carry `projectId`; a create for any other project is refused, as its schedule would be no agent schedule. */
export function canMark(projectId: string): boolean {
  return MARK_PROJECT.test(projectId);
}

/** The signature of a mark: HMAC-SHA256 with the secret over the project, the random value and the expiry, 16 hex digits. */
function signature(secret: Buffer, projectId: string, random: string, expiry: string): string {
  return createHmac("sha256", secret).update(JSON.stringify(["schedule-mark", projectId, random, expiry]), "utf8").digest("hex").slice(0, 16);
}

/**
 * A new mark for one create in `projectId` that expires at `expiresAt`:
 * `<project ID>.<random>.<expiry in ms>.<signature>`. Only for a project `canMark` accepts.
 */
export function newMark(secret: Buffer, projectId: string, expiresAt: Date): { mark: string; random: string } {
  const random = randomBytes(8).toString("hex");
  const expiry = String(expiresAt.getTime());
  return { mark: `${projectId}.${random}.${expiry}.${signature(secret, projectId, random, expiry)}`, random };
}

/**
 * The name a schedule an agent created gets in Paseo: "Switchboard: " and the agent's name on one
 * line, or the cron expression when it gave none, then " #" and the create's mark. Never the prompt's
 * start: names are listed back to agents, prompts never are, and prompt text goes to no argument but
 * the last. Paseo trims a name at both ends and stores it otherwise as given; this one begins and
 * ends in visible characters, so the mark arrives whole.
 */
export function scheduleName(name: string | null, cron: string, mark: string): string {
  const own = name === null ? "" : oneLine(name);
  return `Switchboard: ${own === "" ? cron : own} #${mark}`;
}

/** A schedule's name as agents and the settings page see it: without the mark at its end. */
export function withoutMark(name: string): string {
  return name.replace(MARK_IN_NAME, "");
}

/**
 * The schedule as an agent schedule, whatever its status: its name ends in a mark whose signature
 * verifies for the project the mark names. Null for any other name.
 */
export function agentScheduleOf(secret: Buffer, listed: ListedSchedule): AgentSchedule | null {
  const found = MARK_IN_NAME.exec(listed.name ?? "");
  if (found === null) return null;
  const [, projectId, random, expiry, signed] = found as unknown as [string, string, string, string, string];
  const expected = Buffer.from(signature(secret, projectId, random, expiry), "utf8");
  if (!timingSafeEqual(expected, Buffer.from(signed, "utf8"))) return null;
  const expiresAt = new Date(Number(expiry));
  if (Number.isNaN(expiresAt.getTime())) return null;
  return { listed, projectId, random, expiresAt: expiresAt.toISOString() };
}

/** The agent schedules among `rows` that Paseo has not completed, of every project, in Paseo's order. */
export function everyAgentSchedule(secret: Buffer, rows: ReadonlyMap<string, ListedSchedule>): AgentSchedule[] {
  const marked: AgentSchedule[] = [];
  for (const row of rows.values()) {
    if (row.status === "completed") continue;
    const schedule = agentScheduleOf(secret, row);
    if (schedule !== null) marked.push(schedule);
  }
  return marked;
}

/** The agent schedules of `projectId` among `rows`, in Paseo's order. Completed schedules do not count. */
export function agentSchedulesOf(secret: Buffer, rows: ReadonlyMap<string, ListedSchedule>, projectId: string): AgentSchedule[] {
  return everyAgentSchedule(secret, rows).filter((schedule) => schedule.projectId === projectId);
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
  const cron = CRON_CADENCE.exec(text(row.cadence) ?? "");
  return {
    id: row.id,
    name: text(row.name),
    cron: cron?.[1] ?? null,
    timezone: cron?.[2] ?? null,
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
 * Whether `scheduleId` is an agent schedule of `projectId`: one `ls` shows it with a mark that names
 * that project and verifies (also once completed, so the run of its last turn is still its own).
 * False when the list cannot be read.
 */
export async function isAgentSchedule(deps: CliDeps & { secret: Buffer }, scheduleId: string, projectId: string): Promise<boolean> {
  const listed = await readListed(deps);
  if (!listed.ok) return false;
  const row = listed.rows.get(scheduleId);
  return row !== undefined && agentScheduleOf(deps.secret, row)?.projectId === projectId;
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
