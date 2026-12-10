// Stage 1, as the owner sees it: runs of enabled schedules that answer `silent` disappear,
// everything else stays as it is. Expected values come from spec #1 ("Terms", "Stage 1: decision
// table") and ticket #2.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { answer, prompt, reasoning, toolCall, type FakeAgent, type Host } from "./harness";
import { addRun, archivedAgents, archivedWorkspaces, runRecord, RUN_RECORD_KEY, NOW, start, turnAfter } from "./runs";

test("a silent run of an enabled schedule is archived with its workspace", async (t) => {
  const host = start(t);
  const run = addRun(host, { says: "silent" });
  await host.fire("agent.turn.after", turnAfter(run));
  assert.deepEqual(runRecord(host), { outcome: "archived", at: NOW });
  assert.deepEqual(archivedAgents(host), ["run-1"]);
  assert.deepEqual(archivedWorkspaces(host), ["ws-run-1"]);
});

for (const says of ["silent", "Silent.", "SILENT", "sIlEnT.", "silent\r", "silent\r\n", "silent\r\nmore", "\n\n  \nsilent", "  silent  ", "\t\v\fsilent.\f\v\t \r"]) {
  test(`the first answer ${JSON.stringify(says)} counts as silent and the run is archived`, async (t) => {
    const host = start(t);
    const run = addRun(host, { says });
    await host.fire("agent.turn.after", turnAfter(run));
    assert.deepEqual(archivedAgents(host), ["run-1"]);
    assert.deepEqual(runRecord(host), { outcome: "archived", at: NOW });
  });
}

for (const says of ["**silent**", "`silent`", "silently", "silent – but", "silent..", "_silent_", "not silent", "3 deadline", "Found two new items.", "silent\rmore", `silent${String.fromCodePoint(0x85)}`, `${String.fromCodePoint(0x17f)}ilent`]) {
  test(`row 6 (blocker): the first answer ${JSON.stringify(says)} is a report, marked and never archived`, async (t) => {
    const host = start(t);
    const run = addRun(host, { says });
    await host.fire("agent.turn.after", turnAfter(run));
    assert.deepEqual(archivedAgents(host), []);
    assert.deepEqual(archivedWorkspaces(host), []);
    assert.deepEqual(runRecord(host), { outcome: "reported", at: NOW });
  });
}

// Only ASCII whitespace surrounds `silent` (#64): space, tab, CR, VT and FF. Any other character,
// visible or not, is content, so the answer is a report.
const NOT_ASCII_SPACE: Array<[string, string]> = [
  ["U+FEFF", String.fromCodePoint(0xfeff)],
  ["NBSP", String.fromCodePoint(0x00a0)],
  ["U+3000", String.fromCodePoint(0x3000)],
];
for (const [name, char] of NOT_ASCII_SPACE) {
  for (const [where, says] of [["before", `${char}silent`], ["after", `silent${char}`]] as const) {
    test(`row 6 (blocker): ${name} ${where} \`silent\` makes a report with a generic push`, async (t) => {
      const host = start(t);
      const run = addRun(host, { says });
      await host.fire("agent.turn.after", turnAfter(run));
      assert.deepEqual(archivedAgents(host), []);
      assert.deepEqual(archivedWorkspaces(host), []);
      assert.deepEqual(runRecord(host), { outcome: "reported", at: NOW });
      assert.deepEqual(host.notifications, [
        { title: "Alpha", body: "New report from a scheduled run", key: "switchboard:run:run-1", open: { type: "agent", agentId: "run-1" } },
      ]);
    });
  }
  test(`row 6 (blocker): a line of ${name} only is not empty, so \`silent\` below it makes a report`, async (t) => {
    const host = start(t);
    const run = addRun(host, { says: `${char}\nsilent` });
    await host.fire("agent.turn.after", turnAfter(run));
    assert.deepEqual(archivedAgents(host), []);
    assert.deepEqual(runRecord(host), { outcome: "reported", at: NOW });
  });
}

/** Row 1–3 "nothing": no run record written, nothing archived. */
function assertUntouched(host: Host) {
  assert.deepEqual(host.ops("agent.setMetadata"), []);
  assert.deepEqual(archivedAgents(host), []);
  assert.deepEqual(archivedWorkspaces(host), []);
}

