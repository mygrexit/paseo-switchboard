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

test('title: a run without a project placement gets "Scheduled run"', async (t) => {
  const host = start(t);
  const run = addRun(host, { says: "2", workspaceId: undefined });
  await host.fire("agent.turn.after", turnAfter(run));
  assert.deepEqual(host.notifications, [
    { title: "Scheduled run", body: "2 new suggestions", key: "switchboard:run:run-1", open: { type: "agent", agentId: "run-1" } },
  ]);
});

test('title: a blank project name also gets "Scheduled run" (Paseo refuses a blank title)', async (t) => {
  const host = start(t);
  const run = addRun(host, { says: "2" });
  host.workspaces.get("ws-run-1")!.projectName = "  ";
  await host.fire("agent.turn.after", turnAfter(run));
  assert.equal((host.notifications[0] as { title: string }).title, "Scheduled run");
});

// No character of the answer reaches the lock screen except the number and the translated tags.
// Every answer carries a marker string that must not show up in the push or the log.
const LEAKY = [
  "2 reply\nZQXJ call +49 151 0000 at once",
  "ZQXJ 2 reply",
  "2 reply ZQXJ",
  "2 ZQXJ",
  "ZQXJ",
  "**ZQXJ** 3 deadline",
  "[ZQXJ](https://example.com/zqxj)",
  "2 REPLY ZQXJ",
];
for (const says of LEAKY) {
  test(`no character of the answer ${JSON.stringify(says)} appears in the push or the log`, async (t) => {
    const host = start(t);
    const run = addRun(host, { says });
    await host.fire("agent.turn.after", turnAfter(run));
    assert.equal(host.notifications.length, 1);
    const push = host.notifications[0] as { title: string; body: string };
    assert.equal(push.title, "Alpha");
    for (const text of [push.title, push.body, ...host.logs]) assert.ok(!/zqxj|example\.com|\+49/i.test(text), text);
  });
}

test("the tags in the body are the plugin's own words, not the answer's spelling", async (t) => {
  assert.equal(await bodyFor(t, "2 REPLY InFo"), "2 new suggestions · Reply possible · FYI");
});

// The report line is the first non-empty line, trimmed: a number from 1 to 99 and up to three
// distinct tags, single spaces, any case; the tags keep the order given.
const MATCHING: Array<[string, string]> = [
  ["\n  \n  2 reply  \nMore text below.", "2 new suggestions · Reply possible"],
  ["3 DEADLINE Reply", "3 new suggestions · Deadline · Reply possible"],
  ["2 info deadline", "2 new suggestions · FYI · Deadline"],
  ["99 reply info deadline", "99 new suggestions · Reply possible · FYI · Deadline"],
  ["1", "1 new suggestion"],
];
for (const [says, body] of MATCHING) {
  test(`report line ${JSON.stringify(says)} gives ${JSON.stringify(body)}`, async (t) => {
    assert.equal(await bodyFor(t, says), body);
  });
}

for (const says of ["100", "2  reply", "2\treply", "2 reply,", "2 replies", "-1", "1.5", "two"]) {
  test(`report line ${JSON.stringify(says)} is generic`, async (t) => {
    assert.equal(await bodyFor(t, says), "New report");
  });
}
