// Stage 1 with a Paseo call that never settles: every call has the plugin's time limit for Paseo
// calls, a call over it counts as failed and takes the fail-closed path of spec #1 "Stage 1: decision
// table" (issue #14). The limit is injected small; the handler must settle well within a second.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import type { Host } from "./harness";
import { addRun, archivedAgents, archivedWorkspaces, runRecord, NOW, start, turnAfter } from "./runs";

const LIMIT_MS = 40;
/** Far above the limit times the calls one event makes, far below "forever". */
const DEADLINE_MS = 1_000;

function startLimited(t: TestContext): Host {
  return start(t, undefined, { limits: { paseoCallMs: LIMIT_MS } });
}

/** Fails the test when `promise` has not settled by the deadline; a rejection counts as settled. */
async function settles<T>(promise: Promise<T>, what: string): Promise<{ value: T } | { error: unknown }> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<"late">((resolve) => {
    timer = setTimeout(() => resolve("late"), DEADLINE_MS);
  });
  const outcome = promise.then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );
  const result = await Promise.race([outcome, late]);
  clearTimeout(timer);
  assert.notEqual(result, "late", `${what} did not settle`);
  return result as { value: T } | { error: unknown };
}

/** Fires `agent.turn.after` and fails the test when the handler has not settled by the deadline. */
async function fireSettles(host: Host, event: unknown): Promise<void> {
  const result = await settles(host.fire("agent.turn.after", event), "the agent.turn.after handler");
  assert.ok("value" in result, "the handler never throws");
}

/** The run's log lines: none may carry an error message or answer text. */
function runLines(host: Host): string[] {
  const lines = host.logs.filter((l) => l.includes("run-1"));
  for (const line of lines) assert.ok(!/no answer from Paseo|within \d+ ms/.test(line), `error message in the log: ${line}`);
  return lines;
}

test("a refresh that never settles: nothing happens, and the next event for the run is handled", async (t) => {
  const host = startLimited(t);
  const run = addRun(host, { says: "silent" });
  host.hang.refresh = true;
  await fireSettles(host, turnAfter(run));
  assert.equal(host.ops("agent.setMetadata").length, 0);
  assert.deepEqual(archivedAgents(host), []);
  runLines(host);

  host.hang.refresh = false;
  await fireSettles(host, turnAfter(run));
  assert.deepEqual(runRecord(host), { outcome: "archived", at: NOW });
  assert.deepEqual(archivedAgents(host), ["run-1"]);
  assert.deepEqual(archivedWorkspaces(host), ["ws-run-1"]);
});

test("a settings read that never settles: nothing happens, and the next event for the run is handled", async (t) => {
  const host = startLimited(t);
  const run = addRun(host, { says: "silent" });
  host.hang.settingsRead = true;
  await fireSettles(host, turnAfter(run));
  assert.equal(host.ops("agent.setMetadata").length, 0);
  assert.deepEqual(archivedAgents(host), []);
  runLines(host);

  host.hang.settingsRead = false;
  await fireSettles(host, turnAfter(run));
  assert.deepEqual(runRecord(host), { outcome: "archived", at: NOW });
  assert.deepEqual(archivedAgents(host), ["run-1"]);
});

test("a timeline read that never settles is row 4: marked skipped, nothing else, and the next event finds the run record", async (t) => {
  const host = startLimited(t);
  const run = addRun(host, { says: "silent" });
  host.hang.timeline = true;
  await fireSettles(host, turnAfter(run));
  assert.deepEqual(runRecord(host), { outcome: "skipped", at: NOW });
  assert.deepEqual(archivedAgents(host), []);
  assert.deepEqual(archivedWorkspaces(host), []);
  const lines = runLines(host);
  assert.equal(lines.length, 1, host.logs.join("\n"));
  assert.match(lines[0]!, /skipped \(timeline-unreadable\)/);

  host.hang.timeline = false;
  await fireSettles(host, turnAfter(run));
  assert.deepEqual(archivedAgents(host), []);
  assert.equal(host.ops("agent.setMetadata").length, 1);
});

