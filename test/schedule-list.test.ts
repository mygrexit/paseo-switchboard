// The schedule list's read: GLOSSARY "Schedule list". The RPC `switchboard.schedules` answers every schedule
// `paseo schedule ls --json` lists, with its name (an agent schedule's without its mark), its project (an agent
// schedule's from its mark, any other's from the placement of its newest run), its cadence, status and next run, and
// its last run: the newest run of the last 35 days with its start and result, else only Paseo's last-run time. One
// `ls`, one paged agent list (archived runs included, newest first) and the project list; it writes nothing and
// never answers a prompt.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PluginDeps } from "../server/plugin";
import { createHost, type FakeAgent } from "./harness";
import { installFakePaseo } from "./fake-paseo";
import { addAgent, dataDir, start } from "./stage2";
import { ALPHA, BETA, DAY, PROMPT, callsOf, ready } from "./stage3";
import { addRun, runRecord, turnAfter } from "./runs";

const RPC = "switchboard.schedules";
const A = "0a1b2c3d";
const B = "0b2c3d4e";

type Json = FakeAgent["metadata"][string];
type Answer = { listed: boolean; runsRead: boolean; schedules: Array<Record<string, any>> };

async function begin(t: TestContext, deps: PluginDeps = {}) {
  const started = await ready(t, {}, deps);
  const { host } = started;
  let n = 0;
  /** A run of `scheduleId` in `project`, created at `createdAt`, with `record` as its run record (none when null). */
  const run = (scheduleId: string, project: typeof ALPHA, createdAt: string, record: Json | null, over: Record<string, unknown> = {}) =>
    addAgent(host, `run-${++n}`, { id: project.projectId, name: project.name }, {
      labels: { "paseo.schedule-id": scheduleId },
      metadata: record === null ? {} : { "switchboard/handled": record },
      createdAt,
      ...over,
    });
  const read = async (): Promise<Answer> => (await host.rpc(RPC, {})) as Answer;
  return { ...started, run, read };
}

test("a schedule with its name, cadence, status and next run; project and last run from its newest run", async (t) => {
  const { cli, run, read } = await begin(t);
  cli.add({
    id: A,
    name: "hauskauf lagebericht",
    cadence: "cron:0 9,12,17 * * * (Europe/Berlin)",
    nextRunAt: "2026-12-05T11:00:00.000Z",
    lastRunAt: "2026-12-05T08:00:00.000Z",
  });
  run(A, ALPHA, "2026-12-04T08:00:00.000Z", { outcome: "archived", at: "2026-12-04T08:05:00.000Z" });
  run(A, BETA, "2026-12-05T08:00:00.000Z", { outcome: "reported", at: "2026-12-05T08:05:00.000Z" });
  assert.deepEqual(await read(), {
    listed: true,
    runsRead: true,
    schedules: [
      {
        id: A,
        name: "hauskauf lagebericht",
        agent: false,
        project: { id: BETA.projectId, name: "Beta" },
        cron: "0 9,12,17 * * *",
        timezone: "Europe/Berlin",
        everyMs: null,
        status: "active",
        nextRunAt: "2026-12-05T11:00:00.000Z",
        lastRun: { at: "2026-12-05T08:00:00.000Z", result: "report" },
        recent: ["report", "nothing"],
        lastSilentAt: "2026-12-04T08:00:00.000Z",
      },
    ],
  });
});

test("a run's result: report, nothing new, running while running or starting, error, archived unchecked, else none", async (t) => {
  const { cli, run, read } = await begin(t);
  const cases: Array<[Json | null, Record<string, unknown>, string | null]> = [
    [{ outcome: "reported", at: "x" }, {}, "report"],
    [{ outcome: "archived", at: "x" }, { archivedAt: "2026-12-05T08:10:00.000Z" }, "nothing"],
    [null, { running: true }, "running"],
    [null, { lifecycle: "initializing" }, "running"],
    [null, { lifecycle: "error" }, "error"],
    [{ outcome: "skipped", at: "2026-12-05T08:10:00.000Z" }, {}, null],
    // Skipped because it was already archived when Switchboard read it, as Paseo does with "Archive on finish" on.
    [{ outcome: "skipped", at: "2026-12-05T08:10:01.000Z" }, { archivedAt: "2026-12-05T08:10:00.000Z" }, "unchecked"],
    // Skipped for another reason and archived later, by hand: not archived before Switchboard read it.
    [{ outcome: "skipped", at: "2026-12-05T08:10:00.000Z" }, { archivedAt: "2026-12-05T09:00:00.000Z", lifecycle: "error" }, "error"],
    [null, {}, null],
  ];
  cases.forEach(([record, over], i) => {
    const id = `0000000${i}`;
    cli.add({ id });
    run(id, ALPHA, "2026-12-05T08:00:00.000Z", record, over);
  });
  const rows = (await read()).schedules;
  cases.forEach(([, , result], i) => assert.equal(rows[i]!.lastRun.result, result, `case ${i}`));
});

