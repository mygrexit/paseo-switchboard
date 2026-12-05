// Schedules left behind by a failed `paseo schedule create` (spec #1 "Stage 3", ticket #43). Paseo
// cannot cancel a create, so one the CLI gave up on may still make its schedule, also after the
// clean-up's first look. Every such create leaves a pending clean-up for its project in the private
// folder: looked for right away, then again at the project's next stage-3 request and when the plugin
// stops, always in the project's queue. A found schedule is deleted. An entry is cleared once its
// schedule was deleted, or once a list read that began after its due time did not show it; it is
// dropped once the schedule would have expired. Until then it counts toward the project's cap.
import { createHmac, randomBytes } from "node:crypto";
import { cronCadence, stillCounts, type CliDeps } from "./agent-schedules";
import { runPaseo, type CliFailure } from "./cli";
import { SCHEDULE_ID, type PendingCleanUp } from "./store";
import type { LeftBehind, PendingLooked } from "./texts";

/** What a request asked Paseo to create, to recognise the schedule when the create call failed. */
export interface Made {
  /** The name as passed, with the "Switchboard: " prefix. */
  name: string;
  cron: string;
  timeZone: string | null;
  provider: string;
  mode: string;
  root: string;
  prompt: string;
  /** When the request began, on the plugin's clock. */
  from: number;
}

/** The most schedules one pending clean-up inspects per look. */
const CLEAN_UP_CANDIDATES = 5;

/** The prompt's MAC with the badge secret: recognises the prompt without keeping it. */
function promptMac(secret: Buffer, prompt: string): string {
  return createHmac("sha256", secret).update(`prompt:${prompt}`, "utf8").digest("hex");
}

/** The pending clean-up for a failed create of `made` in `projectId`, due at `dueAt`, until `expiresAt`. */
export function pendingFor(secret: Buffer, projectId: string, made: Made, dueAt: Date, expiresAt: Date): PendingCleanUp {
  return {
    id: randomBytes(8).toString("hex"),
    projectId,
    name: made.name,
    cron: made.cron,
    timeZone: made.timeZone,
    provider: made.provider,
    mode: made.mode,
    root: made.root,
    promptMac: promptMac(secret, made.prompt),
    from: new Date(made.from).toISOString(),
    dueAt: dueAt.toISOString(),
    expiresAt: expiresAt.toISOString(),
  };
}

/** Whether `paseo schedule inspect --json` shows exactly the schedule `entry` stands for, created during its request. */
function isMade(value: unknown, id: string, entry: PendingCleanUp, secret: Buffer): boolean {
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
  /** Whether the entry is done with: its schedule deleted, or not shown by a list read begun after its due time. */
  settled: boolean;
}

/**
 * One look for the schedules of `entries`: one `ls`, then `inspect` and `delete` per candidate. A
 * candidate must be missing from the plugin's list, not completed, and match Paseo's list in name,
 * cadence and target; `inspect` must then show the same prompt, working directory, mode and a
 * creation time no earlier than the request. Never throws.
 */
async function look(cli: CliDeps, entries: readonly PendingCleanUp[], clock: () => Date): Promise<Map<string, Looked>> {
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
    const cadence = cronCadence(entry.cron, entry.timeZone);
    const recorded = new Set(cli.store.agentSchedules().map((e) => e.id));
    const candidates = rows
      .filter((row): row is { id: string } => {
        const r = row as { id?: unknown; name?: unknown; cadence?: unknown; target?: unknown; status?: unknown } | null;
        return (
          typeof r?.id === "string" &&
          SCHEDULE_ID.test(r.id) &&
          !recorded.has(r.id) &&
          !handled.has(r.id) &&
          r.status !== "completed" &&
          r.name === entry.name &&
          r.cadence === cadence &&
          r.target === `new-agent:${entry.provider}`
        );
      })
      .map((row) => row.id)
      .slice(0, CLEAN_UP_CANDIDATES);
    const result: LeftBehind & { kind: "checked" } = { kind: "checked", deleted: [], notDeleted: [], unchecked: [], failure: null };
    for (const id of candidates) {
      const inspected = await runPaseo(["schedule", "inspect", id, "--json"], cli.env, cli.limits);
      if (!inspected.ok) {
        result.unchecked.push(id);
        result.failure ??= { command: "inspect", why: inspected.why };
        continue;
      }
      // A schedule recorded meanwhile is the plugin's own; never deleted here.
      if (!isMade(inspected.output, id, entry, cli.store.secret) || cli.store.agentSchedules().some((e) => e.id === id)) continue;
      const deleted = await runPaseo(["schedule", "delete", id, "--json"], cli.env, cli.limits);
      if (deleted.ok) {
        result.deleted.push(id);
        handled.add(id);
      } else {
        result.notDeleted.push(id);
        result.failure ??= { command: "delete", why: deleted.why };
      }
    }
    const settled =
      result.notDeleted.length === 0 && (result.deleted.length > 0 || (result.unchecked.length === 0 && began > Date.parse(entry.dueAt)));
    looked.set(entry.id, { result, settled });
  }
  return looked;
}

/** What became of a failed create's pending clean-up right away. */
export interface FirstLook {
  result: LeftBehind;
  /** Null when the entry is settled; else whether it is kept on disk too, or why it could not be written. */
  later: { kept: true } | { kept: false; error: unknown } | null;
}

/**
 * Right after a failed create: keeps its pending clean-up first, so it is never lost (in memory also
 * when the list cannot be written), then looks for the schedule once and clears the entry if that
 * settled it. Never throws.
 */
export async function firstLook(cli: CliDeps, entry: PendingCleanUp, clock: () => Date): Promise<FirstLook> {
  let notWritten: unknown = null;
  try {
    cli.store.addPendingCleanUp(entry);
  } catch (error) {
    notWritten = error;
  }
  const looked = (await look(cli, [entry], clock)).get(entry.id)!;
  if (!looked.settled) return { result: looked.result, later: notWritten === null ? { kept: true } : { kept: false, error: notWritten } };
  try {
    cli.store.removePendingCleanUps(new Set([entry.id]));
  } catch {
    // Removed in memory; after a restart the next look clears it again.
  }
  return { result: looked.result, later: null };
}

/**
 * Looks again for the schedules of the pending clean-ups of `projectId` (of every project when null):
 * drops the entries whose schedule would have expired, looks for the rest once, and clears the settled
 * ones. Null when there was nothing pending. Never throws; runs in the project's queue.
 */
export async function lookAgain(cli: CliDeps, clock: () => Date, projectId: string | null): Promise<PendingLooked | null> {
  const entries = cli.store.pendingCleanUps().filter((entry) => projectId === null || entry.projectId === projectId);
  if (entries.length === 0) return null;
  const now = clock();
  const dropped = entries.filter((entry) => !stillCounts(entry.expiresAt, now));
  const live = entries.filter((entry) => stillCounts(entry.expiresAt, now));
  const looked = live.length === 0 ? new Map<string, Looked>() : await look(cli, live, clock);
  const done = new Set(dropped.map((entry) => entry.id));
  const outcome: PendingLooked = { deleted: [], cleared: 0, dropped: dropped.length, kept: 0, failure: null, removeFailed: null };
  for (const { result, settled } of looked.values()) {
    if (result.kind === "unread") outcome.failure ??= { command: result.command, why: result.why };
    else {
      outcome.deleted.push(...result.deleted);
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