test("a run record write that never settles: nothing else happens, and the next event for the run is handled", async (t) => {
  const host = startLimited(t);
  const run = addRun(host, { says: "silent" });
  host.hang.setMetadata = true;
  await fireSettles(host, turnAfter(run));
  assert.deepEqual(archivedAgents(host), []);
  assert.deepEqual(archivedWorkspaces(host), []);
  const lines = runLines(host);
  assert.equal(lines.length, 1, host.logs.join("\n"));
  assert.match(lines[0]!, /run record/);

  host.hang.setMetadata = false;
  await fireSettles(host, turnAfter(run));
  assert.deepEqual(runRecord(host), { outcome: "archived", at: NOW });
  assert.deepEqual(archivedAgents(host), ["run-1"]);
});

test("an agent archive that never settles is logged once and not retried; the next event finds the run record", async (t) => {
  const host = startLimited(t);
  const run = addRun(host, { says: "silent" });
  host.hang.archiveAgent = true;
  await fireSettles(host, turnAfter(run));
  assert.deepEqual(runRecord(host), { outcome: "archived", at: NOW });
  assert.deepEqual(archivedWorkspaces(host), []);
  const lines = runLines(host);
  assert.equal(lines.length, 1, host.logs.join("\n"));
  assert.match(lines[0]!, /archive failed and is not retried/);

  host.hang.archiveAgent = false;
  await fireSettles(host, turnAfter(run));
  assert.deepEqual(archivedAgents(host), ["run-1"], "one archive call, no retry");
  assert.equal(runLines(host).length, 1);
});

test("an agent list that never settles: the run is archived, its workspace kept, and the next event finds the run record", async (t) => {
  const host = startLimited(t);
  const run = addRun(host, { says: "silent" });
  host.hang.listAgents = true;
  await fireSettles(host, turnAfter(run));
  assert.deepEqual(runRecord(host), { outcome: "archived", at: NOW });
  assert.deepEqual(archivedAgents(host), ["run-1"]);
  assert.deepEqual(archivedWorkspaces(host), []);
  const lines = runLines(host);
  assert.equal(lines.length, 1, host.logs.join("\n"));
  assert.match(lines[0]!, /workspace ws-run-1 kept, its agents could not be listed/);

  host.hang.listAgents = false;
  await fireSettles(host, turnAfter(run));
  assert.deepEqual(archivedWorkspaces(host), [], "not retried");
  assert.equal(runLines(host).length, 1);
});

test("a workspace archive that never settles is logged once and not retried; the next event finds the run record", async (t) => {
  const host = startLimited(t);
  const run = addRun(host, { says: "silent" });
  host.hang.archiveWorkspace = true;
  await fireSettles(host, turnAfter(run));
  assert.deepEqual(runRecord(host), { outcome: "archived", at: NOW });
  assert.deepEqual(archivedAgents(host), ["run-1"]);
  const lines = runLines(host);
  assert.equal(lines.length, 1, host.logs.join("\n"));
  assert.match(lines[0]!, /workspace ws-run-1 archive failed/);

  host.hang.archiveWorkspace = false;
  await fireSettles(host, turnAfter(run));
  assert.deepEqual(archivedWorkspaces(host), ["ws-run-1"], "one archive call, no retry");
  assert.equal(runLines(host).length, 1);
});

test("a push that never settles is logged once without answer text and not retried; the next event finds the run record", async (t) => {
  const host = startLimited(t);
  const run = addRun(host, { says: "3 deadline reply\nACME contract expires on Friday" });
  host.hang.notify = true;
  await fireSettles(host, turnAfter(run));
  assert.deepEqual(runRecord(host), { outcome: "reported", at: NOW });
  assert.deepEqual(archivedAgents(host), []);
  const lines = runLines(host);
  assert.equal(lines.length, 1, host.logs.join("\n"));
  assert.match(lines[0]!, /reported; push failed, not retried/);
  assert.ok(!host.logs.some((l) => /ACME|deadline/i.test(l)), host.logs.join("\n"));

  host.hang.notify = false;
  await fireSettles(host, turnAfter(run));
  assert.equal(host.ops("notifications.send").length, 1, "one push, no retry");
  assert.equal(runLines(host).length, 1);
});

