// The schedule broker (spec #1 "Stage 3: schedules created by agents", ticket #115): creates the
// schedule through Paseo's CLI in the sender's own project, once the create decided every guard rail
// (`server/writes.ts`), and tells the owner. Nothing is recorded: Paseo's list, read for every
// decision, shows the schedule by its signed mark. A create with an unclear outcome counts toward the
// cap in memory for two CLI time limits; nothing is looked for or deleted after it.
import type { PluginNotifications } from "@getpaseo/plugin/server";
import { SCHEDULE_ID, type Stage3Deps } from "./agent-schedules";
import type { DecisionContext } from "./request-decision";
import type { Sender } from "./requests";
import { RESPONSES, detailText, type DecisionReason, type Response } from "./texts";
import { createSchedule, tellOwnerOfSchedule } from "./writes";

export interface ScheduleDeps {
  ctx: DecisionContext;
  stage3: Stage3Deps;
  notifications: PluginNotifications;
  /** The clock, for when an unclear create stops counting in memory. */
  clock(): Date;
}

export interface ScheduleOutcome {
  response: Response;
  /** The created schedule's ID; null when none was created. */
  schedule: string | null;
  /** The prompt's length in UTF-8 bytes; null when there is no prompt. */
  promptBytes: number | null;
  reason: DecisionReason | null;
  detail: string | null;
}

export async function newSchedule(deps: ScheduleDeps, sender: Sender, fields: Record<string, unknown>): Promise<ScheduleOutcome> {
  const { stage3 } = deps;
  const created = await createSchedule(deps.ctx, stage3, sender, fields);
  if (!created.ok) return { response: created.response, schedule: null, promptBytes: created.promptBytes, reason: created.reason, detail: created.detail };
  const { result, promptBytes, random } = created;
  const refused = (reason: DecisionReason, detail: string | null): ScheduleOutcome => ({
    response: RESPONSES.notFound,
    schedule: null,
    promptBytes,
    reason,
    detail,
  });
  // Paseo may have made the schedule even though the call failed, also later: until its list can
  // show it, the create counts toward the cap in memory, for the create's own time limit and one more.
  const unclear = (failure: string) => {
    const window = 2 * stage3.limits.cliMs;
    stage3.unclear.add(sender.projectId, random, deps.clock().getTime() + window);
    return refused("cli-failed", `${failure}; ${detailText.unclear(window)}`);
  };
  if (!result.ok) {
    const failed = detailText.cli("create", result.why);
    // No CLI ran, so Paseo makes nothing.
    if (result.why.kind === "not-started") return refused("cli-failed", failed);
    return unclear(failed);
  }
  const id = (result.output as { id?: unknown } | null)?.id;
  if (typeof id !== "string" || !SCHEDULE_ID.test(id)) return unclear(detailText.noScheduleId);

  const push = await tellOwnerOfSchedule(deps.notifications, deps.ctx.paseoCallMs, created.language, sender, id);
  return { response: RESPONSES.scheduled(id), schedule: id, promptBytes, reason: null, detail: detailText.push(push) };
}
