// Review reproduction (Codex blocker 1): stage 1 decides, writes its marker, then archives with the
// decision it made before the marker write. What happens while the marker is written does not count:
// the owner disabling the schedule, or a second turn starting in the run.
import { test } from "node:test";
import assert from "node:assert/strict";
import { prompt } from "./harness";
import { addRun, archivedAgents, start, turnAfter } from "./runs";

/** Runs `meanwhile` when the plugin writes the run's marker, before the write takes effect. */
function duringMarkerWrite(host: ReturnType<typeof start>, meanwhile: () => void) {
  const ref = host.paseo.agents.ref;
  host.paseo.agents.ref = (id: string) => {
    const handle = ref(id);
    const setMetadata = handle.setMetadata;
    handle.setMetadata = async (patch) => {
      meanwhile();
      return setMetadata(patch);
    };
    return handle;
  };
}

test("a schedule the owner disables while the marker is written: the run is not archived", async (t) => {
  const host = start(t);
  const run = addRun(host);
  duringMarkerWrite(host, () => void host.setSettings({ schedules: [] }));
  await host.fire("agent.turn.after", turnAfter(run));
  assert.deepEqual(archivedAgents(host), [], "archived although its schedule was no longer enabled");
});

test("a second turn that starts while the marker is written: the run is not archived", async (t) => {
  const host = start(t);
  const run = addRun(host);
  duringMarkerWrite(host, () => {
    const agent = host.agents.get(run.id)!;
    if (agent.timeline !== "unreadable") agent.timeline.push(prompt("Keep this chat open, I have a question.", "t2"));
    agent.running = true;
  });
  await host.fire("agent.turn.after", turnAfter(run));
  assert.deepEqual(archivedAgents(host), [], "archived although it is no longer a one-turn run");
});
