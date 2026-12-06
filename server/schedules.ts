// The schedule broker (spec #1 "Stage 3: schedules created by agents"): creates the schedule through
// Paseo's CLI in the sender's own project, once the create decided every guard rail
// (`server/writes.ts`), records it as an agent schedule, and tells the owner. A create that failed is
// followed by a look for the schedule Paseo may have made anyway.
import type { PluginNotifications } from "@getpaseo/plugin/server";
import type { CliDeps } from "./agent-schedules";
import { firstLook, forgetPending, keepPending, type Marked } from "./left-behind";
import type { DecisionContext } from "./request-decision";
import type { Sender } from "./requests";
import { SCHEDULE_ID } from "./store";
import { RESPONSES, detailText, type DecisionReason, type Response } from "./texts";
import { createSchedule, discardSchedule, tellOwnerOfSchedule } from "./writes";

export interface ScheduleDeps {
  ctx: DecisionContext;
  cli: CliDeps;
  notifications: PluginNotifications;
  /** The clock, for when a create's pending clean-up becomes due. */
  clock(): Date;
}

export interface ScheduleOutcome {
  response: Response;
  /** The created schedule's ID; null when none was created and kept. */
  schedule: string | null;
  /** The prompt's length in UTF-8 bytes; null when there is no prompt. */
  promptBytes: number | null;
  reason: DecisionReason | null;
  detail: string | null;
}

export async function newSchedule(deps: ScheduleDeps, sender: Sender, fields: Record<string, unknown>): Promise<ScheduleOutcome> {
  const { cli } = deps;
  const created = await createSchedule<Marked>(deps.ctx, cli, sender, fields, (making) => keepPending(cli, making, deps.clock));
  if (!created.ok) return { response: created.response, schedule: null, promptBytes: created.promptBytes, reason: created.reason, detail: created.detail };
  const { pending, result, promptBytes, dropped } = created;
  const refused = (reason: DecisionReason, detail: string | null): ScheduleOutcome => ({
    response: RESPONSES.notFound,
    schedule: null,
    promptBytes,
    reason,
    detail,
  });
  // Paseo may have made the schedule even though the call failed, also later: it is looked for until
  // it is found and deleted or can no longer appear, and its entry counts toward the cap until then.
  const leftBehind = async () => {
    const looked = await firstLook(cli, pending, deps.clock);
    return [detailText.leftBehind(looked.result), detailText.later(looked.settled)].filter((part) => part !== null).join("; ");
  };
  if (!result.ok) {
    const failed = detailText.cli("create", result.why);
    if (result.why.kind === "not-started") {
      // No CLI ran, so there is no schedule the entry could stand for.
      forgetPending(cli, pending);
      return refused("cli-failed", failed);
    }
    return refused("cli-failed", `${failed}; ${await leftBehind()}`);
  }
  const id = (result.output as { id?: unknown } | null)?.id;
  if (typeof id !== "string" || !SCHEDULE_ID.test(id)) return refused("cli-failed", `${detailText.noScheduleId}; ${await leftBehind()}`);

  try {
    cli.store.addAgentSchedule({
      id,
      projectId: sender.projectId,
      createdBy: sender.agentId,
      created: deps.ctx.now.toISOString(),
      expiresAt: pending.expiresAt,
    });
  } catch (error) {
    // A schedule the plugin cannot record is one it could never list, delete or tidy up. The store
    // keeps in memory what it could not write; it is taken out again, so the schedule is not recorded.
    try {
      cli.store.removeAgentSchedules(new Set([id]));
    } catch {
      // Removed in memory; the file never held it.
    }
    const deleted = await discardSchedule(cli, id);
    // While it could not be deleted, its pending clean-up stays: the schedule counts toward the cap
    // and is looked for again like any left-behind one, also after a restart.
    if (deleted.ok) forgetPending(cli, pending);
    return refused("record-failed", detailText.unrecorded(id, error, deleted.ok ? null : deleted.why));
  }
  // Recorded: the entry stands for nothing any more.
  const forgotten = forgetPending(cli, pending);

  const push = await tellOwnerOfSchedule(deps.notifications, deps.ctx.paseoCallMs, created.language, sender, id);
  const detail = [dropped, forgotten === null ? null : detailText.pendingNotRemoved(forgotten.error), detailText.push(push)]
    .filter((part) => part !== null)
    .join("; ");
  return { response: RESPONSES.scheduled(id), schedule: id, promptBytes, reason: null, detail };
}
