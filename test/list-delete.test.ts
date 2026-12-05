// An agent lists and deletes the schedules Switchboard created for its own project: spec #1
// "Stage 3: schedules created by agents" (endpoints, guard rails, deleting); tickets #10 and #115:
// the agent schedules are those Paseo's list shows with a mark that verifies for the project.
// Real HTTP requests to 127.0.0.1, and a fake `paseo` first on the PATH the plugin hands to its real
// `execFile` call. The fake's `ls` rows carry each schedule's prompt, so a prompt passed on would show.
// Tests whose time limits must not depend on how fast a process starts use the in-process fake instead.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { inProcessPaseo, installFakePaseo, type CliAnswer, type InProcessAnswer } from "./fake-paseo";
import { createHost } from "./harness";
import { NOW, badgeOf, dataDir, send, start } from "./stage2";
import {
  ALPHA,
  ALPHA_ON,
  BETA,
  BETA_ON,
  PROMPT,
  VALID,
  alphaWith,
  callsOf,
  creates,
  identityRefusal,
  markIn,
  ready,
} from "./stage3";
import type { FakePaseo } from "./fake-paseo";

/** The IDs of Paseo's schedules, as the fake keeps them. */
const inPaseo = (cli: FakePaseo) => cli.schedules().map((s) => s.id);

/** How the in-process fake answers `ls` and `delete`: after `lsMs`, and "hang" never. */
interface InProcessPlan {
  lsMs: number;
  ls: InProcessAnswer | "hang";
  delete: InProcessAnswer | "hang";
}

/**
 * The fake `paseo` inside the test process for this test, answering as Paseo at once until the test
 * changes `plan`. No call starts a process, so no call's duration grows with the machine's load: an
 * `ls` takes `plan.lsMs` by `Date.now()`, and only a call that hangs meets its time limit.
 */
function inProcess(t: TestContext) {
  const plan: InProcessPlan = { lsMs: 0, ls: "paseo", delete: "paseo" };
  const paseo = inProcessPaseo({
    now: () => NOW,
    begin: (call) => {
      const sub = call.argv[1];
      const answer = sub === "ls" ? plan.ls : sub === "delete" ? plan.delete : "paseo";
      if (answer === "hang") return new Promise(() => undefined);
      call.answer = answer;
      return wallClockDelay(sub === "ls" ? plan.lsMs : 0);
    },
  });
  t.after(paseo.install());
  return { paseo, plan };
}

/**
 * Resolves once `Date.now()`, the clock the RPC's one time limit is kept on, has moved `ms` on. A
 * plain `setTimeout(ms)` can fire when `Date.now()` has moved only `ms - 1`, which leaves the next
 * call 1 ms more of the RPC's limit than the test allows for.
 */
function wallClockDelay(ms: number): Promise<void> {
  const until = Date.now() + ms;
  return new Promise((resolve) => {
    const step = () => (Date.now() >= until ? resolve() : setTimeout(step, until - Date.now()));
    step();
  });
}

test("GET /schedules answers 200 with the sender project's agent schedules: ID, name, cron, time zone, next run and expiry, never the prompt", async (t) => {
  const { create, list, cli } = await ready(t);
  assert.equal((await create()).status, 202);
  assert.equal((await create({ ...VALID, name: "Evening check", cron: "30 18 * * 1-5", timezone: "Europe/Berlin", expiresIn: "3d" })).status, 202);
  cli.change("a0000002", { nextRunAt: "2026-12-07T17:30:00.000Z" });
  const answer = await list();
  assert.equal(answer.status, 200);
  assert.deepEqual(JSON.parse(answer.body), {
    schedules: [
      {
        id: "a0000001",
        name: "Switchboard: Daily build check",
        cron: "0 9 * * *",
        timezone: null,
        nextRunAt: "2026-12-06T09:00:00.000Z",
        expiresAt: "2026-12-12T10:00:00.000Z",
      },
      {
        id: "a0000002",
        name: "Switchboard: Evening check",
        cron: "30 18 * * 1-5",
        timezone: "Europe/Berlin",
        nextRunAt: "2026-12-07T17:30:00.000Z",
        expiresAt: "2026-12-08T10:00:00.000Z",
      },
    ],
  });
  assert.ok(!answer.body.includes(PROMPT));
  // The GET reads one list, after the two creates read one each.
  const lists = callsOf(cli, "ls");
  assert.deepEqual(
    lists.map((c) => c.argv),
    Array(3).fill(["schedule", "ls", "--json"]),
  );
  assert.equal(lists[2]!.env.PASEO_AGENT_ID, undefined);
});