test("row 1: a background agent is ignored", async (t) => {
  const host = start(t);
  const run = addRun(host, { background: true });
  await host.fire("agent.turn.after", turnAfter(run));
  assertUntouched(host);
});

test("row 1: a subagent is ignored", async (t) => {
  const host = start(t);
  const run = addRun(host, { labels: { "paseo.schedule-id": "sched-1", "paseo.parent-agent-id": "parent-1" } });
  await host.fire("agent.turn.after", turnAfter(run, { agent: { ...turnAfter(run).agent, parentAgentId: "parent-1" } }));
  assertUntouched(host);
});

test("row 2: an agent without a schedule label is ignored", async (t) => {
  const host = start(t);
  const run = addRun(host, { scheduleId: null });
  await host.fire("agent.turn.after", turnAfter(run));
  assertUntouched(host);
});

test("row 2 (blocker): a silent run of a schedule that is not enabled is not archived", async (t) => {
  const host = start(t);
  const run = addRun(host, { scheduleId: "sched-other" });
  await host.fire("agent.turn.after", turnAfter(run));
  assertUntouched(host);
});

test("row 2: an empty or blank schedule ID in the settings enables nothing", async (t) => {
  const host = start(t, { schedules: [{ scheduleId: "", push: true }, { scheduleId: "   ", push: true }] });
  addRun(host, { id: "run-empty", scheduleId: "" });
  addRun(host, { id: "run-blank", scheduleId: "   " });
  await host.fire("agent.turn.after", turnAfter(host.agents.get("run-empty")!));
  await host.fire("agent.turn.after", turnAfter(host.agents.get("run-blank")!));
  assertUntouched(host);
});

test("row 2: the schedule label is read after refresh, not taken from the event", async (t) => {
  const host = start(t);
  const run = addRun(host);
  await host.fire("agent.turn.after", turnAfter(run));
  assert.equal(host.calls[0]?.op, "agent.refresh");
});

test("two schedules in one project: only the run of the enabled one is handled", async (t) => {
  const host = start(t);
  const enabled = addRun(host, { id: "run-a", scheduleId: "sched-1" });
  const other = addRun(host, { id: "run-b", scheduleId: "sched-2" });
  await host.fire("agent.turn.after", turnAfter(enabled));
  await host.fire("agent.turn.after", turnAfter(other));
  assert.deepEqual(archivedAgents(host), ["run-a"]);
  assert.equal(runRecord(host, "run-b"), undefined);
});

test("row 3: a run that already carries the run record is left alone", async (t) => {
  const host = start(t);
  const run = addRun(host, { metadata: { [RUN_RECORD_KEY]: { outcome: "reported", at: "2026-12-04T07:00:00.000Z" } } });
  await host.fire("agent.turn.after", turnAfter(run));
  assertUntouched(host);
});

test("a second turn.after for the same run does nothing", async (t) => {
  const host = start(t);
  const run = addRun(host, { says: "2 reply" });
  await host.fire("agent.turn.after", turnAfter(run));
  const writes = host.ops("agent.setMetadata").length;
  await host.fire("agent.turn.after", turnAfter(run));
  assert.equal(host.ops("agent.setMetadata").length, writes);
  assert.deepEqual(archivedAgents(host), []);
  assert.deepEqual(runRecord(host), { outcome: "reported", at: NOW });
});

test("settings Paseo cannot read as valid enable nothing (fail closed)", async (t) => {
  const host = start(t, { schedules: "sched-1" });
  const run = addRun(host);
  await host.fire("agent.turn.after", turnAfter(run));
  assertUntouched(host);
});

/** Row 4: the run record says `skipped`, nothing is archived. */
function assertSkipped(host: Host, id = "run-1") {
  assert.deepEqual(runRecord(host, id), { outcome: "skipped", at: NOW });
  assert.deepEqual(archivedAgents(host), []);
  assert.deepEqual(archivedWorkspaces(host), []);
}

test("row 4: a failed run is only marked", async (t) => {
  const host = start(t);
  const run = addRun(host);
  await host.fire("agent.turn.after", turnAfter(run, { outcome: { kind: "failed", error: { message: "provider error" } } }));
  assertSkipped(host);
});

