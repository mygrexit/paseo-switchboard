import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/** The schedule IDs on visible (non-archived, non-background) run agents, sorted, each once. */
export const seenSchedulesRpc = defineRpc({
  name: "switchboard.seen-schedules",
  input: z.object({}),
  output: z.object({ scheduleIds: z.array(z.string()) }),
});