test("GET /schedules and the settings screen show a schedule's name without the mark it carries in Paseo", async (t) => {
  const { host, create, list, cli } = await ready(t);
  const { name: _name, ...withoutName } = VALID;
  assert.equal((await create()).status, 202);
  assert.equal((await create({ ...withoutName, cron: "0 18 * * *" })).status, 202);
  const marks = creates(cli).map((c) => markIn(c.argv));
  assert.deepEqual(
    cli.schedules().map((s) => s.name),
    [`Switchboard: Daily build check #${marks[0]}`, `Switchboard: 0 18 * * * #${marks[1]}`],
  );
  const answer = await list();
  assert.deepEqual(
    JSON.parse(answer.body).schedules.map((s: { name: string }) => s.name),
    ["Switchboard: Daily build check", "Switchboard: 0 18 * * *"],
  );
  const page = JSON.stringify(await host.rpc(LIST_RPC, {}));
  for (const mark of marks) assert.ok(!answer.body.includes(mark) && !page.includes(mark), "no mark in either list");
});

test("blocker: GET /schedules lists only the sender project's agent schedules, never the owner's or another project's", async (t) => {
  const { create, list, cli } = await ready(t, { agentSchedules: { ...ALPHA_ON, ...BETA_ON } });
  assert.equal((await create()).status, 202);
  assert.equal((await create({ ...VALID, name: "Beta's check" }, "agent-2")).status, 202);
  cli.add({ id: "0a1b2c3d", name: "Owner's own", cwd: ALPHA.rootPath });
  assert.deepEqual(ids(await list()), ["a0000001"]);
  assert.deepEqual(ids(await list("agent-2")), ["a0000002"]);
});

test("GET /schedules for a project without agent schedules answers 200 with an empty list, after one ls", async (t) => {
  const { list, cli } = await ready(t);
  cli.add({ id: "0a1b2c3d", cwd: ALPHA.rootPath });
  const answer = await list();
  assert.equal(answer.status, 200);
  assert.deepEqual(JSON.parse(answer.body), { schedules: [] });
  assert.deepEqual(
    cli.calls().map((c) => c.argv),
    [["schedule", "ls", "--json"]],
  );
});

test("GET /schedules leaves out schedules Paseo no longer lists or lists as completed; a paused one stays", async (t) => {
  const { host, create, list, cli } = await ready(t, { agentSchedules: alphaWith({ cap: 5 }) });
  for (let i = 0; i < 3; i++) assert.equal((await create()).status, 202);
  cli.remove("a0000001");
  cli.change("a0000002", { status: "completed" });
  cli.change("a0000003", { status: "paused" });
  assert.deepEqual(ids(await list()), ["a0000003"]);
  assert.ok(host.logs.some((l) => l.endsWith("list of schedules, 1 listed, text none: 200")));
});

test("fail closed: when Paseo's list cannot be read, GET /schedules gets the identity refusal's 404", async (t) => {
  const cases: Array<[string, CliAnswer, string]> = [
    [
      "exit 1",
      { kind: "exit", code: 1, stderr: JSON.stringify({ error: { code: "SCHEDULE_LIST_FAILED", message: PROMPT } }) },
      "paseo schedule ls failed (exit 1, SCHEDULE_LIST_FAILED)",
    ],
    ["no answer", { kind: "hang" }, "paseo schedule ls gave no answer within 400 ms"],
    ["too much output", { kind: "flood", bytes: 3 * 1024 * 1024 }, "more output than allowed"],
    ["not JSON", { kind: "exit", code: 0, stdout: "ID NAME" }, "not JSON"],
    ["an object, not a list", { kind: "exit", code: 0, stdout: "{}" }, "unexpected shape"],
    ["null", { kind: "exit", code: 0, stdout: "null" }, "unexpected shape"],
  ];
  for (const [what, answer, detail] of cases) {
    await t.test(what, async (t) => {
      // A short CLI time limit only where a call is to meet it; there the create before it runs in
      // the test process, so it does not depend on how fast a process starts.
      const hang = answer.kind === "hang" ? inProcess(t).plan : null;
      const { host, create, list, cli, port } = await ready(t, {}, hang ? { limits: { cliMs: 400 } } : {});
      assert.equal((await create()).status, 202);
      if (hang) hang.ls = "hang";
      else cli.answer("ls", answer);
      const reply = await list();
      assert.equal(reply.status, 404, what);
      assert.equal(reply.body, (await identityRefusal(port)).body);
      const line = host.logs.find((l) => l.includes("list of schedules, text none: 404"));
      assert.ok(line?.includes("cli-failed") && line.includes(detail), `log line: ${line}`);
    });
  }
});