const FAILURES: Array<{ call: string; says: string; message: string; arrange(host: Host): void }> = [
  { call: "refresh", says: "silent", message: "Paseo said ACME-ERR", arrange: (h) => (h.fail.refresh = new Error("Paseo said ACME-ERR")) },
  { call: "run record write", says: "silent", message: "Paseo said ACME-ERR", arrange: (h) => (h.fail.setMetadata = new Error("Paseo said ACME-ERR")) },
  { call: "agent archive", says: "silent", message: "agent archive failed", arrange: (h) => (h.fail.archiveAgent = true) },
  { call: "workspace archive", says: "silent", message: "workspace archive failed", arrange: (h) => (h.fail.archiveWorkspace = true) },
  { call: "push", says: "Found two new items.", message: "notification service unavailable", arrange: (h) => (h.notify.result = "throw") },
];

for (const failure of FAILURES) {
  test(`a failed ${failure.call} is logged in one line with fixed words, without the error's message`, async (t) => {
    const host = startLimited(t);
    const run = addRun(host, { says: failure.says });
    failure.arrange(host);
    await fireSettles(host, turnAfter(run));
    const lines = runLines(host);
    assert.equal(lines.length, 1, host.logs.join("\n"));
    assert.ok(!lines[0]!.includes(failure.message), lines[0]);
    assert.match(lines[0]!, /\berror\b/);
  });
}

for (const call of ["listProjects", "providers"] as const) {
  test(`the lists RPC with a ${call} call that never settles fails within the limit, and the next call answers`, async (t) => {
    const host = startLimited(t);
    host.hang[call] = true;
    const result = await settles(host.rpc("switchboard.lists", {}), "the lists RPC");
    assert.ok("error" in result && result.error instanceof Error);
    assert.equal(result.error.message, "Paseo's projects and providers could not be read");
    host.hang[call] = false;
    assert.deepEqual(await host.rpc("switchboard.lists", {}), { projects: [], providers: [] });
  });
}

test("the schedule list with an agent list that never settles answers within the limit without runs, and the next call reads them", async (t) => {
  const host = startLimited(t);
  addRun(host, { scheduleId: "sched-9" });
  host.hang.listAgents = true;
  const result = await settles(host.rpc("switchboard.schedules", {}), "the schedules RPC");
  assert.ok("value" in result);
  assert.equal((result.value as { runsRead: boolean }).runsRead, false);
  host.hang.listAgents = false;
  assert.equal(((await host.rpc("switchboard.schedules", {})) as { runsRead: boolean }).runsRead, true);
});

test("the schedule list over many pages, each just inside the limit for one call, answers within the RPC's one limit", async (t) => {
  const RPC_MS = 400;
  const host = start(t, undefined, { limits: { paseoCallMs: 150, rpcMs: RPC_MS } });
  // The fake lists two agents per page: ten runs make five pages of 120 ms each, 600 ms in all.
  for (let i = 0; i < 10; i++) addRun(host, { id: `run-${i}`, scheduleId: `sched-${i}` });
  const list = host.paseo.agents.list.bind(host.paseo.agents);
  host.paseo.agents.list = async (options?: any) => {
    await new Promise((resolve) => setTimeout(resolve, 120));
    return list(options);
  };
  const started = Date.now();
  const answer = (await host.rpc("switchboard.schedules", {})) as { runsRead: boolean };
  const took = Date.now() - started;
  assert.equal(answer.runsRead, false);
  assert.ok(took < RPC_MS + 150, `answered after ${took} ms`);
});
