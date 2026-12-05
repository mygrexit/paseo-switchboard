// Schedules left behind by a `paseo schedule create` the plugin got no schedule from (spec #1
// "Stage 3", tickets #43 and #82 to #85). Paseo cannot cancel a create, so one the CLI gave up on,
// or one under way when the plugin's process ended, may still make its schedule. Every create
// therefore gets a pending clean-up for its project in the private folder before it runs, removed
// once its schedule is recorded. One that stays is looked for right after the failed create, then at
// the project's next stage-3 request and when the plugin stops, always in the project's queue.
//
// A schedule is an entry's only if its name ends in the entry's mark, a random value no other
// schedule carries. It is deleted when `inspect` also shows everything else the request sent. One
// that carries the mark but could not be inspected, could not be deleted or shows something else
// keeps the entry, so a field Paseo stores differently than it was sent can cost a place under the
// cap but never frees one. The two differences known are taken out before the entry is written: a
// name and a prompt are kept as the CLI receives them (no unpaired surrogate), and the prompt's MAC
// is over the prompt trimmed, as Paseo stores it. An entry is cleared once its schedule was deleted,
// or once a list read that began after its due time showed no schedule with its mark; it is dropped
// once the schedule would have expired. Until then it counts toward the project's cap.
import { createHmac, randomBytes } from "node:crypto";
import { deleteInPaseo, stillCounts, type CliDeps } from "./agent-schedules";
import { runPaseo, type CliFailure } from "./cli";
import { SCHEDULE_ID, type PendingCleanUp } from "./store";
import { carriesMark, scheduleName, type LeftBehind, type PendingLooked } from "./texts";

/**
 * What a request is about to ask Paseo to create. The name and the prompt are the values the CLI's
 * arguments are built from, already in the form the CLI receives them (`asArgument`).
 */
export interface Making {
  projectId: string;
  /** The name the agent gave, if any. */
  name: string | null;
  cron: string;
  timeZone: string | null;
  provider: string;
  mode: string;
  root: string;
  prompt: string;
  /** When the request began, on the plugin's clock. */
  from: number;
  /** When the schedule would expire, on the plugin's clock. */
  expiresAt: Date;
}

/** A pending clean-up of this version: its create carried a mark. */
export type Marked = PendingCleanUp & { mark: string };

/** The most schedules one pending clean-up inspects per look. */
const CLEAN_UP_CANDIDATES = 5;

/**
 * The MAC, with the badge secret, of a prompt as Paseo stores it: recognises the prompt without
 * keeping it. Paseo's CLI and daemon both trim a prompt at both ends (`String.prototype.trim`).
 */
function promptMac(secret: Buffer, prompt: string): string {
  return createHmac("sha256", secret).update(`prompt:${prompt.trim()}`, "utf8").digest("hex");
}

/**
 * Before a create: writes its pending clean-up, with a new mark and the name to pass, which ends in
 * it. It is due two CLI time limits later: the create's own, and one more in which Paseo may finish a
 * create the CLI gave up on. Throws when the entry cannot be written; nothing is kept then, and the
 * caller must not create.
 */
export function keepPending(cli: CliDeps, making: Making, clock: () => Date): Marked {
  const mark = randomBytes(8).toString("hex");
  const entry: Marked = {
    id: randomBytes(8).toString("hex"),
    projectId: making.projectId,
    mark,
    name: scheduleName(making.name, making.cron, mark),
    cron: making.cron,
    timeZone: making.timeZone,
    provider: making.provider,
    mode: making.mode,
    root: making.root,
    promptMac: promptMac(cli.store.secret, making.prompt),
    from: new Date(making.from).toISOString(),
    dueAt: new Date(clock().getTime() + 2 * cli.limits.cliMs).toISOString(),
    expiresAt: making.expiresAt.toISOString(),
  };
  try {
    cli.store.addPendingCleanUp(entry);
  } catch (error) {
    // The store keeps in memory what it could not write; without a create there is nothing to stand for.
    forgetPending(cli, entry);
    throw error;
  }
  return entry;
}

