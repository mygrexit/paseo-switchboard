// The agent schedules as Paseo has them (spec #1 "Stage 3": the list is read through
// `paseo schedule ls --json`, deleting goes through `paseo schedule delete <id> --json`). Reading
// drops every recorded entry whose schedule Paseo no longer lists or lists as completed. Only
// schedule IDs reach the CLI, and never anything an agent sent. Every delete of the plugin, also the
// clean-up's of a schedule it never recorded, is `deleteInPaseo`.
import { runPaseo, type CliFailure, type CliLimits } from "./cli";
import { SCHEDULE_ID, type AgentScheduleEntry, type PrivateStore } from "./store";
import { detailText, withoutMark, type ListedForAgent } from "./texts";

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

/**
 * What both lists show of a recorded agent schedule, to agents and on the settings screen: the
 * entry's ID and expiry, and Paseo's name, cron, time zone and next run (null without Paseo's row).
 * The name is shown without the mark its create put at its end. Built from fixed fields only, so no
 * prompt can be among them.
 */
export function scheduleRow(entry: AgentScheduleEntry, listed: ListedSchedule | undefined): ListedForAgent {
  const name = listed?.name ?? null;
  return {
    id: entry.id,
    name: name === null ? null : withoutMark(name),
    cron: listed?.cron ?? null,
    timezone: listed?.timezone ?? null,
    nextRunAt: listed?.nextRunAt ?? null,
    expiresAt: entry.expiresAt,
  };
}

/** A recorded agent schedule that Paseo still lists and has not completed. */
export interface CurrentSchedule {
  entry: AgentScheduleEntry;
  listed: ListedSchedule;
}

export type Current =
  | {
      ok: true;
      /** The recorded entries that are current, oldest first. */
      current: CurrentSchedule[];
      /** Every row Paseo listed, by ID. */
      rows: ReadonlyMap<string, ListedSchedule>;
      /**
       * What became of the entries Paseo no longer lists or lists as completed, for the caller's log;
       * null when there were none. Every caller logs it.
       */
      dropped: string | null;
    }
  | { ok: false; why: CliFailure };

export interface CliDeps {
  store: PrivateStore;
  /** The plugin's environment; the CLI gets it without `PASEO_AGENT_ID`. */
  env: NodeJS.ProcessEnv;
  limits: CliLimits;
}

/**
 * Whether an agent schedule, or a pending clean-up standing for one, still counts toward its
 * project's cap: until it expired, with a minute's grace for Paseo's later clock.
 */
export function stillCounts(expiresAt: string, now: Date): boolean {
  return Date.parse(expiresAt) + 60_000 > now.getTime();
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
 * out. Output that is not a list fails. Needs no private folder and changes nothing.
 */
export async function readListed(deps: Omit<CliDeps, "store">): Promise<Listed> {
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
 * Reads Paseo's schedules and drops the recorded entries whose schedule is gone or completed. Only
 * entries recorded before the call can be dropped, so one recorded meanwhile is never lost. Output
 * that is not a list fails, and then nothing is dropped.
 */
export async function readCurrent(deps: CliDeps): Promise<Current> {
  const before = deps.store.agentSchedules();
  const listed = await readListed(deps);
  if (!listed.ok) return listed;
  const { rows } = listed;
  const current: CurrentSchedule[] = [];
  const stale = new Set<string>();
  for (const entry of before) {
    const listed = rows.get(entry.id);
    if (listed === undefined || listed.status === "completed") stale.add(entry.id);
    else current.push({ entry, listed });
  }
  let dropFailed: unknown = null;
  if (stale.size > 0) {
    try {
      deps.store.removeAgentSchedules(stale);
    } catch (error) {
      dropFailed = error;
    }
  }
  return { ok: true, current, rows, dropped: detailText.dropped([...stale], dropFailed) };
}

/**
 * The plugin's one `paseo schedule delete`: every delete goes through here, so one answer counts as
 * deleted for all of them, Paseo's own `{ status: "deleted" }`. Any other answer, also exit 0 with
 * other JSON, did not delete as far as the plugin can tell (fail closed), and the caller keeps what
 * stands for the schedule. Only a schedule ID reaches the CLI.
 */
export async function deleteInPaseo(deps: Omit<CliDeps, "store">, id: string): Promise<{ ok: true } | { ok: false; why: CliFailure }> {
  if (!SCHEDULE_ID.test(id)) return { ok: false, why: { kind: "unexpected-output" } };
  const result = await runPaseo(["schedule", "delete", id, "--json"], deps.env, deps.limits);
  if (!result.ok) return { ok: false, why: result.why };
  if ((result.output as { status?: unknown } | null)?.status !== "deleted") return { ok: false, why: { kind: "unexpected-output" } };
  return { ok: true };
}

export type Deleted = { ok: true; removeFailed: unknown } | { ok: false; why: CliFailure };

/**
 * Deletes a recorded agent schedule in Paseo, then removes its entry. The caller has checked that
 * the ID is in the plugin's list. A schedule Paseo has deleted counts as deleted even when its entry
 * cannot be removed from the file: it is removed in memory, and the next write leaves it out.
 */
export async function deleteSchedule(deps: CliDeps, id: string): Promise<Deleted> {
  const deleted = await deleteInPaseo(deps, id);
  if (!deleted.ok) return deleted;
  try {
    deps.store.removeAgentSchedules(new Set([id]));
    return { ok: true, removeFailed: null };
  } catch (error) {
    return { ok: true, removeFailed: error };
  }
}
