// Stage 1's last check (#77, #78): right before it archives a silent run, the plugin reads the
// settings, the run and its timeline again. Whatever no longer holds, and any read that fails or
// runs over its time limit, keeps the run: open, with its run record, without a push, and with one log
// line that says it was not archived and names the reason with a fixed word. Expected values come
// from the Agent Brief in #77.
import { test } from "node:test";
import assert from "node:assert/strict";
import { answer, prompt, type FakeAgent, type Host } from "./harness";
import { addRun, archivedAgents, archivedWorkspaces, duringRunRecordWrite, runRecord, start, turnAfter } from "./runs";

/** The run's timeline; every run of these tests has a readable one. */
function timelineOf(run: FakeAgent) {
  assert.notEqual(run.timeline, "unreadable");
  return run.timeline as Exclude<FakeAgent["timeline"], "unreadable">;
}

/**
 * The run was kept by the last check: nothing archived, the run record written, no push, and one log
 * line for the run that says so with `reason` and without the run's text.
 */
function assertKept(host: Host, reason: string) {
  assert.deepEqual(archivedAgents(host), []);
  assert.deepEqual(archivedWorkspaces(host), []);
  assert.notEqual(runRecord(host), undefined, "the run keeps its run record");
  assert.deepEqual(host.notifications, []);
  const lines = host.logs.filter((l) => l.includes("run-1"));
  assert.equal(lines.length, 1, host.logs.join("\n"));
  assert.ok(lines[0]!.includes("sched-1") && lines[0]!.includes("not archived"), lines[0]);
  assert.ok(lines[0]!.endsWith(`(${reason})`), lines[0]);
  assert.ok(!host.logs.some((l) => /ACME|within \d+ ms|unavailable|failed/.test(l)), host.logs.join("\n"));
}

const CHANGES: Array<{ what: string; reason: string; meanwhile(host: Host, run: FakeAgent): void }> = [
  { what: "the owner removes the schedule from the list", reason: "schedule-not-enabled", meanwhile: (host) => void host.setSettings({ schedules: [] }) },
  { what: "the settings become invalid", reason: "settings-invalid", meanwhile: (host) => void host.setSettings({ schedules: "sched-1" }) },
  { what: "a second turn starts", reason: "more-than-one-turn", meanwhile: (_, run) => timelineOf(run).push(prompt("One question about ACME.", "t2")) },
  {
    what: "the run asks for a permission",
    reason: "pending-permission",
    meanwhile: (_, run) => run.pendingPermissions.push({ id: "perm-1", provider: "claude", name: "Bash", kind: "tool" }),
  },
  { what: "the owner archives the run", reason: "archived", meanwhile: (_, run) => (run.archivedAt = "2026-12-04T08:29:00.000Z") },
  { what: "the first turn gets a later assistant message that is a report", reason: "not-silent", meanwhile: (_, run) => timelineOf(run).push(answer("2 deadline\nACME is due.", "t1")) },
  { what: "the first turn is no longer the event's turn", reason: "more-than-one-turn", meanwhile: (_, run) => (run.timeline = [prompt("Report.", "t7"), answer("silent", "t7")]) },
];

for (const change of CHANGES) {
  test(`while the run record is written, ${change.what}: the run is kept (${change.reason})`, async (t) => {
    const host = start(t);
    const run = addRun(host);
    duringRunRecordWrite(host, () => change.meanwhile(host, run));
    await host.fire("agent.turn.after", turnAfter(run));
    assertKept(host, change.reason);
  });
}

test("while the run record is written, the run's schedule label becomes another enabled schedule: the run is kept (schedule-changed)", async (t) => {
  const host = start(t, { schedules: [{ scheduleId: "sched-1", push: true }, { scheduleId: "sched-2", push: true }] });
  const run = addRun(host);
  duringRunRecordWrite(host, () => (run.labels["paseo.schedule-id"] = "sched-2"));
  await host.fire("agent.turn.after", turnAfter(run));
  assertKept(host, "schedule-changed");
});

const FAILED_READS:Array<{ read: string; reason: string; arrange(host: Host, run: FakeAgent): void }> = [
  { read: "settings read", reason: "settings-unreadable", arrange: (host) => (host.fail.settingsRead = true) },
  { read: "timeline read", reason: "timeline-unreadable", arrange: (_, run) => (run.timeline = "unreadable") },
  { read: "refresh", reason: "agent-unreadable", arrange: (host) => (host.fail.refresh = new Error("Paseo said ACME-ERR")) },
];

for (const failed of FAILED_READS) {
  test(`a ${failed.read} that fails in the last check: the run is kept (${failed.reason})`, async (t) => {
    const host = start(t);
    const run = addRun(host);
    duringRunRecordWrite(host, () => failed.arrange(host, run));
    await host.fire("agent.turn.after", turnAfter(run));
    assertKept(host, failed.reason);
  });
}

const HANGING_READS: Array<{ read: string; reason: string; hang: "settingsRead" | "timeline" | "refresh" }> = [
  { read: "settings read", reason: "settings-unreadable", hang: "settingsRead" },
  { read: "timeline read", reason: "timeline-unreadable", hang: "timeline" },
  { read: "refresh", reason: "agent-unreadable", hang: "refresh" },
];

for (const hanging of HANGING_READS) {
  test(`a ${hanging.read} that never settles in the last check ends at the time limit for one Paseo call: the run is kept (${hanging.reason})`, { timeout: 2_000 }, async (t) => {
    const host = start(t, undefined, { limits: { paseoCallMs: 40 } });
    const run = addRun(host);
    duringRunRecordWrite(host, () => (host.hang[hanging.hang] = true));
    await host.fire("agent.turn.after", turnAfter(run));
    assertKept(host, hanging.reason);
  });
}

test("a run the last check kept counts as handled: the next event for it does nothing", async (t) => {
  const host = start(t);
  const run = addRun(host);
  let once = true;
  duringRunRecordWrite(host, () => {
    if (once) void host.setSettings({ schedules: [] });
    once = false;
  });
  await host.fire("agent.turn.after", turnAfter(run));
  await host.setSettings({ schedules: [{ scheduleId: "sched-1", push: true }] });
  await host.fire("agent.turn.after", turnAfter(run));
  assert.equal(host.ops("agent.setMetadata").length, 1);
  assertKept(host, "schedule-not-enabled");
});

test("the last check comes after the run record write, and its timeline read is the last call before the archive", async (t) => {
  const host = start(t);
  const run = addRun(host);
  await host.fire("agent.turn.after", turnAfter(run));
  const ops = host.calls.filter((c) => c.id === "run-1").map((c) => c.op);
  // Before its workspace is archived, the run is read again, its timeline not.
  assert.deepEqual(ops, [
    "agent.refresh",
    "agent.timeline",
    "agent.setMetadata",
    "agent.refresh",
    "agent.timeline",
    "agent.archive",
    "agent.refresh",
  ]);
});

test("a report run is decided again after the run record write, and its timeline read is the last call before the push", async (t) => {
  const host = start(t);
  const run = addRun(host, { says: "2 deadline" });
  await host.fire("agent.turn.after", turnAfter(run));
  const ops = host.calls.filter((c) => c.id === "run-1" || c.op === "notifications.send").map((c) => c.op);
  assert.deepEqual(ops, ["agent.refresh", "agent.timeline", "agent.setMetadata", "agent.refresh", "agent.timeline", "notifications.send"]);
  assert.equal(host.notifications.length, 1);
});
