// Stage 1's decision: the decision table of spec #1 for the `agent.turn.after` hook. The rows are
// checked in order and the first match decides. It is the one decision of every stage-1 write: the
// run record, the push, the archive of the run and the archive of its workspace each call it in full,
// immediately before their Paseo call (`server/writes.ts`).
import type { PluginHookContext, PluginHookEvents } from "@getpaseo/plugin/server";
import { enabledSchedule } from "../shared/settings";
import { isAgentSchedule } from "./agent-schedules";
import { isSilent, reportLine } from "./answer";
import type { FirstTurn, Reads } from "./reads";
import { pushText } from "./texts";

type PaseoApi = PluginHookContext["paseo"];
export type TurnAfter = PluginHookEvents["agent.turn.after"];

export const RUN_RECORD_KEY = "switchboard/handled";
export const SCHEDULE_LABEL = "paseo.schedule-id";
const PARENT_LABEL = "paseo.parent-agent-id";

type Snapshot = { background?: boolean; labels: Readonly<Record<string, string>> };

/** Whether Paseo's snapshot shows a background agent or a subagent: neither is a run (GLOSSARY "Run"). */
const backgroundOrSubagent = (snapshot: Snapshot) => snapshot.background === true || snapshot.labels[PARENT_LABEL] !== undefined;

/**
 * The schedule ID of a run as Paseo's snapshot shows the agent (GLOSSARY "Run"): its `paseo.schedule-id`, unless it is
 * a background agent or a subagent or the label is blank; else null.
 */
export function runScheduleOf(snapshot: Snapshot): string | null {
  if (backgroundOrSubagent(snapshot)) return null;
  const id = snapshot.labels[SCHEDULE_LABEL];
  return id === undefined || id.trim() === "" ? null : id;
}

/** Why row 4 applies; fixed words for the log. */
export type SkipReason =
  | "outcome-failed"
  | "outcome-canceled"
  | "outcome-not-completed"
  | "pending-permission"
  | "archived"
  | "timeline-unreadable"
  | "more-than-one-turn"
  | "no-assistant-text";

/** Why rows 1 to 3 leave an agent alone; fixed words for the log. */
type NothingReason =
  | "background-or-subagent"
  | "agent-gone"
  | "no-schedule-label"
  | "settings-invalid"
  | "schedule-not-enabled"
  | "already-handled";

/** A read before row 4 that failed or ran over its time limit; fixed words for the log. */
type UnreadReason = "agent-unreadable" | "settings-unreadable";

/**
 * Why a write after the run record does not happen: what the decision says now instead of the row the
 * write needs, for the same schedule. Fixed words for the log.
 */
export type KeptReason = NothingReason | UnreadReason | SkipReason | "not-silent" | "not-report" | "schedule-changed";

export type RunDecision =
  | { row: "nothing"; reason: NothingReason }
  /** The state is unknown, so nothing is done; `error` is what the read threw. */
  | { row: "unread"; reason: UnreadReason; error: unknown }
  | { row: "skip"; scheduleId: string; reason: SkipReason }
  /** `turn` is the timeline read the row was decided on. */
  | { row: "archive"; scheduleId: string; workspaceId: string | null; turn: FirstTurn }
  | { row: "report"; scheduleId: string; push: { title: string; body: string } | null };

/**
 * Where the run stands when it is decided: `first` before the run record; `marked` after this handler
 * wrote the run record itself, so row 3 is left out; `archived` after this handler archived the run
 * itself on the last check's decision, so row 4's check for an archived agent is left out too, and the
 * timeline is not read again: the last check's read stands for it. A closed, archived run's timeline
 * cannot change, and Paseo answers a timeline read of an archived agent by reloading it in history
 * mode and rebuilding the timeline from the provider's history, with turn IDs that may differ, or not
 * at all.
 */
export type RunStage = "first" | "marked" | { archived: Extract<RunDecision, { row: "archive" }> };

export interface RunDecisionDeps {
  /** Stage 1's reads with `paseo`: each, Paseo's schedule list too, under the time limit for one Paseo call. */
  reads(paseo: PaseoApi): Reads;
  /** The secret schedule marks are signed with; null without the private store (no agent schedule then). */
  secret: Buffer | null;
}

function hasRunRecord(metadata: Readonly<Record<string, unknown>> | undefined): boolean {
  return metadata?.[RUN_RECORD_KEY] !== undefined && metadata[RUN_RECORD_KEY] !== null;
}