test("row 4: a canceled run is only marked", async (t) => {
  const host = start(t);
  const run = addRun(host);
  await host.fire("agent.turn.after", turnAfter(run, { outcome: { kind: "canceled", reason: "interrupted" } }));
  assertSkipped(host);
});

test("row 4: an outcome other than completed, even one Paseo adds later, is only marked", async (t) => {
  const host = start(t);
  const run = addRun(host);
  await host.fire("agent.turn.after", turnAfter(run, { outcome: { kind: "interrupted" } }));
  assertSkipped(host);
});

test("row 4: a run with a pending permission is only marked", async (t) => {
  const host = start(t);
  const run = addRun(host, { pendingPermissions: [{ id: "perm-1", provider: "claude", name: "Bash", kind: "tool" }] });
  await host.fire("agent.turn.after", turnAfter(run));
  assertSkipped(host);
});

test("row 4: an archived run is only marked", async (t) => {
  const host = start(t);
  const run = addRun(host, { archivedAt: "2026-12-04T08:20:00.000Z" });
  await host.fire("agent.turn.after", turnAfter(run));
  assertSkipped(host);
});

test("row 4: a run whose timeline cannot be read is only marked", async (t) => {
  const host = start(t);
  const run = addRun(host, { timeline: "unreadable" });
  await host.fire("agent.turn.after", turnAfter(run));
  assertSkipped(host);
});

test("row 4 (blocker): a run the owner already wrote to is not archived, even if the plugin missed its first turn", async (t) => {
  const host = start(t);
  const run = addRun(host, {
    timeline: [prompt("Write the status report.", "t1"), answer("1 reply", "t1"), prompt("Thanks, done.", "t2"), answer("silent", "t2")],
  });
  await host.fire("agent.turn.after", turnAfter(run, { turnId: "t2" }));
  assertSkipped(host);
});

test("row 4 (blocker): more than one turn is recognised without turn IDs", async (t) => {
  const host = start(t);
  const run = addRun(host, {
    timeline: [prompt("Write the status report."), answer("1 reply"), prompt("Thanks, done."), answer("silent")],
  });
  await host.fire("agent.turn.after", turnAfter(run, { turnId: null }));
  assertSkipped(host);
});

test("row 4 (blocker): a newer turn that started before the read makes the run more than one turn", async (t) => {
  const host = start(t);
  const run = addRun(host, {
    timeline: [prompt("Write the status report.", "t1"), answer("silent", "t1"), prompt("Wait, one more thing.", "t2")],
  });
  await host.fire("agent.turn.after", turnAfter(run, { turnId: "t1" }));
  assertSkipped(host);
});

test("row 4: a timeline whose only turn is not the event's turn is only marked", async (t) => {
  const host = start(t);
  const run = addRun(host, { timeline: [prompt("Something else.", "t9"), answer("silent", "t9")] });
  await host.fire("agent.turn.after", turnAfter(run, { turnId: "t1" }));
  assertSkipped(host);
});

test("the first turn is read as one whole turn from the tail, for the decision and for the last check before the archive", async (t) => {
  const host = start(t);
  const run = addRun(host);
  await host.fire("agent.turn.after", turnAfter(run));
  const read = { direction: "tail", limit: 1, wholeTurns: true, projection: "projected" };
  assert.deepEqual(host.ops("agent.timeline").map((c) => c.arg), [read, read]);
});

test("row 4: a turn without any assistant message is only marked", async (t) => {
  const host = start(t);
  const run = addRun(host, { timeline: [prompt("Write the status report.", "t1"), reasoning("Nothing came in.", "t1"), toolCall("read_mailbox", "t1")] });
  await host.fire("agent.turn.after", turnAfter(run));
  assertSkipped(host);
  assert.deepEqual(host.notifications, []);
});

