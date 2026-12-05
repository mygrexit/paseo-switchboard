// Stage 1's decision: the decision table of spec #1 for the `agent.turn.after` hook. The rows are
// checked in order and the first match decides. It is the one decision of every stage-1 write: the
// run record, the push, the archive of the run and the archive of its workspace each call it in full,
// immediately before their Paseo call (`server/writes.ts`).
import type { PluginHookContext, PluginHookEvents, PluginSettings } from "@getpaseo/plugin/server";
import { enabledSchedule, stage3Rules, type settingsDefinition } from "../shared/settings";
import { isSilent, reportLine } from "./answer";
import { pushText } from "./texts";
import { readFirstTurn, type FirstTurn } from "./timeline";
import { within } from "./within";

type PaseoApi = PluginHookContext["paseo"];
export type TurnAfter = PluginHookEvents["agent.turn.after"];

export const RUN_RECORD_KEY = "switchboard/handled";
export const SCHEDULE_LABEL = "paseo.schedule-id";
const PARENT_LABEL = "paseo.parent-agent-id";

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
  settings: PluginSettings<typeof settingsDefinition.schema>;
  /**
   * Whether a schedule is an agent schedule of a project: one `paseo schedule ls` shows it with a mark
   * that names that project and verifies. False when the list cannot be read.
   */
  isAgentSchedule(scheduleId: string, projectId: string): Promise<boolean>;
  /** Time limit for one Paseo call; a call over it counts as failed. */
  paseoCallMs: number;
}

function hasRunRecord(metadata: Readonly<Record<string, unknown>> | undefined): boolean {
  return metadata?.[RUN_RECORD_KEY] !== undefined && metadata[RUN_RECORD_KEY] !== null;
}

/**
 * Rows 1 to 6 for the run as it is now: every call reads the agent, the settings and (but for an
 * archived run, see `RunStage`) the timeline again, one after the other, each under the time limit
 * for one Paseo call; for a schedule the owner did not list, while stage 3 is on for the run's
 * project, Paseo's schedule list as well, after the settings.
 */
export async function decideRun(deps: RunDecisionDeps, event: TurnAfter, paseo: PaseoApi, stage: RunStage): Promise<RunDecision> {
  const limited = <T>(promise: Promise<T>): Promise<T> => within(promise, deps.paseoCallMs);
  const nothing = (reason: NothingReason): RunDecision => ({ row: "nothing", reason });
  // Row 1: background agents and subagents are not runs.
  if (event.agent.background || event.agent.parentAgentId !== null) return nothing("background-or-subagent");
  const agent = paseo.agents.ref(event.agent.id);
  let refreshed: Awaited<ReturnType<typeof agent.refresh>>;
  try {
    refreshed = await limited(agent.refresh());
  } catch (error) {
    return { row: "unread", reason: "agent-unreadable", error };
  }
  if (!refreshed) return nothing("agent-gone");
  const snapshot = refreshed.agent;
  if (snapshot.background === true || snapshot.labels[PARENT_LABEL] !== undefined) return nothing("background-or-subagent");

  // Row 2: only runs of enabled schedules.
  const scheduleId = snapshot.labels[SCHEDULE_LABEL];
  if (scheduleId === undefined) return nothing("no-schedule-label");
  let settings: Awaited<ReturnType<typeof deps.settings.read>>;
  try {
    settings = await limited(deps.settings.read());
  } catch (error) {
    return { row: "unread", reason: "settings-unreadable", error };
  }
  if (settings.status !== "ready") return nothing("settings-invalid");
  // A schedule the owner did not list is enabled as an agent schedule of the run's project, only while
  // stage 3 is on for that project and Paseo's list, read for this case only, shows it with its mark.
  const projectId = refreshed.project?.projectKey;
  const agentSchedule =
    enabledSchedule(settings.values, scheduleId) === null &&
    typeof projectId === "string" &&
    stage3Rules(settings.values, projectId) !== null &&
    (await deps.isAgentSchedule(scheduleId, projectId));
  const schedule = enabledSchedule(settings.values, scheduleId, agentSchedule ? new Set([scheduleId]) : undefined);
  if (!schedule) return nothing("schedule-not-enabled");

  // Row 3: every run is handled at most once.
  if (stage === "first" && (hasRunRecord(event.agent.metadata) || hasRunRecord(snapshot.metadata))) return nothing("already-handled");

  // Row 4: anything but a plain, finished first turn is left to the owner.
  const skip = (reason: SkipReason): RunDecision => ({ row: "skip", scheduleId, reason });
  // Anything but `completed` counts, including outcome kinds a later Paseo adds.
  const kind: string = event.outcome.kind;
  if (kind !== "completed") {
    return skip(kind === "failed" ? "outcome-failed" : kind === "canceled" ? "outcome-canceled" : "outcome-not-completed");
  }
  if (snapshot.pendingPermissions.length > 0) return skip("pending-permission");
  if (typeof stage === "string" && snapshot.archivedAt) return skip("archived");
  const turn = typeof stage === "string" ? await readFirstTurn(agent, event.turnId, deps.paseoCallMs) : stage.archived.turn;
  if (turn.kind === "unreadable") return skip("timeline-unreadable");
  if (turn.kind === "more-than-one-turn") return skip("more-than-one-turn");
  if (turn.answer === null) return skip("no-assistant-text");

  // Rows 5 and 6.
  if (isSilent(turn.answer)) return { row: "archive", scheduleId, workspaceId: snapshot.workspaceId ?? null, turn };
  const push = schedule.push ? pushText(settings.values.pushLanguage, refreshed.project?.projectName ?? null, reportLine(turn.answer)) : null;
  return { row: "report", scheduleId, push };
}