/**
 * Rows 1 to 6 for the run as it is now: every call reads the agent, the settings and (but for an
 * archived run, see `RunStage`) the timeline again, one after the other; for a schedule the owner did
 * not list in a project with settings for schedules set by agents, Paseo's schedule list as well, after the
 * settings. An agent Paseo answers for with another ID counts as gone.
 */
export async function decideRun(deps: RunDecisionDeps, event: TurnAfter, paseo: PaseoApi, stage: RunStage): Promise<RunDecision> {
  const reads = deps.reads(paseo);
  const nothing = (reason: NothingReason): RunDecision => ({ row: "nothing", reason });
  // Row 1: background agents and subagents are not runs.
  if (event.agent.background || event.agent.parentAgentId !== null) return nothing("background-or-subagent");
  const now = await reads.agent(event.agent.id);
  if (now.state === "unread") return { row: "unread", reason: "agent-unreadable", error: now.error };
  if (now.state === "unknown") return nothing("agent-gone");
  const snapshot = now.agent;
  if (backgroundOrSubagent(snapshot)) return nothing("background-or-subagent");

  // Row 2: only runs of enabled schedules.
  const scheduleId = snapshot.labels[SCHEDULE_LABEL];
  if (scheduleId === undefined) return nothing("no-schedule-label");
  const settings = await reads.settings();
  if (settings.state === "unread") return { row: "unread", reason: "settings-unreadable", error: settings.error };
  if (settings.state === "invalid") return nothing("settings-invalid");
  // A schedule the owner did not list is enabled as an agent schedule of the run's project while Paseo's list, read
  // for this case only, shows it with its mark, whatever the project allows now: tidying up gives no new rights. Only a
  // project with settings for schedules set by agents can have one (they are created only while it allows them, and its
  // settings are removed only once Paseo lists none still running), so no other run costs a list read.
  const projectId = now.project?.id;
  const secret = deps.secret;
  const agentSchedule =
    enabledSchedule(settings.values, scheduleId) === null &&
    projectId !== undefined &&
    Object.hasOwn(settings.values.agentSchedules, projectId) &&
    secret !== null &&
    (await agentScheduleListed(reads, secret, scheduleId, projectId));
  const schedule = enabledSchedule(settings.values, scheduleId, agentSchedule ? new Set([scheduleId]) : undefined);
  if (!schedule) return nothing("schedule-not-enabled");

  // Row 3: every run is handled at most once. Premise of leaving it out after the run record: this handler wrote
  // the run record itself (another writer replacing it within the same moment is accepted, #145).
  if (stage === "first" && (hasRunRecord(event.agent.metadata) || hasRunRecord(now.metadata))) return nothing("already-handled");

  // Row 4: anything but a plain, finished first turn is left to the owner.
  const skip = (reason: SkipReason): RunDecision => ({ row: "skip", scheduleId, reason });
  // Anything but `completed` counts, including outcome kinds a later Paseo adds.
  const kind: string = event.outcome.kind;
  if (kind !== "completed") {
    return skip(kind === "failed" ? "outcome-failed" : kind === "canceled" ? "outcome-canceled" : "outcome-not-completed");
  }
  if (snapshot.pendingPermissions.length > 0) return skip("pending-permission");
  // Premise of leaving this check and the timeline read out for `archived`: the run is still archived (one opened
  // again between its archive and this decision is accepted, `.out-of-scope/stage1-last-check-window.md`).
  if (typeof stage === "string" && now.state === "archived") return skip("archived");
  const turn = typeof stage === "string" ? await reads.firstTurn(event.agent.id, event.turnId) : stage.archived.turn;
  if (turn.kind === "unreadable") return skip("timeline-unreadable");
  if (turn.kind === "more-than-one-turn") return skip("more-than-one-turn");
  if (turn.answer === null) return skip("no-assistant-text");

  // Rows 5 and 6.
  if (isSilent(turn.answer)) return { row: "archive", scheduleId, workspaceId: snapshot.workspaceId ?? null, turn };
  const push = schedule.push ? pushText(settings.values.pushLanguage, now.project?.name ?? null, reportLine(turn.answer)) : null;
  return { row: "report", scheduleId, push };
}

/** Whether one `paseo schedule ls` shows `scheduleId` as an agent schedule of `projectId`; false when the list cannot be read. */
async function agentScheduleListed(reads: Reads, secret: Buffer, scheduleId: string, projectId: string): Promise<boolean> {
  const listed = await reads.scheduleList();
  return listed.ok && isAgentSchedule(secret, listed.rows, scheduleId, projectId);
}