// The first answer is the last assistant message of the first turn, whatever it holds (#79).
for (const blank of ["", "   ", "  \n ", "\t\v\f\r\n"]) {
  test(`row 6 (blocker): a blank first answer ${JSON.stringify(blank)} is a report with the generic push`, async (t) => {
    const host = start(t);
    const run = addRun(host, { says: blank });
    await host.fire("agent.turn.after", turnAfter(run));
    assert.deepEqual(archivedAgents(host), []);
    assert.deepEqual(archivedWorkspaces(host), []);
    assert.deepEqual(runRecord(host), { outcome: "reported", at: NOW });
    assert.deepEqual(host.notifications, [
      { title: "Alpha", body: "New report from a scheduled run", key: "switchboard:run:run-1", open: { type: "agent", agentId: "run-1" } },
    ]);
  });
}

test("`silent` as the last assistant message after a blank one is archived", async (t) => {
  const host = start(t);
  const run = addRun(host, { timeline: [prompt("Write the status report.", "t1"), answer("   ", "t1"), answer("silent", "t1")] });
  await host.fire("agent.turn.after", turnAfter(run));
  assert.deepEqual(archivedAgents(host), ["run-1"]);
  assert.deepEqual(runRecord(host), { outcome: "archived", at: NOW });
});

test("row 6 (blocker): a report as the last assistant message after `silent` is not archived", async (t) => {
  const host = start(t);
  const run = addRun(host, { timeline: [prompt("Write the status report.", "t1"), answer("silent", "t1"), answer("2 deadline", "t1")] });
  await host.fire("agent.turn.after", turnAfter(run));
  assert.deepEqual(archivedAgents(host), []);
  assert.deepEqual(runRecord(host), { outcome: "reported", at: NOW });
});

// GLOSSARY "First answer" is the last assistant text message of the run's first turn, and "Silent"
// needs its first non-empty line to be `silent`: a timeline reader that skips blank messages lets an
// earlier `silent` decide instead.
test("a first turn whose last assistant message is blank is a report, not silent: the run is not archived", async (t) => {
  const host = start(t);
  const run = addRun(host, { timeline: [prompt("Write the status report.", "t1"), answer("silent", "t1"), answer("   ", "t1")] });
  await host.fire("agent.turn.after", turnAfter(run));
  assert.deepEqual(archivedAgents(host), [], "archived on an earlier message although the last one is blank");
  assert.equal((runRecord(host) as { outcome?: string } | undefined)?.outcome, "reported");
});

/** An agent that is not a run, in `workspaceId`. */
function addOtherAgent(host: Host, id: string, workspaceId: string, over: Partial<FakeAgent> = {}): FakeAgent {
  return addRun(host, { id, workspaceId, scheduleId: null, says: "Hello", ...over });
}

test("workspace protection: another open agent in the run's workspace keeps the workspace", async (t) => {
  const host = start(t);
  const run = addRun(host, { workspaceId: "ws-shared" });
  addOtherAgent(host, "agent-1", "ws-shared");
  await host.fire("agent.turn.after", turnAfter(run));
  assert.deepEqual(archivedAgents(host), ["run-1"]);
  assert.deepEqual(archivedWorkspaces(host), []);
  assert.equal(host.agents.get("agent-1")?.archivedAt, null);
});

test("workspace protection: a background agent in the run's workspace keeps the workspace", async (t) => {
  const host = start(t);
  const run = addRun(host, { workspaceId: "ws-shared" });
  addOtherAgent(host, "helper-1", "ws-shared", { background: true });
  await host.fire("agent.turn.after", turnAfter(run));
  assert.deepEqual(archivedAgents(host), ["run-1"]);
  assert.deepEqual(archivedWorkspaces(host), []);
});

// Paseo 0.18.2 (and 0.19.1) creates its internal helper agents without a workspace
// (agent/agent-response-loop.ts:385-388) and never lists them (agent/directory.ts:158-166), so
// none can be in a run's workspace; see docs/agents/paseo-facts.md.
test("workspace protection (blocker): Paseo's internal helper agents have no workspace, so archiving the run's leaves them alone", async (t) => {
  const host = start(t);
  const run = addRun(host, { workspaceId: "ws-shared" });
  addRun(host, { id: "branch-namer", workspaceId: undefined, scheduleId: null, says: "main", internal: true });
  await host.fire("agent.turn.after", turnAfter(run));
  assert.deepEqual(archivedAgents(host), ["run-1"]);
  assert.deepEqual(archivedWorkspaces(host), ["ws-shared"]);
  assert.equal(host.agents.get("branch-namer")?.archivedAt, null);
});