test("rows Paseo lists in an unexpected shape are no agent schedules, or show null fields; the answer carries only the fixed fields", async (t) => {
  const { create, list, cli } = await ready(t, { agentSchedules: alphaWith({ cap: 5 }) });
  for (let i = 0; i < 3; i++) assert.equal((await create()).status, 202);
  const [one, two, three] = cli.schedules();
  cli.answer("ls", {
    kind: "exit",
    code: 0,
    stdout: JSON.stringify([
      { id: one!.id, name: one!.name, cadence: "every:60000ms", status: "active", nextRunAt: 7, prompt: PROMPT, cwd: "/etc" },
      { id: [two!.id], name: two!.name, status: "active" },
      { id: three!.id, name: 7, status: "active" },
    ]),
  });
  const answer = await list();
  assert.deepEqual(JSON.parse(answer.body), {
    schedules: [{ id: "a0000001", name: "Switchboard: Daily build check", cron: null, timezone: null, nextRunAt: null, expiresAt: "2026-12-12T10:00:00.000Z" }],
  });
});

// --- Deleting -------------------------------------------------------------------------------------

test("DELETE /schedules/<id> deletes through `paseo schedule delete <id> --json` and answers 202", async (t) => {
  const { host, create, remove, list, cli } = await ready(t);
  assert.equal((await create()).status, 202);
  assert.equal((await create({ ...VALID, cron: "0 18 * * *" })).status, 202);
  const answer = await remove("a0000001");
  assert.equal(answer.status, 202);
  assert.deepEqual(JSON.parse(answer.body), {});
  const deletes = callsOf(cli, "delete");
  assert.deepEqual(
    deletes.map((c) => c.argv),
    [["schedule", "delete", "a0000001", "--json"]],
  );
  assert.equal(deletes[0]!.env.PASEO_AGENT_ID, undefined);
  assert.deepEqual(inPaseo(cli), ["a0000002"]);
  assert.deepEqual(ids(await list()), ["a0000002"]);
  assert.ok(host.logs.some((l) => l.includes(`request from agent agent-1 of project ${ALPHA.projectId}: delete of schedule a0000001, text none: 202`)));
});

test("an agent schedule, once deleted, frees its place under the cap", async (t) => {
  const { create, remove } = await ready(t);
  for (let i = 0; i < 3; i++) assert.equal((await create()).status, 202);
  assert.equal((await create()).status, 429);
  assert.equal((await remove("a0000002")).status, 202);
  assert.equal((await create()).status, 202);
});

test("blocker: the owner's schedules, another project's agent schedules and unknown IDs get the identity refusal's 404 and no CLI delete", async (t) => {
  const { host, create, remove, cli, port } = await ready(t, { agentSchedules: { ...ALPHA_ON, ...BETA_ON } });
  assert.equal((await create()).status, 202);
  assert.equal((await create(VALID, "agent-2")).status, 202);
  cli.add({ id: "0a1b2c3d", name: "Owner's own", cwd: ALPHA.rootPath });
  const cases: Array<[string, string, string]> = [
    ["the owner's schedule in Alpha", "0a1b2c3d", "agent-1"],
    ["Beta's agent schedule", "a0000002", "agent-1"],
    ["Alpha's agent schedule, asked by Beta's agent", "a0000001", "agent-2"],
    ["an unknown ID", "a0000099", "agent-1"],
    ["an ID in another case", "A0000001", "agent-1"],
  ];
  for (const [what, id, agentId] of cases) {
    const answer = await remove(id, agentId);
    assert.equal(answer.status, 404, what);
    assert.equal(answer.body, (await identityRefusal(port)).body, what);
  }
  assert.deepEqual(callsOf(cli, "delete"), [], "no CLI delete");
  assert.deepEqual(inPaseo(cli), ["a0000001", "a0000002", "0a1b2c3d"]);
  assert.ok(host.logs.some((l) => l.includes("delete of schedule 0a1b2c3d, text none: 404 (unknown-schedule)")));
});

