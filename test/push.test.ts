// Stage 1, row 6: a report run stays open and, with push on, the owner gets one push whose text
// the plugin builds itself. Expected values come from spec #1 ("Terms" report line, "Stage 1: push",
// row 6 of "Stage 1: decision table") and ticket #3.
import { test, type TestContext } from "node:test";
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

/** The body of the one push a run with first answer `says` sends. */
async function bodyFor(t: TestContext, says: string, pushLanguage?: "en" | "de"): Promise<string> {
  const host = start(t, { schedules: [{ scheduleId: "sched-1", push: true }], ...(pushLanguage ? { pushLanguage } : {}) });
  const run = addRun(host, { says });
  await host.fire("agent.turn.after", turnAfter(run));
  assert.equal(host.notifications.length, 1, "one push");
  return (host.notifications[0] as { body: string }).body;
}

const ENGLISH: Array<[string, string]> = [
  ["2", "2 new suggestions"],
  ["1 info", "1 new suggestion · FYI"],
  ["3 deadline reply", "3 new suggestions · Deadline · Reply possible"],
];
for (const [says, body] of ENGLISH) {
  test(`English body: ${JSON.stringify(says)} gives ${JSON.stringify(body)}`, async (t) => {
    assert.equal(await bodyFor(t, says), body);
  });
}

const GERMAN: Array<[string, string]> = [
  ["1 info", "1 neuer Vorschlag · zur Info"],
  ["3 deadline reply", "3 neue Vorschläge · Frist · Antwort möglich"],
];
for (const [says, body] of GERMAN) {
  test(`German body: ${JSON.stringify(says)} gives ${JSON.stringify(body)}`, async (t) => {
    assert.equal(await bodyFor(t, says, "de"), body);
  });
}

// Generic report lines: `0`, `123`, an unknown tag, a repeated tag, four tags, free text, Markdown.
const GENERIC = [
  "0",
  "123",
  "2 urgent",
  "2 info info",
  "3 deadline reply info deadline",
  "Found two new listings in the area.",
  "**2** reply",
  "# 2 deadline",
  "- 2 info",
];
for (const says of GENERIC) {
  test(`generic report line ${JSON.stringify(says)} gives "New report"`, async (t) => {
    assert.equal(await bodyFor(t, says, "en"), "New report");
  });
  test(`generic report line ${JSON.stringify(says)} gives "Neuer Bericht" in German`, async (t) => {
    assert.equal(await bodyFor(t, says, "de"), "Neuer Bericht");
  });
}