test("an interval cadence is answered in milliseconds; other cadences leave cron and interval empty", async (t) => {
  const { cli, read } = await begin(t);
  cli.add({ id: A, cadence: "every:1h30m" });
  cli.add({ id: B, cadence: "something else" });
  const [every, other] = (await read()).schedules;
  assert.deepEqual([every!.cron, every!.everyMs], [null, 90 * 60_000]);
  assert.deepEqual([other!.cron, other!.timezone, other!.everyMs], [null, null, null]);
});

test("an agent schedule: its name without the mark, its project from the mark, also without a run", async (t) => {
  const { create, read } = await begin(t);
  assert.equal((await create()).status, 202);
  const [row] = (await read()).schedules;
  assert.equal(row!.agent, true);
  assert.equal(row!.name, "Switchboard: Daily build check");
  assert.deepEqual(row!.project, { id: ALPHA.projectId, name: "Alpha" });
});

test("without a run in the last 35 days: no project, and the last run only as Paseo's time, or none", async (t) => {
  const { cli, run, read } = await begin(t);
  cli.add({ id: A, lastRunAt: "2026-10-31T07:00:00.000Z" });
  cli.add({ id: B });
  run(A, ALPHA, new Date(Date.parse("2026-12-05T10:00:00.000Z") - 36 * DAY).toISOString(), { outcome: "reported", at: "x" });
  const [a, b] = (await read()).schedules;
  assert.equal(a!.project, null);
  assert.deepEqual(a!.lastRun, { at: "2026-10-31T07:00:00.000Z", result: null });
  assert.equal(b!.lastRun, null);
});

test("background agents and subagents with the schedule's label are not its runs", async (t) => {
  const { cli, run, read } = await begin(t);
  cli.add({ id: A });
  run(A, ALPHA, "2026-12-05T07:00:00.000Z", { outcome: "archived", at: "x" });
  run(A, BETA, "2026-12-05T08:00:00.000Z", { outcome: "reported", at: "x" }, { background: true });
  run(A, BETA, "2026-12-05T09:00:00.000Z", { outcome: "reported", at: "x" }, {
    labels: { "paseo.schedule-id": A, "paseo.parent-agent-id": "run-1" },
  });
  const [row] = (await read()).schedules;
  assert.deepEqual(row!.project, { id: ALPHA.projectId, name: "Alpha" });
  assert.deepEqual(row!.lastRun, { at: "2026-12-05T07:00:00.000Z", result: "nothing" });
});

test("a list that cannot be read answers no schedules; runs that cannot be read leave out projects and results", async (t) => {
  const { host, cli, create, run, read } = await begin(t);
  assert.equal((await create()).status, 202);
  cli.add({ id: A, lastRunAt: "2026-12-05T08:00:00.000Z" });
  run(A, BETA, "2026-12-05T08:00:00.000Z", { outcome: "reported", at: "x" });
  host.fail.listAgents = true;
  const answer = await read();
  assert.equal(answer.runsRead, false);
  const [agentSchedule, owners] = answer.schedules;
  assert.deepEqual(agentSchedule!.project, { id: ALPHA.projectId, name: "Alpha" });
  assert.equal(owners!.project, null);
  assert.deepEqual(owners!.lastRun, { at: "2026-12-05T08:00:00.000Z", result: null });
  host.fail.listAgents = false;
  cli.answer("ls", { kind: "exit", code: 1, stderr: "daemon down" });
  assert.deepEqual(await read(), { listed: false, runsRead: true, schedules: [] });
});

test("one `ls`, the agent list newest first with archived runs; nothing written and never a prompt", async (t) => {
  const { host, cli, create, read } = await begin(t);
  assert.equal((await create()).status, 202);
  cli.add({ id: A });
  const lsBefore = callsOf(cli, "ls").length;
  const before = host.calls.length;
  const answer = await read();
  assert.equal(callsOf(cli, "ls").length - lsBefore, 1);
  assert.deepEqual([...new Set(host.calls.slice(before).map((c) => c.op))].sort(), ["agents.list", "projects.list"]);
  const list = host.ops("agents.list").at(-1)!.arg as Record<string, any>;
  assert.deepEqual(list.sort, [{ key: "created_at", direction: "desc" }]);
  assert.equal(list.filter.includeArchived, true);
  const text = JSON.stringify(answer);
  assert.ok(!text.includes(PROMPT) && !text.includes("never for agents"), "no prompt in the answer");
});

