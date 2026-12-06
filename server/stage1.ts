// Stage 1: the `agent.turn.after` hook. The run is decided (`server/run-decision.ts`) and marked, then
// acted on; every write decides the run again itself (`server/writes.ts`).
import type { PluginHookContext } from "@getpaseo/plugin/server";
import type { TurnAfter } from "./run-decision";
import { createSerialQueue } from "./serial";
import { log, stage1Text } from "./texts";
import { archiveRun, archiveRunWorkspace, markRun, pushReport, type RunWriteDeps } from "./writes";

type PaseoApi = PluginHookContext["paseo"];

export function createStage1(writes: RunWriteDeps) {

  /** Marks the run, then acts. Returns the decision's log line, or null for a run left alone. */
  async function handle(event: TurnAfter, paseo: PaseoApi): Promise<string | null> {
    const runId = event.agent.id;
    const marked = await markRun(writes, event, paseo);
    if (marked.kind === "nothing") return null;
    if (marked.kind === "unread") return stage1Text.unexpected(runId, marked.error);
    if (marked.kind === "not-marked") return stage1Text.runRecordFailed(runId, marked.scheduleId, marked.error);
    const { decision } = marked;
    const { scheduleId } = decision;
    switch (decision.row) {
      case "skip":
        return stage1Text.skipped(runId, scheduleId, decision.reason);
      case "report":
        return stage1Text.reported(runId, scheduleId, await pushReport(writes, event, paseo, scheduleId));
      case "archive": {
        const archived = await archiveRun(writes, event, paseo, scheduleId);
        if (archived.kind === "kept") return stage1Text.notArchived(runId, scheduleId, archived.reason);
        if (archived.kind === "failed") return stage1Text.archiveFailed(runId, scheduleId, archived.error);
        return stage1Text.archived(runId, scheduleId, await archiveRunWorkspace(writes, event, paseo, archived));
      }
    }
  }

  /** The `agent.turn.after` handler. It never throws; one run is handled at a time. */
  function turnAfter(event: TurnAfter, paseo: PaseoApi): Promise<void> {
    const runId = event.agent.id;
    return queue.run(runId, async () => {
      try {
        const line = await handle(event, paseo);
        if (line !== null) log(line);
      } catch (error) {
        log(stage1Text.unexpected(runId, error));
      }
    });
  }

  const queue = createSerialQueue();
  return { turnAfter };
}