/**
 * Removes a pending clean-up that stands for nothing: its create was never started, or its schedule
 * is recorded or deleted again. Null, or why the file still holds it: it is removed in memory, and
 * after a restart a look clears it.
 */
export function forgetPending(cli: CliDeps, entry: PendingCleanUp): { error: unknown } | null {
  try {
    cli.store.removePendingCleanUps(new Set([entry.id]));
    return null;
  } catch (error) {
    return { error };
  }
}

/** Whether `paseo schedule inspect --json` shows exactly the schedule `entry` stands for, created during its request. */
function isMade(value: unknown, id: string, entry: Marked, secret: Buffer): boolean {
  if (typeof value !== "object" || value === null) return false;
  const s = value as {
    id?: unknown;
    name?: unknown;
    prompt?: unknown;
    createdAt?: unknown;
    cadence?: { type?: unknown; expression?: unknown; timezone?: unknown } | null;
    target?: { type?: unknown; config?: { provider?: unknown; model?: unknown; cwd?: unknown; modeId?: unknown } | null } | null;
  };
  const config = s.target?.type === "new-agent" ? s.target.config : null;
  const provider = typeof config?.model === "string" ? `${String(config.provider)}/${config.model}` : config?.provider;
  return (
    s.id === id &&
    s.name === entry.name &&
    typeof s.prompt === "string" &&
    promptMac(secret, s.prompt) === entry.promptMac &&
    typeof s.createdAt === "string" &&
    Date.parse(s.createdAt) >= Date.parse(entry.from) &&
    s.cadence?.type === "cron" &&
    s.cadence.expression === entry.cron &&
    (s.cadence.timezone ?? null) === entry.timeZone &&
    config?.cwd === entry.root &&
    provider === entry.provider &&
    config?.modeId === entry.mode
  );
}

interface Looked {
  result: LeftBehind;
  /** Whether the entry is done with: its schedule deleted, or none with its mark shown by a list read begun after its due time. */
  settled: boolean;
}

/**
 * One look for the schedules of `entries`: one `ls`, then `inspect` and `delete` per candidate. A
 * candidate carries the entry's mark at the end of its name, is missing from the plugin's list and is
 * not completed. It is deleted when `inspect` shows the name, prompt, cadence, working directory,
 * provider and mode of the request and a creation time no earlier than it. Every candidate that is
 * still there after the look keeps the entry: one beyond the look's limit, one `inspect` or `delete`
 * failed for, one that shows something else. Never throws.
 */
async function look(cli: CliDeps, entries: readonly Marked[], clock: () => Date): Promise<Map<string, Looked>> {
  const looked = new Map<string, Looked>();
  const began = clock().getTime();
  const listed = await runPaseo(["schedule", "ls", "--json"], cli.env, cli.limits);
  const rows = listed.ok && Array.isArray(listed.output) ? (listed.output as unknown[]) : null;
  if (rows === null) {
    const why: CliFailure = listed.ok ? { kind: "unexpected-output" } : listed.why;
    for (const entry of entries) looked.set(entry.id, { result: { kind: "unread", command: "ls", why }, settled: false });
    return looked;
  }
  /** Schedules this look already deleted, so two entries never claim the same one. */
  const handled = new Set<string>();
  for (const entry of entries) {
    const recorded = new Set(cli.store.agentSchedules().map((e) => e.id));
    const candidates = rows
      .filter((row): row is { id: string } => {
        const r = row as { id?: unknown; name?: unknown; status?: unknown } | null;
        return (
          typeof r?.id === "string" &&
          SCHEDULE_ID.test(r.id) &&
          !recorded.has(r.id) &&
          !handled.has(r.id) &&
          r.status !== "completed" &&
          carriesMark(r.name, entry.mark)
        );
      })
      .map((row) => row.id);
    const result: LeftBehind & { kind: "checked" } = {
      kind: "checked",
      deleted: [],
      notDeleted: [],
      unchecked: candidates.slice(CLEAN_UP_CANDIDATES),
      differing: [],
      failure: null,
    };
    for (const id of candidates.slice(0, CLEAN_UP_CANDIDATES)) {
      const inspected = await runPaseo(["schedule", "inspect", id, "--json"], cli.env, cli.limits);
      if (!inspected.ok) {
        result.unchecked.push(id);
        result.failure ??= { command: "inspect", why: inspected.why };
        continue;
      }
      // A schedule recorded meanwhile is the plugin's own; never deleted here.
      if (cli.store.agentSchedules().some((e) => e.id === id)) continue;
      if (!isMade(inspected.output, id, entry, cli.store.secret)) {
        result.differing.push(id);
        continue;
      }
      const deleted = await deleteInPaseo(cli, id);
      if (deleted.ok) {
        result.deleted.push(id);
        handled.add(id);
      } else {
        result.notDeleted.push(id);
        result.failure ??= { command: "delete", why: deleted.why };
      }
    }
    const standing = result.notDeleted.length + result.unchecked.length + result.differing.length;
    const settled = standing === 0 && (result.deleted.length > 0 || began > Date.parse(entry.dueAt));
    looked.set(entry.id, { result, settled });
  }
  return looked;
}

