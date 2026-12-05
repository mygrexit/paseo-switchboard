// Review reproduction (Codex blocker 2): GLOSSARY "First answer" is the last assistant text message of
// the run's first turn, and "Silent" needs its first non-empty line to be `silent`; anything else is a
// report. The timeline reader skips blank messages, so an earlier `silent` decides instead.
import { test } from "node:test";
import assert from "node:assert/strict";
import { answer, prompt } from "./harness";
import { addRun, archivedAgents, marker, start, turnAfter } from "./runs";

test("a first turn whose last assistant message is blank is a report, not silent: the run is not archived", async (t) => {
  const host = start(t);
  const run = addRun(host, { timeline: [prompt("Write the status report.", "t1"), answer("silent", "t1"), answer("   ", "t1")] });
  await host.fire("agent.turn.after", turnAfter(run));
  assert.deepEqual(archivedAgents(host), [], "archived on an earlier message although the last one is blank");
  assert.equal((marker(host) as { outcome?: string } | undefined)?.outcome, "reported");
});