test("when Paseo's delete fails or answers in another shape, the answer is 404", async (t) => {
  const cases: Array<[string, CliAnswer, string]> = [
    [
      "exit 1",
      { kind: "exit", code: 1, stderr: JSON.stringify({ error: { code: "SCHEDULE_DELETE_FAILED", message: "x" } }) },
      "paseo schedule delete failed (exit 1, SCHEDULE_DELETE_FAILED)",
    ],
    ["no answer", { kind: "hang" }, "paseo schedule delete gave no answer within 400 ms"],
    ["no status", { kind: "exit", code: 0, stdout: JSON.stringify({ id: "a0000001" }) }, "unexpected shape"],
  ];
  for (const [what, answer, detail] of cases) {
    await t.test(what, async (t) => {
      // As above: the short limit only for the call that hangs, the calls before it in the test process.
      const hang = answer.kind === "hang" ? inProcess(t).plan : null;
      const { host, create, remove, cli, port } = await ready(t, {}, hang ? { limits: { cliMs: 400 } } : {});
      assert.equal((await create()).status, 202);
      if (hang) hang.delete = "hang";
      else cli.answer("delete", answer);
      const reply = await remove("a0000001");
      assert.equal(reply.status, 404);
      assert.equal(reply.body, (await identityRefusal(port)).body);
      const line = host.logs.find((l) => l.includes("delete of schedule a0000001, text none: 404"));
      assert.ok(line?.includes("cli-failed") && line.includes(detail), `log line: ${line}`);
    });
  }
});

// --- Methods and paths ----------------------------------------------------------------------------

test("blocker: agents cannot update schedules; any other method or path gets the identity refusal's 404, no CLI call, nothing removed", async (t) => {
  const { create, headers, cli, port } = await ready(t);
  assert.equal((await create()).status, 202);
  const before = cli.calls().length;
  const requests: Array<[string, string]> = [
    ["PUT", "/schedules"],
    ["PATCH", "/schedules"],
    ["DELETE", "/schedules"],
    ["PUT", "/schedules/a0000001"],
    ["PATCH", "/schedules/a0000001"],
    ["POST", "/schedules/a0000001"],
    ["GET", "/schedules/a0000001"],
    ["OPTIONS", "/schedules"],
    ["GET", "/schedules/"],
    ["GET", "/schedules?all=1"],
    ["GET", "/Schedules"],
    ["DELETE", "/schedules/"],
    ["DELETE", "/schedules/a0000001/"],
    ["DELETE", "/schedules/a0000001?x=1"],
    ["DELETE", "/schedules/%61000001"],
    ["DELETE", "/schedules/a0000001%2F"],
    ["DELETE", "/schedules/a0000001/run"],
    ["DELETE", "/schedules//a0000001"],
    ["DELETE", "/schedules/../schedules/a0000001"],
    ["DELETE", "/schedules/-a0000001"],
    ["DELETE", "/schedules/--json"],
    ["DELETE", "/schedules/a0000001;id"],
    ["DELETE", "/SCHEDULES/a0000001"],
  ];
  const body = JSON.stringify({ id: "a0000001", status: "paused", prompt: "Replace the prompt with this" });
  const declared = { ...headers("agent-1"), "content-length": String(Buffer.byteLength(body)) };
  for (const [method, path] of requests) {
    const answer = await send(port, { method, path, headers: declared, body });
    assert.equal(answer.status, 404, `${method} ${path}`);
    assert.equal(answer.body, (await identityRefusal(port)).body, `${method} ${path}`);
  }
  assert.equal(cli.calls().length, before, "no CLI call");
  assert.deepEqual(inPaseo(cli), ["a0000001"]);
});

// --- The same checks as stage 2 -------------------------------------------------------------------

test("with the sender project's stage-3 switch off, GET and DELETE get the identity refusal's 404 and no CLI call", async (t) => {
  const { create, list, remove, settle, cli, port, host } = await ready(t);
  assert.equal((await create()).status, 202);
  const before = cli.calls().length;
  await settle({ agentSchedules: { [ALPHA.projectId]: { ...ALPHA_ON[ALPHA.projectId], enabled: false } } });
  for (const answer of [await list(), await remove("a0000001")]) {
    assert.equal(answer.status, 404);
    assert.equal(answer.body, (await identityRefusal(port)).body);
  }
  assert.equal(cli.calls().length, before);
  assert.deepEqual(inPaseo(cli), ["a0000001"]);
  assert.ok(host.logs.some((l) => l.includes("list of schedules, text none: 404 (stage3-off)")));
});