for (const [what, answer] of [
  ["exits with an error", { kind: "exit", code: 1, stderr: JSON.stringify({ error: { code: "DAEMON_UNAVAILABLE", message: "x" } }) }],
  ["runs over its time limit", { kind: "hang" }],
  ["prints no JSON", { kind: "exit", code: 0, stdout: "A0000001  Daily  active\n" }],
  ["prints JSON that is not a list", { kind: "exit", code: 0, stdout: JSON.stringify({ schedules: [] }) }],
] as const) {
  test(`when \`ls\` ${what}, the list counts as not read, within the RPC's one time limit, and the failure is logged`, async (t) => {
    const { host, cli, read } = await begin(t, { limits: { cliMs: 60_000, rpcMs: 300 } });
    cli.add({ id: A });
    cli.answer("ls", answer);
    const lsBefore = callsOf(cli, "ls").length;
    const started = Date.now();
    assert.deepEqual(await read(), { listed: false, runsRead: true, schedules: [] });
    assert.ok(Date.now() - started < 5000, "the RPC's own time limit applies");
    assert.equal(callsOf(cli, "ls").length - lsBefore, 1);
    assert.ok(
      host.logs.some((l) => l.includes(`${RPC} failed: paseo schedule ls`)),
      `the failure is logged: ${JSON.stringify(host.logs)}`,
    );
  });
}

test("a slow agent list and an `ls` that never answers together stay within the RPC's one time limit", async (t) => {
  const RPC_MS = 1_200;
  const { host, cli, read } = await begin(t, { limits: { paseoCallMs: 1_000, rpcMs: RPC_MS, cliMs: 60_000 } });
  cli.answer("ls", { kind: "hang" });
  const list = host.paseo.agents.list.bind(host.paseo.agents);
  host.paseo.agents.list = async (options?: any) => {
    await new Promise((resolve) => setTimeout(resolve, 900));
    return list(options);
  };
  const started = Date.now();
  const answer = await read();
  const took = Date.now() - started;
  assert.equal(answer.listed, false);
  assert.ok(took < RPC_MS + 300, `answered after ${took} ms`);
});

test("with the private folder refused, the list still answers, with no schedule told as an agent's", async (t) => {
  const host = createHost();
  mkdirSync(join(host.dir, "plugin-data"), { recursive: true, mode: 0o700 });
  writeFileSync(dataDir(host), "not a folder");
  const cli = installFakePaseo(host.dir);
  start(t, {}, { env: { PASEO_HOME: host.dir, PATH: cli.path } }, host);
  cli.add({ id: A, name: "Owner's check" });
  const answer = (await host.rpc(RPC, {})) as Answer;
  assert.equal(answer.listed, true);
  assert.deepEqual(answer.schedules.map((row) => [row.id, row.name, row.agent]), [[A, "Owner's check", false]]);
});

test("the results of a schedule's last five runs, newest first, for the hint about silent", async (t) => {
  const { cli, run, read } = await begin(t);
  cli.add({ id: A });
  const at = (h: number) => `2026-12-04T0${h}:00:00.000Z`;
  run(A, ALPHA, at(1), { outcome: "archived", at: "x" });
  for (const h of [2, 3, 4, 5, 6, 7]) run(A, ALPHA, at(h), { outcome: "reported", at: "x" });
  const [row] = (await read()).schedules;
  assert.deepEqual(row!.recent, ["report", "report", "report", "report", "report"]);
  cli.add({ id: B });
  assert.deepEqual((await read()).schedules[1]!.recent, []);
});

test("the start of a schedule's newest silent run of the last 35 days, also beyond its five newest; else none", async (t) => {
  const { cli, run, read } = await begin(t);
  cli.add({ id: A });
  cli.add({ id: B });
  const at = (h: number) => `2026-12-04T0${h}:00:00.000Z`;
  run(A, ALPHA, at(1), { outcome: "archived", at: "x" });
  run(A, ALPHA, at(2), { outcome: "archived", at: "x" });
  for (const h of [3, 4, 5, 6, 7, 8]) run(A, ALPHA, at(h), { outcome: "reported", at: "x" });
  run(B, ALPHA, at(1), { outcome: "reported", at: "x" });
  run(B, ALPHA, at(2), { outcome: "skipped", at: "x" });
  const [a, b] = (await read()).schedules;
  assert.equal(a!.lastSilentAt, at(2));
  assert.equal(b!.lastSilentAt, null);
});

for (const [what, outcome] of [
  ["failed", { kind: "failed", error: { message: "provider error" } }],
  ["canceled", { kind: "canceled", reason: "interrupted" }],
] as const) {
  test(`a ${what} run Switchboard read and skipped, archived by hand afterwards, was not archived before it read it`, async (t) => {
    const { host, cli } = await ready(t, { schedules: [{ scheduleId: A, push: true }] });
    cli.add({ id: A });
    const run = addRun(host, { scheduleId: A, createdAt: new Date().toISOString() } as never);
    await host.fire("agent.turn.after", turnAfter(run, { outcome }));
    assert.equal((runRecord(host) as { outcome: string }).outcome, "skipped");
    host.agents.get("run-1")!.archivedAt = new Date(Date.now() + 3600_000).toISOString();
    const answer = (await host.rpc(RPC, {})) as Answer;
    const row = answer.schedules.find((r) => r.id === A)!;
    assert.notEqual(row.lastRun?.result, "unchecked");
    assert.ok(!row.recent.includes("unchecked"));
  });
}
