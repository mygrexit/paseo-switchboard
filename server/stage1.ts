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

type Decision =
  | { row: "nothing" }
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

  async function decide(event: TurnAfter, paseo: PaseoApi): Promise<Decision> {
    // Row 1: background agents and subagents are not runs.
    if (event.agent.background || event.agent.parentAgentId !== null) return { row: "nothing" };
    const agent = paseo.agents.ref(event.agent.id);
    const refreshed = await limited(agent.refresh());
    if (!refreshed) return { row: "nothing" };
    const snapshot = refreshed.agent;
    if (snapshot.background === true || snapshot.labels[PARENT_LABEL] !== undefined) return { row: "nothing" };

    // Row 2: only runs of enabled schedules.
    const scheduleId = snapshot.labels[SCHEDULE_LABEL];
    if (scheduleId === undefined) return { row: "nothing" };
    const settings = await limited(deps.settings.read());
    if (settings.status !== "ready") return { row: "nothing" };
    const schedule = enabledSchedule(settings.values, scheduleId, deps.agentScheduleIds());
    if (!schedule) return { row: "nothing" };

    // Row 3: every run is handled at most once.
    if (hasMarker(event.agent.metadata) || hasMarker(snapshot.metadata)) return { row: "nothing" };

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
  async function act(paseo: PaseoApi, runId: string, decision: Exclude<Decision, { row: "nothing" }>): Promise<string> {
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
      case "archive":
        try {
          await limited(agent.archive());
        } catch (error) {
          return stage1Text.archiveFailed(runId, scheduleId, error);
        }
        return stage1Text.archived(runId, scheduleId, await archiveWorkspace(paseo, runId, decision.workspaceId));
    }
  }

  /** The `agent.turn.after` handler. It never throws; one run is handled at a time. */
  function turnAfter(event: TurnAfter, paseo: PaseoApi): Promise<void> {
    const runId = event.agent.id;
    return queue.run(runId, async () => {
      try {
        const decision = await decide(event, paseo);
        if (decision.row !== "nothing") log(await act(paseo, runId, decision));
      } catch (error) {
        log(stage1Text.unexpected(runId, error));
      }
    });
  }

  const queue = createSerialQueue();
  return { turnAfter };
}
