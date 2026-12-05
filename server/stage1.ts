// Stage 1: the decision table of spec #1 for the `agent.turn.after` hook. The rows are checked
// in order and the first match decides.
import type { PluginHookContext, PluginHookEvents, PluginNotifications, PluginSettings } from "@getpaseo/plugin/server";
import { enabledSchedule, settingsDefinition } from "../shared/settings";
import { listOpenAgents } from "./agents";
import { isSilent, reportLine } from "./answer";
import { createSerialQueue } from "./serial";
import { log, pushText, stage1Text, type PushResult, type WorkspaceResult } from "./texts";
import { readFirstTurn } from "./timeline";
import { within } from "./within";

type PaseoApi = PluginHookContext["paseo"];
type TurnAfter = PluginHookEvents["agent.turn.after"];

export const MARKER_KEY = "switchboard/handled";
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
 * Why the last check keeps a run its first decision would archive: what the second decision says
 * instead of "archive, for the same schedule". Fixed words for the log.
 */
export type KeptReason = NothingReason | UnreadReason | SkipReason | "not-silent" | "schedule-changed";

type Decision =
  | { row: "nothing"; reason: NothingReason }
  /** The state is unknown, so nothing is done; `error` is what the read threw. */
  | { row: "unread"; reason: UnreadReason; error: unknown }
  | { row: "skip"; scheduleId: string; reason: SkipReason }
  | { row: "archive"; scheduleId: string; workspaceId: string | null }
  | { row: "report"; scheduleId: string; push: { title: string; body: string } | null };

interface Stage1Deps {
  settings: PluginSettings<typeof settingsDefinition.schema>;
  notifications: PluginNotifications;
  now: () => Date;
  /** The IDs of the recorded agent schedules: enabled with push on unless the owner lists them. */
  agentScheduleIds: () => ReadonlySet<string>;
  /** Time limit for one Paseo call; a call over it counts as failed. */
  paseoCallMs: number;
}

function hasMarker(metadata: Readonly<Record<string, unknown>> | undefined): boolean {
  return metadata?.[MARKER_KEY] !== undefined && metadata[MARKER_KEY] !== null;
}