test("workspace protection: every agent of the host is considered, not only the first page", async (t) => {
  const host = start(t);
  const run = addRun(host, { workspaceId: "ws-shared" });
  for (const n of [1, 2, 3, 4, 5]) addOtherAgent(host, `elsewhere-${n}`, `ws-other-${n}`);
  addOtherAgent(host, "agent-last", "ws-shared");
  await host.fire("agent.turn.after", turnAfter(run));
  assert.deepEqual(archivedWorkspaces(host), []);
});

test("workspace protection: archived agents and agents elsewhere do not keep the workspace", async (t) => {
  const host = start(t);
  const run = addRun(host, { workspaceId: "ws-shared" });
  addOtherAgent(host, "old-agent", "ws-shared", { archivedAt: "2026-12-01T10:00:00.000Z" });
  for (const n of [1, 2, 3]) addOtherAgent(host, `elsewhere-${n}`, `ws-other-${n}`);
  await host.fire("agent.turn.after", turnAfter(run));
  assert.deepEqual(archivedAgents(host), ["run-1"]);
  assert.deepEqual(archivedWorkspaces(host), ["ws-shared"]);
});

test("workspace protection: when the agents cannot be listed, the workspace stays (fail closed)", async (t) => {
  const host = start(t);
  const run = addRun(host);
  host.fail.listAgents = true;
  await host.fire("agent.turn.after", turnAfter(run));
  assert.deepEqual(archivedAgents(host), ["run-1"]);
  assert.deepEqual(archivedWorkspaces(host), []);
});

test("a silent run without a workspace: only the agent is archived", async (t) => {
  const host = start(t);
  const run = addRun(host, { workspaceId: undefined });
  await host.fire("agent.turn.after", turnAfter(run));
  assert.deepEqual(archivedAgents(host), ["run-1"]);
  assert.deepEqual(archivedWorkspaces(host), []);
});

test("archiving a run and its workspace never touches the files on disk", async (t) => {
  const host = start(t);
  const folder = join(host.dir, "alpha");
  mkdirSync(folder);
  writeFileSync(join(folder, "notes.md"), "keep me\n");
  const run = addRun(host, { cwd: folder });
  host.workspaces.get("ws-run-1")!.cwd = folder;
  await host.fire("agent.turn.after", turnAfter(run));
  assert.deepEqual(archivedWorkspaces(host), ["ws-run-1"]);
  assert.deepEqual(readdirSync(folder), ["notes.md"]);
  assert.equal(readFileSync(join(folder, "notes.md"), "utf8"), "keep me\n");
});

test("the run record is written before any action", async (t) => {
  const host = start(t);
  const run = addRun(host);
  await host.fire("agent.turn.after", turnAfter(run));
  const order = host.calls.map((c) => c.op).filter((op) => op === "agent.setMetadata" || op.endsWith(".archive"));
  assert.deepEqual(order, ["agent.setMetadata", "agent.archive", "workspace.archive"]);
});

test("when the run record cannot be written, nothing happens (fail closed)", async (t) => {
  const host = start(t);
  const run = addRun(host);
  host.fail.setMetadata = true;
  await host.fire("agent.turn.after", turnAfter(run));
  assert.deepEqual(archivedAgents(host), []);
  assert.deepEqual(archivedWorkspaces(host), []);
  assert.ok(host.logs.some((l) => l.includes("run-1") && l.includes("sched-1") && /run record/i.test(l)), host.logs.join("\n"));
});

test("a failed archive after the run record is logged and not retried", async (t) => {
  const host = start(t);
  const run = addRun(host);
  host.fail.archiveAgent = true;
  await host.fire("agent.turn.after", turnAfter(run));
  await host.fire("agent.turn.after", turnAfter(run));
  assert.deepEqual(runRecord(host), { outcome: "archived", at: NOW });
  assert.equal(host.ops("agent.archive").length, 1);
  assert.deepEqual(archivedWorkspaces(host), []);
  assert.ok(host.logs.some((l) => l.includes("run-1") && /fail/i.test(l)), host.logs.join("\n"));
});