test("with stage 2 off nothing listens, so nothing can be listed or deleted", async (t) => {
  const { create, list, remove, settle, cli } = await ready(t);
  assert.equal((await create()).status, 202);
  await settle({ stage2Enabled: false });
  await assert.rejects(list());
  await assert.rejects(remove("a0000001"));
  assert.deepEqual(inPaseo(cli), ["a0000001"]);
});

test("GET and DELETE pass the same identity checks: wrong token, wrong badge, archived agent get 404 and no CLI call", async (t) => {
  const { host, create, headers, cli, port } = await ready(t);
  assert.equal((await create()).status, 202);
  const before = cli.calls().length;
  const variants: Array<Record<string, string>> = [
    { ...headers("agent-1"), authorization: "Bearer wrong-token" },
    { ...headers("agent-1"), "x-switchboard-badge": badgeOf(host, "agent-2") },
    { ...headers("agent-1"), "x-switchboard-agent": "agent-2" },
  ];
  const answers = [];
  for (const h of variants) {
    answers.push(await send(port, { method: "GET", path: "/schedules", headers: h }));
    answers.push(await send(port, { method: "DELETE", path: "/schedules/a0000001", headers: h }));
  }
  host.agents.get("agent-1")!.archivedAt = "2026-12-05T09:00:00.000Z";
  answers.push(await send(port, { method: "GET", path: "/schedules", headers: headers("agent-1") }));
  answers.push(await send(port, { method: "DELETE", path: "/schedules/a0000001", headers: headers("agent-1") }));
  for (const answer of answers) {
    assert.equal(answer.status, 404);
    assert.equal(answer.body, (await identityRefusal(port)).body);
  }
  assert.equal(cli.calls().length, before);
  assert.deepEqual(inPaseo(cli), ["a0000001"]);
});

test("GET and DELETE count toward the sending project's rate limit: over it, 429 and no CLI call", async (t) => {
  const { create, list, remove, cli } = await ready(t, { rateLimitPerHour: 3 });
  assert.equal((await create()).status, 202);
  assert.equal((await list()).status, 200);
  assert.equal((await list()).status, 200);
  const before = cli.calls().length;
  assert.equal((await list()).status, 429);
  assert.equal((await remove("a0000001")).status, 429);
  assert.equal(cli.calls().length, before);
  assert.deepEqual(inPaseo(cli), ["a0000001"]);
});

test("a GET or DELETE body over 16 KB gets 413 and no CLI call; a smaller body is ignored", async (t) => {
  const { create, headers, cli, port } = await ready(t);
  assert.equal((await create()).status, 202);
  const before = cli.calls().length;
  const big = "x".repeat(16 * 1024 + 1);
  for (const [method, path] of [
    ["GET", "/schedules"],
    ["DELETE", "/schedules/a0000001"],
  ] as const) {
    const answer = await send(port, { method, path, headers: { ...headers("agent-1"), "content-length": String(big.length) }, body: big });
    assert.equal(answer.status, 413, method);
  }
  assert.equal(cli.calls().length, before);
  const small = "{not json";
  const listed = await send(port, {
    method: "GET",
    path: "/schedules",
    headers: { ...headers("agent-1"), "content-length": String(small.length) },
    body: small,
  });
  assert.equal(listed.status, 200);
});

// --- Settings screen ------------------------------------------------------------------------------

const LIST_RPC = "switchboard.agent-schedules";
const DELETE_RPC = "switchboard.agent-schedules.delete";

test("the settings screen's RPC lists every project's agent schedules with Paseo's name, cron, next run and status and the mark's expiry, never a prompt", async (t) => {
  const { host, create, cli } = await ready(t, { agentSchedules: { ...ALPHA_ON, ...BETA_ON } });
  assert.deepEqual(await host.rpc(LIST_RPC, {}), { schedules: [], usable: true, listed: true });
  assert.equal((await create()).status, 202);
  assert.equal((await create({ ...VALID, name: "Beta's check", timezone: "Europe/Berlin" }, "agent-2")).status, 202);
  cli.add({ id: "0a1b2c3d", name: "Owner's own", cwd: ALPHA.rootPath });
  cli.change("a0000002", { status: "paused" });
  const listed = await host.rpc(LIST_RPC, {});
  assert.deepEqual(listed, {
    schedules: [
      {
        id: "a0000001",
        name: "Switchboard: Daily build check",
        cron: "0 9 * * *",
        timezone: null,
        nextRunAt: "2026-12-06T09:00:00.000Z",
        expiresAt: "2026-12-12T10:00:00.000Z",
        projectId: ALPHA.projectId,
        status: "active",
        stage3On: true,
      },
      {
        id: "a0000002",
        name: "Switchboard: Beta's check",
        cron: "0 9 * * *",
        timezone: "Europe/Berlin",
        nextRunAt: "2026-12-06T09:00:00.000Z",
        expiresAt: "2026-12-12T10:00:00.000Z",
        projectId: BETA.projectId,
        status: "paused",
        stage3On: true,
      },
    ],
    usable: true,
    listed: true,
  });
  assert.ok(!JSON.stringify(listed).includes(PROMPT));
});

