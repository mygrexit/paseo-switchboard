// An agent lists and deletes the schedules Switchboard created for its own project: spec #1
// "Stage 3: schedules created by agents" (endpoints, guard rails, recording, deleting); ticket #10.
// Real HTTP requests to 127.0.0.1, and a fake `paseo` first on the PATH the plugin hands to its real
// `execFile` call. The fake's `ls` rows carry each schedule's prompt, so a prompt passed on would show.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { installFakePaseo, type CliAnswer } from "./fake-paseo";
import { createHost } from "./harness";
import { NOW, badgeOf, dataDir, send, start, waitFor } from "./stage2";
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
  recordFile,
  recordedIds,
} from "./stage3";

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
  assert.deepEqual(
    callsOf(cli, "ls").map((c) => c.argv),
    [["schedule", "ls", "--json"]],
  );
  assert.equal(callsOf(cli, "ls")[0]!.env.PASEO_AGENT_ID, undefined);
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

test("GET /schedules for a project without agent schedules answers 200 with an empty list and calls no CLI", async (t) => {
  const { list, cli } = await ready(t);
  cli.add({ id: "0a1b2c3d", cwd: ALPHA.rootPath });
  const answer = await list();
  assert.equal(answer.status, 200);
  assert.deepEqual(JSON.parse(answer.body), { schedules: [] });
  assert.deepEqual(cli.calls(), []);
});

test("reading the list drops entries whose schedule Paseo no longer lists or lists as completed; a paused one stays", async (t) => {
  const { host, create, list, cli } = await ready(t, { agentSchedules: alphaWith({ cap: 5 }) });
  for (let i = 0; i < 3; i++) assert.equal((await create()).status, 202);
  cli.remove("a0000001");
  cli.change("a0000002", { status: "completed" });
  cli.change("a0000003", { status: "paused" });
  assert.deepEqual(ids(await list()), ["a0000003"]);
  assert.deepEqual(recordedIds(host), ["a0000003"]);
  assert.ok(host.logs.some((l) => l.includes("list of schedules, 1 listed, text none: 200") && l.includes("dropped a0000001, a0000002 as gone or completed")));
});

test("reading the list also drops another project's stale entries, and keeps its current ones", async (t) => {
  const { host, create, list, cli } = await ready(t, { agentSchedules: { ...ALPHA_ON, ...BETA_ON } });
  assert.equal((await create()).status, 202);
  assert.equal((await create(VALID, "agent-2")).status, 202);
  assert.equal((await create(VALID, "agent-2")).status, 202);
  cli.remove("a0000002");
  assert.deepEqual(ids(await list()), ["a0000001"]);
  assert.deepEqual(recordedIds(host), ["a0000001", "a0000003"]);
});

test("an agent schedule recorded while another project's list is read is kept, though that list does not show it yet", async (t) => {
  const { host, create, list, cli } = await ready(t, { agentSchedules: { ...ALPHA_ON, ...BETA_ON } });
  assert.equal((await create()).status, 202);
  cli.answer("ls", { kind: "paseo", delayMs: 1500 });
  const listing = list();
  // Beta's create starts once Alpha's `ls` has read Paseo's schedules, and is recorded before it answers.
  await waitFor(() => callsOf(cli, "ls").length === 1, "Alpha's ls");
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal((await create(VALID, "agent-2")).status, 202);
  assert.deepEqual(recordedIds(host), ["a0000001", "a0000002"]);
  assert.deepEqual(ids(await listing), ["a0000001"]);
  assert.deepEqual(recordedIds(host), ["a0000001", "a0000002"]);
});

test("fail closed: when Paseo's list cannot be read, GET /schedules gets the identity refusal's 404 and nothing is dropped", async (t) => {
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
      const { host, create, list, cli, port } = await ready(t, {}, { limits: { cliMs: 400 } });
      assert.equal((await create()).status, 202);
      cli.answer("ls", answer);
      const reply = await list();
      assert.equal(reply.status, 404, what);
      assert.equal(reply.body, (await identityRefusal(port)).body);
      assert.deepEqual(recordedIds(host), ["a0000001"]);
      const line = host.logs.find((l) => l.includes("list of schedules, text none: 404"));
      assert.ok(line?.includes("cli-failed") && line.includes(detail), `log line: ${line}`);
    });
  }
});