test("a failed workspace archive is logged", async (t) => {
  const host = start(t);
  const run = addRun(host);
  host.fail.archiveWorkspace = true;
  await host.fire("agent.turn.after", turnAfter(run));
  assert.deepEqual(archivedAgents(host), ["run-1"]);
  assert.ok(host.logs.some((l) => l.includes("ws-run-1") && /fail/i.test(l)), host.logs.join("\n"));
});

test("when Paseo cannot be reached for the agent, nothing happens and the hook does not throw", async (t) => {
  const host = start(t);
  const run = addRun(host);
  host.fail.refresh = true;
  await host.fire("agent.turn.after", turnAfter(run));
  assertUntouched(host);
});

test("when Paseo answers the run's lookup with another agent (an ID prefix), nothing more is read or written (fail closed)", async (t) => {
  const host = start(t);
  const other = addRun(host, { id: "run-1-other" });
  // The event's agent is gone; its ID is a prefix of another silent run of the same enabled schedule.
  await host.fire("agent.turn.after", turnAfter({ ...other, id: "run-1" }));
  assert.deepEqual(host.calls, [{ op: "agent.refresh", id: "run-1" }]);
  assertUntouched(host);
});

test("two turn.after events for the same run at once are handled once", async (t) => {
  const host = start(t);
  const run = addRun(host);
  await Promise.all([host.fire("agent.turn.after", turnAfter(run)), host.fire("agent.turn.after", turnAfter(run))]);
  assert.equal(host.ops("agent.setMetadata").length, 1);
  assert.deepEqual(archivedAgents(host), ["run-1"]);
});

for (const [says, outcome] of [
  ["silent", "archived"],
  ["Found two new items about ACME Corp.", "reported"],
] as const) {
  test(`one log line per decision (${outcome}): agent ID, schedule ID and outcome, no answer text`, async (t) => {
    const host = start(t);
    const run = addRun(host, { says });
    await host.fire("agent.turn.after", turnAfter(run));
    const lines = host.logs.filter((l) => l.includes("run-1"));
    assert.equal(lines.length, 1, host.logs.join("\n"));
    assert.ok(lines[0]!.includes("sched-1") && lines[0]!.includes(outcome), lines[0]);
    assert.ok(!host.logs.some((l) => l.includes("ACME")), "no answer text in the log");
  });
}

test("one log line for a skipped run, with the reason", async (t) => {
  const host = start(t);
  const run = addRun(host);
  await host.fire("agent.turn.after", turnAfter(run, { outcome: { kind: "failed", error: { message: "boom ACME" } } }));
  const lines = host.logs.filter((l) => l.includes("run-1"));
  assert.equal(lines.length, 1, host.logs.join("\n"));
  assert.ok(lines[0]!.includes("sched-1") && lines[0]!.includes("skipped"), lines[0]);
  assert.ok(!host.logs.some((l) => l.includes("ACME")), "no error text from the run in the log");
});

test("the last assistant text of the first turn decides", async (t) => {
  const host = start(t);
  const late = addRun(host, {
    id: "run-late",
    timeline: [prompt("Report.", "t1"), answer("Let me check the mailbox.", "t1"), answer("silent", "t1")],
  });
  const early = addRun(host, {
    id: "run-early",
    timeline: [prompt("Report.", "t1"), answer("silent", "t1"), answer("Actually: 2 new mails.", "t1")],
  });
  await host.fire("agent.turn.after", turnAfter(late));
  await host.fire("agent.turn.after", turnAfter(early));
  assert.deepEqual(archivedAgents(host), ["run-late"]);
  assert.deepEqual(runRecord(host, "run-early"), { outcome: "reported", at: NOW });
});

test("row 6 (blocker): a last assistant text of NBSP only is not empty, so it decides and the run is a report", async (t) => {
  const host = start(t);
  const run = addRun(host, { timeline: [prompt("Report.", "t1"), answer("silent", "t1"), answer(String.fromCodePoint(0x00a0), "t1")] });
  await host.fire("agent.turn.after", turnAfter(run));
  assert.deepEqual(archivedAgents(host), []);
  assert.deepEqual(runRecord(host), { outcome: "reported", at: NOW });
});