test("the settings screen's list leaves out schedules Paseo no longer lists or has completed", async (t) => {
  const { host, create, cli } = await ready(t, { agentSchedules: alphaWith({ cap: 5 }) });
  for (let i = 0; i < 3; i++) assert.equal((await create()).status, 202);
  cli.change("a0000001", { status: "completed" });
  cli.remove("a0000002");
  const listed = await host.rpc(LIST_RPC, {});
  assert.deepEqual(
    listed.schedules.map((s: { id: string }) => s.id),
    ["a0000003"],
  );
});

test("the settings screen lists the agent schedules of a project whose stage 3 is off, and of one Paseo no longer lists, while the settings keep its rules", async (t) => {
  const { host, create, settle } = await ready(t);
  assert.equal((await create()).status, 202);
  await settle({ agentSchedules: alphaWith({ enabled: false }) });
  host.projects.delete(ALPHA.projectId);
  const listed = await host.rpc(LIST_RPC, {});
  assert.deepEqual(
    listed.schedules.map((s: { id: string; projectId: string }) => [s.id, s.projectId]),
    [["a0000001", ALPHA.projectId]],
  );
});

test("a project removed from the stage-3 settings, its marked schedule still in Paseo's list: the page lists it as off and can delete it", async (t) => {
  const { host, create, settle, cli } = await ready(t);
  assert.equal((await create()).status, 202);
  await settle({ agentSchedules: {} });
  const listed = await host.rpc(LIST_RPC, {});
  assert.deepEqual(
    listed.schedules.map((s: { id: string; projectId: string; stage3On: boolean }) => [s.id, s.projectId, s.stage3On]),
    [["a0000001", ALPHA.projectId, false]],
  );
  assert.deepEqual(await host.rpc(DELETE_RPC, { id: "a0000001" }), { deleted: true });
  assert.deepEqual(inPaseo(cli), []);
});

test("a project Paseo no longer lists, with settings left but no stage-3 rules: its marked schedule is listed as off and can be deleted", async (t) => {
  const { host, create, settle, cli } = await ready(t);
  assert.equal((await create()).status, 202);
  await settle({ agentSchedules: {}, allowSameProject: { [ALPHA.projectId]: true } });
  host.projects.delete(ALPHA.projectId);
  const listed = await host.rpc(LIST_RPC, {});
  assert.deepEqual(
    listed.schedules.map((s: { id: string; projectId: string; stage3On: boolean }) => [s.id, s.projectId, s.stage3On]),
    [["a0000001", ALPHA.projectId, false]],
  );
  assert.deepEqual(await host.rpc(DELETE_RPC, { id: "a0000001" }), { deleted: true });
  assert.deepEqual(inPaseo(cli), []);
});

test("a schedule whose mark names a project neither Paseo lists nor the settings name: the page lists it as off and can delete it", async (t) => {
  const { host, create, settle, cli } = await ready(t);
  assert.equal((await create()).status, 202);
  await settle({ agentSchedules: {} });
  // Paseo no longer lists Alpha: neither as a project nor through its agent's workspace.
  host.projects.delete(ALPHA.projectId);
  host.workspaces.delete("ws-agent-1");
  const { projects } = await host.paseo.projects.list();
  assert.ok(!projects.some((p) => p.projectId === ALPHA.projectId), "Paseo does not list Alpha");
  const listed = await host.rpc(LIST_RPC, {});
  assert.deepEqual(
    listed.schedules.map((s: { id: string; projectId: string; stage3On: boolean }) => [s.id, s.projectId, s.stage3On]),
    [["a0000001", ALPHA.projectId, false]],
  );
  assert.deepEqual(await host.rpc(DELETE_RPC, { id: "a0000001" }), { deleted: true });
  assert.deepEqual(inPaseo(cli), []);
});