test("rows Paseo lists in an unexpected shape count as gone; the answer carries only the fixed fields", async (t) => {
  const { host, create, list, cli } = await ready(t, { agentSchedules: alphaWith({ cap: 5 }) });
  assert.equal((await create()).status, 202);
  assert.equal((await create()).status, 202);
  cli.answer("ls", {
    kind: "exit",
    code: 0,
    stdout: JSON.stringify([
      { id: "a0000001", name: 7, cadence: "every:60000ms", status: "active", nextRunAt: null, prompt: PROMPT, cwd: "/etc" },
      { id: ["a0000002"], status: "active" },
    ]),
  });
  const answer = await list();
  assert.deepEqual(JSON.parse(answer.body), {
    schedules: [{ id: "a0000001", name: null, cron: null, timezone: null, nextRunAt: null, expiresAt: "2026-12-12T10:00:00.000Z" }],
  });
  assert.deepEqual(recordedIds(host), ["a0000001"]);
});

// --- Deleting -------------------------------------------------------------------------------------

test("DELETE /schedules/<id> deletes through `paseo schedule delete <id> --json`, removes the entry and answers 202", async (t) => {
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
  assert.deepEqual(recordedIds(host), ["a0000002"]);
  assert.deepEqual(
    cli.schedules().map((s) => s.id),
    ["a0000002"],
  );
  assert.deepEqual(ids(await list()), ["a0000002"]);
  assert.ok(host.logs.some((l) => l.includes(`request from agent agent-1 of project ${ALPHA.projectId}: delete of schedule a0000001, text none: 202`)));
});

test("a deleted schedule frees its place under the cap", async (t) => {
  const { create, remove } = await ready(t);
  for (let i = 0; i < 3; i++) assert.equal((await create()).status, 202);
  assert.equal((await create()).status, 429);
  assert.equal((await remove("a0000002")).status, 202);
  assert.equal((await create()).status, 202);
});

test("blocker: the owner's schedules, another project's agent schedules and unknown IDs get the identity refusal's 404 and no CLI call", async (t) => {
  const { host, create, remove, cli, port } = await ready(t, { agentSchedules: { ...ALPHA_ON, ...BETA_ON } });
  assert.equal((await create()).status, 202);
  assert.equal((await create(VALID, "agent-2")).status, 202);
  cli.add({ id: "0a1b2c3d", name: "Owner's own", cwd: ALPHA.rootPath });
  const before = cli.calls().length;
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
  assert.equal(cli.calls().length, before, "no CLI call");
  assert.deepEqual(recordedIds(host), ["a0000001", "a0000002"]);
  assert.deepEqual(
    cli.schedules().map((s) => s.id),
    ["a0000001", "a0000002", "0a1b2c3d"],
  );
  assert.ok(host.logs.some((l) => l.includes("delete of schedule 0a1b2c3d, text none: 404 (unknown-schedule)")));
});

test("when Paseo's delete fails or answers in another shape, the answer is 404 and the entry stays", async (t) => {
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
      const { host, create, remove, cli, port } = await ready(t, {}, { limits: { cliMs: 400 } });
      assert.equal((await create()).status, 202);
      cli.answer("delete", answer);
      const reply = await remove("a0000001");
      assert.equal(reply.status, 404);
      assert.equal(reply.body, (await identityRefusal(port)).body);
      assert.deepEqual(recordedIds(host), ["a0000001"]);
      const line = host.logs.find((l) => l.includes("delete of schedule a0000001, text none: 404"));
      assert.ok(line?.includes("cli-failed") && line.includes(detail), `log line: ${line}`);
    });
  }
});

test("a schedule Paseo deleted whose entry cannot be removed still answers 202; it no longer shows, and the next write leaves it out", async (t) => {
  const { host, create, remove, list } = await ready(t);
  assert.equal((await create()).status, 202);
  assert.equal((await create({ ...VALID, cron: "0 18 * * *" })).status, 202);
  // A folder where the list belongs: the atomic write cannot replace it.
  rmSync(recordFile(host));
  mkdirSync(recordFile(host));
  assert.equal((await remove("a0000001")).status, 202);
  assert.ok(host.logs.some((l) => l.includes("schedule a0000001 deleted, its entry not removed")));
  rmSync(recordFile(host), { recursive: true });
  assert.deepEqual(ids(await list()), ["a0000002"]);
  assert.equal((await create({ ...VALID, cron: "0 20 * * *" })).status, 202);
  assert.deepEqual(recordedIds(host), ["a0000002", "a0000003"]);
});

