// Review reproduction: stage 1 reads the settings (row 2) before the timeline read and the marker
// write; what the owner saves meanwhile does not count.
import { test } from "node:test";
import assert from "node:assert/strict";
import { addRun, archivedAgents, start, turnAfter } from "./runs";

test("a schedule the owner disables during the run's timeline read: the run is not archived", async (t) => {
  const host = start(t);
  const run = addRun(host);
  const ref = host.paseo.agents.ref;
  host.paseo.agents.ref = (id: string) => {
    const handle = ref(id);
    const refetch = handle.timeline.refetch;
    handle.timeline.refetch = async (options: any) => {
      // The owner removes the schedule from the list while the timeline is read.
      void host.setSettings({ schedules: [] });
      return refetch(options);
    };
    return handle;
  };
  await host.fire("agent.turn.after", turnAfter(run));
  assert.deepEqual(archivedAgents(host), [], "archived although its schedule was no longer enabled");
});