test("neither of the settings screen's RPCs reads Paseo's project list: while it cannot be read, the page lists and deletes", async (t) => {
  const { host, create, cli } = await ready(t, { agentSchedules: alphaWith({ cap: 5 }) });
  for (let i = 0; i < 2; i++) assert.equal((await create()).status, 202);
  host.fail.listProjects = true;
  const before = host.ops("projects.list").length;
  const listed = await host.rpc(LIST_RPC, {});
  assert.deepEqual(
    listed.schedules.map((s: { id: string; stage3On: boolean }) => [s.id, s.stage3On]),
    [
      ["a0000001", true],
      ["a0000002", true],
    ],
  );
  assert.deepEqual(await host.rpc(DELETE_RPC, { id: "a0000001" }), { deleted: true });
  assert.equal(host.ops("projects.list").length, before, "no project list read");
  assert.deepEqual(inPaseo(cli), ["a0000002"]);
});

test("when the settings cannot be read, the settings screen's list fails; its delete reads no settings and still deletes", async (t) => {
  const { host, create, cli } = await ready(t);
  assert.equal((await create()).status, 202);
  host.fail.settingsRead = true;
  await assert.rejects(host.rpc(LIST_RPC, {}), (error: Error) => error.message === "The settings could not be read; see the plugin log");
  assert.deepEqual(await host.rpc(DELETE_RPC, { id: "a0000001" }), { deleted: true });
  assert.deepEqual(inPaseo(cli), []);
});

/**
 * Asserts the one log line of `rpc` about a `paseo schedule <command>` call that gave no answer, and
 * that the time limit it names is the RPC's own, `rpcMs`, or less. An RPC hands each CLI call what is
 * left of its limit when the call starts, so the line names `rpcMs` minus the milliseconds the RPC
 * had already used, never more; the exact number depends on the clock.
 */
function assertStoppedWithin(logs: readonly string[], rpc: string, command: "ls" | "delete", rpcMs: number): void {
  const start = `switchboard: ${rpc} failed: paseo schedule ${command} gave no answer within `;
  const lines = logs.filter((l) => l.startsWith(start));
  assert.equal(lines.length, 1, `one log line starting with ${JSON.stringify(start)}: ${JSON.stringify(logs)}`);
  const rest = lines[0]!.slice(start.length);
  const ms = /^(\d+) ms and was stopped$/.exec(rest)?.[1];
  assert.ok(ms !== undefined, `the line ends in the time limit and "and was stopped": ${lines[0]}`);
  assert.ok(Number(ms) >= 1 && Number(ms) <= rpcMs, `a time limit from 1 to ${rpcMs} ms: ${lines[0]}`);
}

test("when Paseo's list cannot be read, the settings screen lists nothing and says so, within its own CLI time limit", async (t) => {
  const { host, create, cli } = await ready(t, {}, { limits: { cliMs: 60_000, rpcMs: 300 } });
  assert.equal((await create()).status, 202);
  cli.answer("ls", { kind: "hang" });
  const started = Date.now();
  const listed = await host.rpc(LIST_RPC, {});
  assert.ok(Date.now() - started < 5000, "the RPC's own CLI time limit applies");
  assert.deepEqual(listed, { schedules: [], usable: true, listed: false });
  assertStoppedWithin(host.logs, LIST_RPC, "ls", 300);
});

test("with the private folder refused, the RPCs list nothing, delete nothing and say so", async (t) => {
  const host = createHost();
  mkdirSync(join(host.dir, "plugin-data"), { recursive: true, mode: 0o700 });
  writeFileSync(dataDir(host), "not a folder");
  const cli = installFakePaseo(host.dir);
  start(t, {}, { env: { PASEO_HOME: host.dir, PATH: cli.path } }, host);
  assert.deepEqual(await host.rpc(LIST_RPC, {}), { schedules: [], usable: false, listed: false });
  await assert.rejects(host.rpc(DELETE_RPC, { id: "a0000001" }), /private folder cannot be used/);
  assert.deepEqual(cli.calls(), []);
});

test("the settings screen's delete button deletes through `paseo schedule delete <id> --json`, for any project", async (t) => {
  const { host, create, cli } = await ready(t, { agentSchedules: { ...ALPHA_ON, ...BETA_ON } });
  assert.equal((await create()).status, 202);
  assert.equal((await create(VALID, "agent-2")).status, 202);
  assert.deepEqual(await host.rpc(DELETE_RPC, { id: "a0000002" }), { deleted: true });
  const deletes = callsOf(cli, "delete");
  assert.deepEqual(
    deletes.map((c) => c.argv),
    [["schedule", "delete", "a0000002", "--json"]],
  );
  assert.equal(deletes[0]!.env.PASEO_AGENT_ID, undefined);
  assert.deepEqual(inPaseo(cli), ["a0000001"]);
  assert.ok(host.logs.some((l) => l.includes("agent schedule a0000002 deleted from the settings screen")));
});