// --- Methods and paths ----------------------------------------------------------------------------

test("blocker: agents cannot update schedules; any other method or path gets the identity refusal's 404, no CLI call, nothing removed", async (t) => {
  const { host, create, headers, cli, port } = await ready(t);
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
  assert.deepEqual(recordedIds(host), ["a0000001"]);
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
  assert.deepEqual(recordedIds(host), ["a0000001"]);
  assert.ok(host.logs.some((l) => l.includes("list of schedules, text none: 404 (stage3-off)")));
});

test("with stage 2 off nothing listens, so nothing can be listed or deleted", async (t) => {
  const { create, list, remove, settle, host } = await ready(t);
  assert.equal((await create()).status, 202);
  await settle({ stage2Enabled: false });
  await assert.rejects(list());
  await assert.rejects(remove("a0000001"));
  assert.deepEqual(recordedIds(host), ["a0000001"]);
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
  assert.deepEqual(recordedIds(host), ["a0000001"]);
});

test("GET and DELETE count toward the sending project's rate limit: over it, 429 and no CLI call", async (t) => {
  const { host, create, list, remove, cli } = await ready(t, { rateLimitPerHour: 3 });
  assert.equal((await create()).status, 202);
  assert.equal((await list()).status, 200);
  assert.equal((await list()).status, 200);
  const before = cli.calls().length;
  assert.equal((await list()).status, 429);
  assert.equal((await remove("a0000001")).status, 429);
  assert.equal(cli.calls().length, before);
  assert.deepEqual(recordedIds(host), ["a0000001"]);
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

test("the settings screen's RPC lists every project's agent schedules with Paseo's name, cron and next run and the creating agent, never a prompt", async (t) => {
  const { host, create, cli } = await ready(t, { agentSchedules: { ...ALPHA_ON, ...BETA_ON } });
  assert.deepEqual(await host.rpc(LIST_RPC, {}), { schedules: [], usable: true, listed: true });
  assert.deepEqual(cli.calls(), [], "nothing recorded, no list read");
  assert.equal((await create()).status, 202);
  assert.equal((await create({ ...VALID, name: "Beta's check", timezone: "Europe/Berlin" }, "agent-2")).status, 202);
  cli.add({ id: "0a1b2c3d", name: "Owner's own", cwd: ALPHA.rootPath });
  const listed = await host.rpc(LIST_RPC, {});
  assert.deepEqual(listed, {
    schedules: [
      {
        id: "a0000001",
        projectId: ALPHA.projectId,
        createdBy: "agent-1",
        created: NOW,
        expiresAt: "2026-12-12T10:00:00.000Z",
        name: "Switchboard: Daily build check",
        cron: "0 9 * * *",
        timezone: null,
        nextRunAt: "2026-12-06T09:00:00.000Z",
        status: "active",
      },
      {
        id: "a0000002",
        projectId: BETA.projectId,
        createdBy: "agent-2",
        created: NOW,
        expiresAt: "2026-12-12T10:00:00.000Z",
        name: "Switchboard: Beta's check",
        cron: "0 9 * * *",
        timezone: "Europe/Berlin",
        nextRunAt: "2026-12-06T09:00:00.000Z",
        status: "active",
      },
    ],
    usable: true,
    listed: true,
  });
  assert.ok(!JSON.stringify(listed).includes(PROMPT));
});

test("the settings screen's list drops entries Paseo no longer lists or has completed", async (t) => {
  const { host, create, cli } = await ready(t);
  assert.equal((await create()).status, 202);
  assert.equal((await create({ ...VALID, cron: "0 18 * * *" })).status, 202);
  cli.change("a0000001", { status: "completed" });
  const listed = await host.rpc(LIST_RPC, {});
  assert.deepEqual(
    listed.schedules.map((s: { id: string }) => s.id),
    ["a0000002"],
  );
  assert.deepEqual(recordedIds(host), ["a0000002"]);
});

test("the settings screen's list logs the entries it drops, as GET /schedules does", async (t) => {
  const { host, create, cli } = await ready(t);
  assert.equal((await create()).status, 202);
  assert.equal((await create({ ...VALID, cron: "0 18 * * *" })).status, 202);
  cli.remove("a0000001");
  const before = host.logs.length;
  await host.rpc(LIST_RPC, {});
  assert.ok(
    host.logs.slice(before).some((l) => l.includes(LIST_RPC) && l.includes("dropped a0000001 as gone or completed")),
    "the drop is logged",
  );
});

test("when the settings screen's list cannot drop a stale entry, that is logged too", async (t) => {
  const { host, create, cli } = await ready(t);
  assert.equal((await create()).status, 202);
  cli.remove("a0000001");
  // A folder where the list belongs: the atomic write cannot replace it.
  rmSync(recordFile(host));
  mkdirSync(recordFile(host));
  const before = host.logs.length;
  await host.rpc(LIST_RPC, {});
  assert.ok(
    host.logs.slice(before).some((l) => l.includes(LIST_RPC) && l.includes("could not drop a0000001 (gone or completed)")),
    "the failed drop is logged",
  );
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

test("when Paseo's list cannot be read, the settings screen still lists the recorded entries, without Paseo's fields, and says so", async (t) => {
  const { host, create, cli } = await ready(t, {}, { limits: { cliMs: 60_000, rpcMs: 300 } });
  assert.equal((await create()).status, 202);
  cli.answer("ls", { kind: "hang" });
  const started = Date.now();
  const listed = await host.rpc(LIST_RPC, {});
  assert.ok(Date.now() - started < 5000, "the RPC's own CLI time limit applies");
  assert.deepEqual(listed, {
    schedules: [
      {
        id: "a0000001",
        projectId: ALPHA.projectId,
        createdBy: "agent-1",
        created: NOW,
        expiresAt: "2026-12-12T10:00:00.000Z",
        name: null,
        cron: null,
        timezone: null,
        nextRunAt: null,
        status: null,
      },
    ],
    usable: true,
    listed: false,
  });
  assert.deepEqual(recordedIds(host), ["a0000001"]);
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

test("the settings screen's delete button deletes through `paseo schedule delete <id> --json` and removes the entry, for any project", async (t) => {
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
  assert.deepEqual(recordedIds(host), ["a0000001"]);
  assert.deepEqual(
    cli.schedules().map((s) => s.id),
    ["a0000001"],
  );
  assert.ok(host.logs.some((l) => l.includes("agent schedule a0000002 deleted from the settings screen")));
});

test("blocker: the delete RPC refuses any ID that is not a recorded agent schedule, without a CLI call", async (t) => {
  const { host, create, cli } = await ready(t);
  assert.equal((await create()).status, 202);
  cli.add({ id: "0a1b2c3d", cwd: ALPHA.rootPath });
  const before = cli.calls().length;
  for (const id of ["0a1b2c3d", "a0000099", "", "-a0000001", "--json", "a0000001 --all", "../a0000001"]) {
    await assert.rejects(host.rpc(DELETE_RPC, { id }), /not an agent schedule|Too small|too_small/, JSON.stringify(id));
  }
  assert.equal(cli.calls().length, before);
  assert.deepEqual(recordedIds(host), ["a0000001"]);
});

test("when Paseo's delete fails from the settings screen, the RPC says so, within its own CLI time limit, and the entry stays", async (t) => {
  const { host, create, cli } = await ready(t, {}, { limits: { cliMs: 60_000, rpcMs: 300 } });
  assert.equal((await create()).status, 202);
  for (const answer of [{ kind: "hang" }, { kind: "exit", code: 1 }, { kind: "exit", code: 0, stdout: "{}" }] as const) {
    cli.answer("delete", answer);
    const started = Date.now();
    await assert.rejects(host.rpc(DELETE_RPC, { id: "a0000001" }), (error: Error) => error.message === "The schedule could not be deleted; see the plugin log");
    assert.ok(Date.now() - started < 5000);
  }
  assert.deepEqual(recordedIds(host), ["a0000001"]);
  assertStoppedWithin(host.logs, DELETE_RPC, "delete", 300);
});

/** The IDs a list answer carries. */
function ids(answer: { status: number; body: string }): string[] {
  assert.equal(answer.status, 200);
  return (JSON.parse(answer.body) as { schedules: Array<{ id: string }> }).schedules.map((s) => s.id);
}