/** What a look right after a failed create found, and whether that settled its pending clean-up. */
export interface FirstLook {
  result: LeftBehind;
  /** False while the entry stays for a later look. */
  settled: boolean;
}

/** Right after a failed create: looks for its schedule once and clears the entry if that settled it. Never throws. */
export async function firstLook(cli: CliDeps, entry: Marked, clock: () => Date): Promise<FirstLook> {
  const looked = (await look(cli, [entry], clock)).get(entry.id)!;
  // Not removed from the file: removed in memory, and after a restart the next look clears it again.
  if (looked.settled) forgetPending(cli, entry);
  return looked;
}

/**
 * Looks again for the schedules of the pending clean-ups of `projectId` (of every project when null):
 * drops the entries whose schedule would have expired, looks for the rest once, and clears the settled
 * ones. An entry without a mark, from a version before it, is not looked for: nothing tells its
 * schedule from one the owner made, so it is kept until it is dropped. Null when there was nothing
 * pending. Never throws; runs in the project's queue.
 */
export async function lookAgain(cli: CliDeps, clock: () => Date, projectId: string | null): Promise<PendingLooked | null> {
  const entries = cli.store.pendingCleanUps().filter((entry) => projectId === null || entry.projectId === projectId);
  if (entries.length === 0) return null;
  const now = clock();
  const dropped = entries.filter((entry) => !stillCounts(entry.expiresAt, now));
  const live = entries.filter((entry) => stillCounts(entry.expiresAt, now));
  const marked = live.filter((entry): entry is Marked => entry.mark !== undefined);
  const looked = marked.length === 0 ? new Map<string, Looked>() : await look(cli, marked, clock);
  const done = new Set(dropped.map((entry) => entry.id));
  const outcome: PendingLooked = {
    deleted: [],
    differing: [],
    cleared: 0,
    dropped: dropped.length,
    kept: live.length - marked.length,
    failure: null,
    removeFailed: null,
  };
  for (const { result, settled } of looked.values()) {
    if (result.kind === "unread") outcome.failure ??= { command: result.command, why: result.why };
    else {
      outcome.deleted.push(...result.deleted);
      outcome.differing.push(...result.differing);
      if (result.failure !== null) outcome.failure ??= result.failure;
    }
    if (settled) outcome.cleared += 1;
    else outcome.kept += 1;
  }
  for (const [id, { settled }] of looked) if (settled) done.add(id);
  if (done.size > 0) {
    try {
      cli.store.removePendingCleanUps(done);
    } catch (error) {
      outcome.removeFailed = error;
    }
  }
  return outcome;
}

/** How many pending clean-ups of `projectId` still count toward its cap at `now`. */
export function pendingCount(cli: CliDeps, projectId: string, now: Date): number {
  return cli.store.pendingCleanUps().filter((entry) => entry.projectId === projectId && stillCounts(entry.expiresAt, now)).length;
}
