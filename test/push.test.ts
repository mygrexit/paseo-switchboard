// Stage 1, row 6: a report run stays open and, with push on, the owner gets one push whose text
// the plugin builds itself. Expected values come from spec #1 ("Terms" report line, "Stage 1: push",
// row 6 of "Stage 1: decision table") and ticket #3.
import { test } from "node:test";
import assert from "node:assert/strict";
import { archivedAgents, archivedWorkspaces, addRun, marker, NOW, start, turnAfter } from "./runs";

test("row 6: a report is marked, stays open and sends one push to the run's chat", async (t) => {
  const host = start(t);
  const run = addRun(host, { says: "2" });
  await host.fire("agent.turn.after", turnAfter(run));
  assert.deepEqual(marker(host), { outcome: "reported", at: NOW });
  assert.deepEqual(archivedAgents(host), []);
  assert.deepEqual(archivedWorkspaces(host), []);
  assert.deepEqual(host.notifications, [
    { title: "Alpha", body: "2 new suggestions", key: "switchboard:run:run-1", open: { type: "agent", agentId: "run-1" } },
  ]);
});
