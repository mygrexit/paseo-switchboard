// Stage 1, row 6: a report run stays open and, with push on, the owner gets one push whose text
// the plugin builds itself. Expected values come from spec #1 ("Terms" report line, "Stage 1: push",
// row 6 of "Stage 1: decision table") and ticket #3.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { archivedAgents, archivedWorkspaces, addRun, runRecord, NOW, start, turnAfter } from "./runs";

test("row 6: a report is marked, stays open and sends one push for the run", async (t) => {
  const host = start(t);
  const run = addRun(host, { says: "2" });
  await host.fire("agent.turn.after", turnAfter(run));
  assert.deepEqual(runRecord(host), { outcome: "reported", at: NOW });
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
  ["7 deadline", "7 new suggestions · Deadline"],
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

// Generic report lines: `0`, `123`, a leading zero, an unknown tag, a repeated tag, four tags, free
// text, Markdown.
const GENERIC = [
  "0",
  "07 deadline",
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
  test(`generic report line ${JSON.stringify(says)} gives "New report from a scheduled run"`, async (t) => {
    assert.equal(await bodyFor(t, says, "en"), "New report from a scheduled run");
  });
  test(`generic report line ${JSON.stringify(says)} gives "Neuer Bericht eines geplanten Laufs" in German`, async (t) => {
    assert.equal(await bodyFor(t, says, "de"), "Neuer Bericht eines geplanten Laufs");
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
// Every answer carries a canary string that must not show up in the push or the log.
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

test("defaults: an enabled schedule without push or language settings pushes in English", async (t) => {
  const host = start(t, { schedules: [{ scheduleId: "sched-1" }] });
  const run = addRun(host, { says: "1 info" });
  await host.fire("agent.turn.after", turnAfter(run));
  assert.deepEqual(
    host.notifications.map((n) => (n as { body: string }).body),
    ["1 new suggestion · FYI"],
  );
});

test("push off for the schedule: the report is marked and kept open, and no push is sent", async (t) => {
  const host = start(t, { schedules: [{ scheduleId: "sched-1", push: false }] });
  const run = addRun(host, { says: "3 deadline reply" });
  await host.fire("agent.turn.after", turnAfter(run));
  assert.deepEqual(runRecord(host), { outcome: "reported", at: NOW });
  assert.deepEqual(archivedAgents(host), []);
  assert.deepEqual(host.notifications, []);
});

test("push is per schedule: a schedule with push off does not silence another one", async (t) => {
  const host = start(t, {
    schedules: [
      { scheduleId: "sched-1", push: false },
      { scheduleId: "sched-2", push: true },
    ],
  });
  addRun(host, { id: "run-a", scheduleId: "sched-1", says: "2" });
  addRun(host, { id: "run-b", scheduleId: "sched-2", says: "2" });
  await host.fire("agent.turn.after", turnAfter(host.agents.get("run-a")!));
  await host.fire("agent.turn.after", turnAfter(host.agents.get("run-b")!));
  assert.deepEqual(
    host.notifications.map((n) => (n as { key: string }).key),
    ["switchboard:run:run-b"],
  );
});

test("the run record is written before the push", async (t) => {
  const host = start(t);
  const run = addRun(host, { says: "2" });
  await host.fire("agent.turn.after", turnAfter(run));
  const order = host.calls.map((c) => c.op).filter((op) => op === "agent.setMetadata" || op === "notifications.send");
  assert.deepEqual(order, ["agent.setMetadata", "notifications.send"]);
});

test("when the run record cannot be written, no push is sent (fail closed)", async (t) => {
  const host = start(t);
  const run = addRun(host, { says: "2" });
  host.fail.setMetadata = true;
  await host.fire("agent.turn.after", turnAfter(run));
  assert.deepEqual(host.notifications, []);
});

for (const result of ["rate_limited", "deduplicated", "suppressed", "throw"] as const) {
  test(`a push that is ${result === "throw" ? "refused with an error" : result}: no retry, no crash, one log line without answer text`, async (t) => {
    const host = start(t);
    const run = addRun(host, { says: "2 reply\nZQXJ details" });
    host.notify.result = result;
    await host.fire("agent.turn.after", turnAfter(run));
    await host.fire("agent.turn.after", turnAfter(run));
    assert.equal(host.notifications.length, 1, "sent once, not retried");
    assert.deepEqual(runRecord(host), { outcome: "reported", at: NOW });
    assert.deepEqual(archivedAgents(host), []);
    const lines = host.logs.filter((l) => l.includes("run-1"));
    assert.equal(lines.length, 1, host.logs.join("\n"));
    assert.ok(lines[0]!.includes("sched-1") && /push/.test(lines[0]!), lines[0]);
    assert.ok(!host.logs.some((l) => /zqxj|suggestion/i.test(l)), host.logs.join("\n"));

    // The plugin carries on with the next run.
    host.notify.result = "sent";
    const next = addRun(host, { id: "run-2", says: "1" });
    await host.fire("agent.turn.after", turnAfter(next));
    assert.equal(host.notifications.length, 2);
  });
}

test("a push Paseo 0.21.0 suppresses, as the owner is viewing the run, is logged as such and not retried", async (t) => {
  const host = start(t);
  const run = addRun(host, { says: "2" });
  host.notify.result = "suppressed";
  await host.fire("agent.turn.after", turnAfter(run));
  assert.equal(host.notifications.length, 1);
  assert.deepEqual(
    host.logs.filter((l) => l.includes("run-1")),
    ["switchboard: run run-1 of schedule sched-1: reported; push suppressed by Paseo while the owner views its agent, not retried"],
  );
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
    assert.equal(await bodyFor(t, says), "New report from a scheduled run");
  });
}