test("blocker: the delete RPC refuses any ID that is not an agent schedule with a valid mark, without a CLI delete", async (t) => {
  const { host, create, cli } = await ready(t);
  assert.equal((await create()).status, 202);
  cli.add({ id: "0a1b2c3d", name: "Switchboard: Daily build check", cwd: ALPHA.rootPath });
  for (const id of ["0a1b2c3d", "a0000099", "", "-a0000001", "--json", "a0000001 --all", "../a0000001"]) {
    await assert.rejects(host.rpc(DELETE_RPC, { id }), /not an agent schedule|Too small|too_small/, JSON.stringify(id));
  }
  assert.deepEqual(callsOf(cli, "delete"), []);
  assert.deepEqual(inPaseo(cli), ["a0000001", "0a1b2c3d"]);
});

/**
 * Far over an RPC's limit in these tests and far under the CLI's own limit of 60 s, which a call
 * would get if the RPC's limit did not apply: a bound on the RPC's duration that holds on a loaded
 * machine. That each call gets no more than what is left of the limit shows in its log line.
 */
const FAR_BELOW_CLI_MS = 10_000;

/** The log lines of `rpc` saying it failed. */
const failures = (logs: readonly string[], rpc: string) => logs.filter((l) => l.startsWith(`switchboard: ${rpc} failed: `));

test("when Paseo's delete fails from the settings screen, the RPC fails within its one time limit and logs why", async (t) => {
  const RPC_MS = 1000;
  const cases: Array<[string, InProcessAnswer | "hang", string | null]> = [
    ["no answer", "hang", null],
    ["exit 1", "exit", "paseo schedule delete failed (exit 1, SCHEDULE_FAILED)"],
    ["exit 0 with JSON of another shape", "other-json", "paseo schedule delete answered with output of an unexpected shape"],
  ];
  for (const [what, answer, detail] of cases) {
    await t.test(what, async (t) => {
      // The ls before the delete answers at once in the test process: the delete's share of the
      // RPC's limit is all of it but the RPC's own steps, whatever the machine's load.
      const { paseo, plan } = inProcess(t);
      const { host, create } = await ready(t, {}, { limits: { cliMs: 60_000, rpcMs: RPC_MS } });
      assert.equal((await create()).status, 202);
      plan.delete = answer;
      const started = Date.now();
      await assert.rejects(host.rpc(DELETE_RPC, { id: "a0000001" }), (error: Error) => error.message === "The schedule could not be deleted; see the plugin log");
      assert.ok(Date.now() - started < FAR_BELOW_CLI_MS, "the RPC's limit applies, not the CLI's");
      if (detail === null) assertStoppedWithin(host.logs, DELETE_RPC, "delete", RPC_MS);
      else assert.deepEqual(failures(host.logs, DELETE_RPC), [`switchboard: ${DELETE_RPC} failed: ${detail}`]);
      assert.equal(failures(host.logs, DELETE_RPC).length, 1, "one line, about the delete");
      assert.deepEqual(
        paseo.schedules.map((s) => s.id),
        ["a0000001"],
      );
    });
  }
});

test("the settings screen's delete: the ls before it and the delete together stay within the RPC's one time limit", async (t) => {
  const { plan } = inProcess(t);
  const { host, create } = await ready(t, {}, { limits: { cliMs: 60_000, rpcMs: 1500 } });
  assert.equal((await create()).status, 202);
  // The ls takes at least 900 ms by `Date.now()`, however loaded the machine is.
  plan.lsMs = 900;
  plan.delete = "hang";
  const started = Date.now();
  await assert.rejects(host.rpc(DELETE_RPC, { id: "a0000001" }), /could not be deleted/);
  assert.ok(Date.now() - started < FAR_BELOW_CLI_MS, "the RPC's limit applies, not the CLI's");
  assertStoppedWithin(host.logs, DELETE_RPC, "delete", 1500 - 900);
  assert.equal(failures(host.logs, DELETE_RPC).length, 1, "one line, about the delete");
});

/** The IDs a list answer carries. */
function ids(answer: { status: number; body: string }): string[] {
  assert.equal(answer.status, 200);
  return (JSON.parse(answer.body) as { schedules: Array<{ id: string }> }).schedules.map((s) => s.id);
}