export function createStage1(deps: Stage1Deps) {
  /** Every Paseo call of stage 1 goes through this, so none can hold up a run's queue. */
  const limited = <T>(promise: Promise<T>): Promise<T> => within(promise, deps.paseoCallMs);

  /**
   * Rows 1 to 6 for the run as it is now: every call reads the agent, the settings and the timeline
   * again. `marked` is true for the last check, after this handler wrote the marker itself; row 3
   * is then left out.
   */
  async function decide(event: TurnAfter, paseo: PaseoApi, marked = false): Promise<Decision> {
    const nothing = (reason: NothingReason): Decision => ({ row: "nothing", reason });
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
    const schedule = enabledSchedule(settings.values, scheduleId, deps.agentScheduleIds());
    if (!schedule) return nothing("schedule-not-enabled");

    // Row 3: every run is handled at most once.
    if (!marked && (hasMarker(event.agent.metadata) || hasMarker(snapshot.metadata))) return nothing("already-handled");

    // Row 4: anything but a plain, finished first turn is left to the owner.
    const skip = (reason: SkipReason): Decision => ({ row: "skip", scheduleId, reason });
    // Anything but `completed` counts, including outcome kinds a later Paseo adds.
    const kind: string = event.outcome.kind;
    if (kind !== "completed") {
      return skip(kind === "failed" ? "outcome-failed" : kind === "canceled" ? "outcome-canceled" : "outcome-not-completed");
    }
    if (snapshot.pendingPermissions.length > 0) return skip("pending-permission");
    if (snapshot.archivedAt) return skip("archived");
    const turn = await readFirstTurn(agent, event.turnId, deps.paseoCallMs);
    if (turn.kind === "unreadable") return skip("timeline-unreadable");
    if (turn.kind === "more-than-one-turn") return skip("more-than-one-turn");
    if (turn.answer === null) return skip("no-assistant-text");

    // Rows 5 and 6.
    if (isSilent(turn.answer)) return { row: "archive", scheduleId, workspaceId: snapshot.workspaceId ?? null };
    const push = schedule.push
      ? pushText(settings.values.pushLanguage, refreshed.project?.projectName ?? null, reportLine(turn.answer))
      : null;
    return { row: "report", scheduleId, push };
  }

  /**
   * The last check, for row 5 only: the run is decided again after the marker write, and nothing
   * is awaited between this decision and the archive call. Anything but "archive, for the same
   * schedule" keeps the run (fail closed). The decision is three reads in a row (agent, settings,
   * timeline), each up to the time limit for one Paseo call, and Paseo has no lock on an agent: a
   * change to what an earlier read saw, made during a later read or after the timeline read
   * answered, is not seen. The run's window is from the moment this check begins to read until
   * the archive call.
   */
  async function lastCheck(
    event: TurnAfter,
    paseo: PaseoApi,
    scheduleId: string,
  ): Promise<{ archive: true; workspaceId: string | null } | { archive: false; reason: KeptReason }> {
    const last = await decide(event, paseo, true);
    if (last.row === "report") return { archive: false, reason: "not-silent" };
    if (last.row !== "archive") return { archive: false, reason: last.reason };
    if (last.scheduleId !== scheduleId) return { archive: false, reason: "schedule-changed" };
    return { archive: true, workspaceId: last.workspaceId };
  }

  /** Sends a report run's push once; never retried, never throws. */
  async function sendPush(runId: string, push: { title: string; body: string }): Promise<PushResult> {
    try {
      const result = await limited(
        deps.notifications.send({
          ...push,
          key: `switchboard:run:${runId}`,
          open: { type: "agent", agentId: runId },
        }),
      );
      return { kind: result.status };
    } catch (error) {
      return { kind: "failed", error };
    }
  }

  /** Archives the run's workspace only when no other non-archived agent is in it. */
  async function archiveWorkspace(paseo: PaseoApi, runId: string, workspaceId: string | null): Promise<WorkspaceResult> {
    if (workspaceId === null) return { kind: "none" };
    try {
      const open = await listOpenAgents(paseo, true, deps.paseoCallMs);
      if (open.some((e) => e.agent.workspaceId === workspaceId && e.agent.id !== runId)) {
        return { kind: "kept-shared", workspaceId };
      }
    } catch {
      return { kind: "kept-unknown", workspaceId };
    }
    try {
      const result = await limited(paseo.workspaces.ref(workspaceId).archive());
      if (result.error) return { kind: "failed", workspaceId, error: new Error(result.error) };
      return { kind: "archived", workspaceId };
    } catch (error) {
      return { kind: "failed", workspaceId, error };
    }
  }

  /** Writes the marker, then acts. Returns the decision's log line. */
  async function act(event: TurnAfter, paseo: PaseoApi, decision: Extract<Decision, { scheduleId: string }>): Promise<string> {
    const runId = event.agent.id;
    const agent = paseo.agents.ref(runId);
    const { scheduleId } = decision;
    const outcome = decision.row === "skip" ? "skipped" : decision.row === "archive" ? "archived" : "reported";
    try {
      await limited(agent.setMetadata({ [MARKER_KEY]: { outcome, at: deps.now().toISOString() } }));
    } catch (error) {
      return stage1Text.markerFailed(runId, scheduleId, error);
    }
    switch (decision.row) {
      case "skip":
        return stage1Text.skipped(runId, scheduleId, decision.reason);
      case "report":
        return stage1Text.reported(runId, scheduleId, decision.push ? await sendPush(runId, decision.push) : { kind: "off" });
      case "archive": {
        // The decision is older than the marker write; the run is archived on a new one only.
        const last = await lastCheck(event, paseo, scheduleId);
        if (!last.archive) return stage1Text.notArchived(runId, scheduleId, last.reason);
        try {
          await limited(agent.archive());
        } catch (error) {
          return stage1Text.archiveFailed(runId, scheduleId, error);
        }
        return stage1Text.archived(runId, scheduleId, await archiveWorkspace(paseo, runId, last.workspaceId));
      }
    }
  }

  /** The `agent.turn.after` handler. It never throws; one run is handled at a time. */
  function turnAfter(event: TurnAfter, paseo: PaseoApi): Promise<void> {
    const runId = event.agent.id;
    return queue.run(runId, async () => {
      try {
        const decision = await decide(event, paseo);
        if (decision.row === "nothing") return;
        if (decision.row === "unread") log(stage1Text.unexpected(runId, decision.error));
        else log(await act(event, paseo, decision));
      } catch (error) {
        log(stage1Text.unexpected(runId, error));
      }
    });
  }

  const queue = createSerialQueue();
  return { turnAfter };
}
