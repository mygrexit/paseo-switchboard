// Stage 3 without records (ticket #115): Paseo's schedule list is the only truth. An agent schedule
// of project P is a schedule whose name ends in a mark only Switchboard can make for P, a random value
// and the requested expiry signed with the secret over P. The cap, `GET /schedules`, deletes,
// the settings screen and stage 1 read `paseo schedule ls` each time. A create with an unclear outcome
// counts toward the cap in memory for two CLI time limits; nothing is looked for or deleted after it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { inProcessPaseo, type InProcessCall } from "./fake-paseo";
import { createHost } from "./harness";
import { archivedAgents, turnAfter } from "./runs";
import { NOW, dataDir, waitFor } from "./stage2";
import {
  ALPHA,
  ALPHA_ON,
  BETA,
  BETA_ON,
  DAY,
  MARK_FORM,
  MINUTE,
  VALID,
  addAlphaRun,
  addRunIn,
  alphaWith,
  callsOf,
  creates,
  nameIn,
  ready,
} from "./stage3";

const CLI_MS = 400;

const LIST_RPC = "switchboard.agent-schedules";
const DELETE_RPC = "switchboard.agent-schedules.delete";

/** The names a schedule identical to Alpha's agent schedule `name` would carry without a valid mark. */
function lookalikes(name: string): Array<{ what: string; name: string }> {
  const [whole, project, random, expiry, signed] = MARK_FORM.exec(name)!;
  const plain = name.slice(0, -whole.length);
  const flip = (hex: string) => `${hex.slice(0, -1)}${hex.endsWith("0") ? "1" : "0"}`;
  return [
    { what: "no mark", name: plain },
    { what: "a changed signature", name: `${plain} #${project}.${random}.${expiry}.${flip(signed!)}` },
    { what: "a changed expiry", name: `${plain} #${project}.${random}.${Number(expiry) + 1000}.${signed}` },
    { what: "a changed random value", name: `${plain} #${project}.${flip(random!)}.${expiry}.${signed}` },
    // The same signature, but no project in the mark.
    { what: "a mark without its project", name: `${plain} #${random}.${expiry}.${signed}` },
  ];
}

test("blocker: a schedule identical to an agent schedule but without a valid mark is never counted, listed, deleted or enabled for stage 1", async (t) => {
  const { host, create, list, remove, cli } = await ready(t, { schedules: [], agentSchedules: { ...alphaWith({ cap: 1 }), ...BETA_ON } });
  // One real create gives the name an agent schedule of Alpha carries; Paseo then loses it.
  assert.equal((await create()).status, 202);
  const name = nameIn(creates(cli)[0]!.argv);
  cli.remove("a0000001");
  const fakes = lookalikes(name).map(({ what, name }, i) => ({ what, ...cli.add({ id: `0c00000${i + 1}`, name, cwd: ALPHA.rootPath, prompt: VALID.prompt }) }));
  // Another project's agent schedule, and its name copied onto a schedule in Alpha's root.
  assert.equal((await create(VALID, "agent-2")).status, 202);
  const beta = cli.schedules().find((s) => s.id === "a0000002")!;
  fakes.push({ what: "Beta's mark", ...beta }, { what: "Beta's mark, copied", ...cli.add({ id: "0c000009", name: beta.name, cwd: ALPHA.rootPath }) });

  const listed = await list();
  assert.equal(listed.status, 200);
  assert.deepEqual(JSON.parse(listed.body), { schedules: [] }, "nothing listed");
  // On the settings page only Beta's mark verifies, for Beta, also on the copy in Alpha's root.
  assert.deepEqual(
    (await host.rpc(LIST_RPC, {})).schedules.map((s: { id: string; projectId: string }) => [s.id, s.projectId]),
    [
      ["a0000002", BETA.projectId],
      ["0c000009", BETA.projectId],
    ],
  );
  for (const fake of fakes.slice(0, -2)) {
    await assert.rejects(host.rpc(DELETE_RPC, { id: fake.id }), /not an agent schedule/, `${fake.what}: not deleted from the settings page`);
  }
  for (const fake of fakes) {
    assert.equal((await remove(fake.id)).status, 404, `${fake.what}: not deleted`);
    const run = addAlphaRun(host, { id: `run-${fake.id}`, scheduleId: fake.id, says: "silent" });
    await host.fire("agent.turn.after", turnAfter(run));
  }
  assert.deepEqual(callsOf(cli, "delete"), [], "no CLI delete");
  assert.deepEqual(archivedAgents(host), [], "no run archived");
  assert.equal((await create({ ...VALID, cron: "0 18 * * *" })).status, 202, "none counted toward Alpha's cap of 1");
});

test("every create's mark names the sender's project", async (t) => {
  const { create, cli } = await ready(t, { agentSchedules: { ...ALPHA_ON, ...BETA_ON } });
  assert.equal((await create()).status, 202);
  assert.equal((await create(VALID, "agent-2")).status, 202);
  assert.deepEqual(
    creates(cli).map((c) => MARK_FORM.exec(nameIn(c.argv))?.[1]),
    [ALPHA.projectId, BETA.projectId],
  );
});

test("blocker: a mark that names Beta but is signed for Alpha verifies for nobody: not for Alpha's agents, not for Beta's, not on the settings page", async (t) => {
  const { host, create, list, remove, cli } = await ready(t, {
    schedules: [],
    agentSchedules: { ...alphaWith({ cap: 1 }), [BETA.projectId]: { ...BETA_ON[BETA.projectId], cap: 1 } },
  });
  assert.equal((await create()).status, 202);
  const name = nameIn(creates(cli)[0]!.argv);
  const [whole, project, random, expiry, signed] = MARK_FORM.exec(name)!;
  assert.equal(project, ALPHA.projectId, "signed for Alpha");
  cli.change("a0000001", { name: `${name.slice(0, -whole.length)} #${BETA.projectId}.${random}.${expiry}.${signed}` });

  for (const agentId of ["agent-1", "agent-2"]) {
    assert.deepEqual(JSON.parse((await list(agentId)).body), { schedules: [] }, `not listed to ${agentId}`);
    assert.equal((await remove("a0000001", agentId)).status, 404, `not deleted by ${agentId}`);
  }
  assert.deepEqual((await host.rpc(LIST_RPC, {})).schedules, [], "not on the settings page");
  await assert.rejects(host.rpc(DELETE_RPC, { id: "a0000001" }), /not an agent schedule/, "not deleted from the settings page");
  for (const [i, project] of [ALPHA, BETA].entries()) {
    const run = addRunIn(host, project, { id: `run-${i}`, scheduleId: "a0000001", says: "silent" });
    await host.fire("agent.turn.after", turnAfter(run));
  }
  assert.deepEqual(archivedAgents(host), [], "no run archived");
  assert.deepEqual(callsOf(cli, "delete"), [], "no CLI delete");
  assert.equal((await create({ ...VALID, cron: "0 18 * * *" })).status, 202, "not counted toward Alpha's cap of 1");
  assert.equal((await create(VALID, "agent-2")).status, 202, "not counted toward Beta's cap of 1");
});

test("a create with an unclear outcome counts toward the cap: in memory before Paseo's list shows it, through the list after", async (t) => {
  const { create, list, cli, time } = await ready(t, { agentSchedules: alphaWith({ cap: 1 }) }, { limits: { cliMs: CLI_MS } });
  // The CLI gives up; Paseo makes the schedule only after the next `ls` has printed. Its name and
  // prompt are padded: Paseo's CLI trims both (#82, round trip), and the mark still verifies.
  cli.answer("create", { kind: "late" });
  assert.equal((await create({ ...VALID, name: ` ${VALID.name}\n`, prompt: `${VALID.prompt}\n` })).status, 404);
  cli.answer("create", { kind: "paseo" });
  assert.equal((await create({ ...VALID, cron: "0 18 * * *" })).status, 429, "counted in memory: the list did not show it");
  assert.deepEqual(cli.schedules().map((s) => [s.id, s.prompt]), [["a0000001", VALID.prompt]], "Paseo made it now, with the prompt trimmed");
  time.advance(2 * CLI_MS + 1000);
  assert.equal((await create({ ...VALID, cron: "0 19 * * *" })).status, 429, "counted through the list after the window");
  assert.equal(creates(cli).length, 1);
  assert.deepEqual(JSON.parse((await list()).body).schedules.map((s: { id: string; name: string }) => [s.id, s.name]), [["a0000001", "Switchboard: Daily build check"]]);
});

test("a create that fails without Paseo making anything frees its place after two CLI time limits", async (t) => {
  const { create, cli, time } = await ready(t, { agentSchedules: alphaWith({ cap: 1 }) }, { limits: { cliMs: CLI_MS } });
  cli.answer("create", { kind: "exit", code: 1, stderr: JSON.stringify({ error: { code: "SCHEDULE_CREATE_FAILED", message: "x" } }) });
  assert.equal((await create()).status, 404);
  cli.answer("create", { kind: "paseo" });
  assert.equal((await create()).status, 429, "within the window");
  time.advance(2 * CLI_MS);
  assert.equal((await create()).status, 202, "after the window, the list alone counts");
});

test("the cap counts a create with an unclear outcome at the decision time: one whose two CLI time limits end during the cap's ls no longer counts", async (t) => {
  let duringList = () => {};
  const paseo = inProcessPaseo({
    now: () => NOW,
    begin: (call) => {
      // The first create fails without Paseo making anything; the plugin cannot tell.
      if (call.argv[1] === "create" && paseo.calls.filter((c) => c.argv[1] === "create").length === 1) call.answer = "exit";
      if (call.argv[1] === "ls") duringList();
      return Promise.resolve();
    },
  });
  t.after(paseo.install());
  const { create, time } = await ready(t, { agentSchedules: alphaWith({ cap: 1 }) }, { limits: { cliMs: CLI_MS } });
  assert.equal((await create()).status, 404, "the unclear create");
  // The next request begins inside the window; its `ls` takes until the window's end.
  duringList = () => time.advance(2 * CLI_MS);
  assert.equal((await create()).status, 202, "at the decision time the window has ended");
});

test("a create Paseo carries out at any later time counts toward the cap once Paseo's list shows it (#112, adapted)", async (t) => {
  const host = createHost();
  let held: InProcessCall | null = null;
  const paseo = inProcessPaseo({
    now: () => NOW,
    // The first create never answers: the CLI gives up on it after its time limit.
    begin: (call) => {
      if (call.argv[1] === "create" && held === null) {
        held = call;
        return new Promise(() => undefined);
      }
      return Promise.resolve();
    },
  });
  t.after(paseo.install());
  const { create, list, time } = await ready(t, { agentSchedules: alphaWith({ cap: 1 }) }, { limits: { cliMs: CLI_MS } }, host);

  assert.equal((await create()).status, 404, "the create the CLI gave up on");
  time.advance(2 * CLI_MS + 1000);
  assert.equal((await create({ ...VALID, cron: "0 18 * * *" })).status, 202, "the place looked free");
  // Now Paseo carries out the first create.
  paseo.carryOut(held!);
  const listed = await list();
  assert.equal(listed.status, 200);
  assert.equal(JSON.parse(listed.body).schedules.length, 2, "both are Alpha's agent schedules");
  assert.equal((await create({ ...VALID, cron: "0 19 * * *" })).status, 429, "the late one counts");
  const alphas = paseo.schedules.filter((s) => s.cwd === ALPHA.rootPath && s.status !== "completed");
  assert.equal(alphas.length, 2, "Paseo holds the two, and no third was created");
});

// #85, recognised by resemblance; decision (d): Switchboard must never act on a schedule of the
// owner's as its own. Before #115, a pending clean-up recognised its schedule by name, cadence, target,
// prompt MAC, working directory, mode and creation time, and took a schedule the owner made later in
// the app with the same fields for the left-behind one and deleted it. Since #115 nothing is looked
// for after a failed create, and only a mark signed for the project makes a schedule an agent
// schedule: the owner's is never listed, counted, deleted or enabled for stage 1.
test("a schedule the owner makes after a failed create, with the same fields, is never deleted, listed, counted or enabled as an agent schedule", async (t) => {
  const { host, create, list, remove, cli, time } = await ready(t, { schedules: [], agentSchedules: alphaWith({ cap: 1 }) }, { limits: { cliMs: CLI_MS } });
  // Paseo refuses the create and makes nothing.
  cli.answer("create", {
    kind: "exit",
    code: 1,
    stderr: JSON.stringify({ error: { code: "SCHEDULE_CREATE_FAILED", message: "daemon unavailable" } }),
  });
  assert.equal((await create()).status, 404);
  assert.deepEqual(cli.schedules(), [], "Paseo made nothing");

  // Two minutes later the owner sets the schedule up in the app, with the request's fields.
  time.advance(2 * MINUTE);
  cli.add({
    id: "0c000001",
    name: "Switchboard: Daily build check",
    cadence: `cron:${VALID.cron}`,
    target: `new-agent:${VALID.provider}`,
    prompt: VALID.prompt,
    cwd: ALPHA.rootPath,
  });

  time.advance(MINUTE);
  assert.deepEqual(JSON.parse((await list()).body), { schedules: [] }, "not listed");
  assert.equal((await remove("0c000001")).status, 404);
  const run = addAlphaRun(host, { scheduleId: "0c000001", says: "silent" });
  await host.fire("agent.turn.after", turnAfter(run));
  assert.deepEqual(archivedAgents(host), [], "its run is not tidied up");
  assert.deepEqual(callsOf(cli, "delete"), [], "Switchboard deleted a schedule it never made");
  cli.answer("create", { kind: "paseo" });
  assert.equal((await create({ ...VALID, cron: "0 18 * * *" })).status, 202, "not counted toward the cap of 1");
  assert.deepEqual(
    cli.schedules().map((s) => s.id),
    ["0c000001", "a0000001"],
  );
});

// A `paseo schedule create` under way when the plugin stops. Paseo's runtime sends `shutdown`, then
// SIGTERM and SIGKILL to the plugin process after 2 s each (packages/server/src/server/plugins/runtime.ts);
// the CLI child is not killed with it and Paseo makes the schedule. Here the first instance's create is
// still waiting when the second instance starts on the same data, as after that kill. Since #115 the
// second instance keeps nothing about the create either: Paseo's list shows the schedule with its mark,
// signed with the same secret, and that is what counts (#83, lost intent).
test("a create under way when the plugin stops: after the restart the schedule Paseo made still counts toward the cap", async (t) => {
  const over = { agentSchedules: alphaWith({ cap: 1 }) };
  const first = await ready(t, over, { limits: { cliMs: 4000 } });
  // Paseo makes the schedule; the CLI's answer never reaches the plugin.
  first.cli.answer("create", { kind: "created-then", then: "hang" });
  const under = first.create().catch(() => null);
  await waitFor(() => first.cli.schedules().length === 1, "Paseo made the schedule");
  await first.stop();
  first.host.restoreConsole();
  await under;

  const host = createHost();
  mkdirSync(dataDir(host), { recursive: true });
  copyFileSync(join(dataDir(first.host), "secret"), join(dataDir(host), "secret"));
  const again = await ready(t, over, { limits: { cliMs: 4000 }, env: first.env }, host);
  first.cli.answer("create", { kind: "paseo" });
  const second = await again.create({ ...VALID, cron: "0 18 * * *" });
  const alpha = first.cli.schedules().filter((s) => s.cwd === ALPHA.rootPath).map((s) => s.id);
  assert.ok(!(second.status === 202 && alpha.length > 1), `cap 1 exceeded: status ${second.status}, Paseo holds ${alpha.join(", ")} for Alpha`);
});

test("fail closed: when Paseo's list cannot be read, a create and a delete are refused and stage 1 leaves an agent schedule's run alone", async (t) => {
  const { host, create, remove, cli } = await ready(t, { schedules: [] });
  assert.equal((await create()).status, 202);
  cli.answer("ls", { kind: "exit", code: 1, stderr: JSON.stringify({ error: { code: "DAEMON_UNAVAILABLE", message: "x" } }) });
  assert.equal((await create({ ...VALID, cron: "0 18 * * *" })).status, 404);
  assert.equal(creates(cli).length, 1, "no second create");
  assert.equal((await remove("a0000001")).status, 404);
  assert.deepEqual(callsOf(cli, "delete"), []);
  const run = addAlphaRun(host, { scheduleId: "a0000001", says: "silent" });
  await host.fire("agent.turn.after", turnAfter(run));
  assert.deepEqual(archivedAgents(host), []);
  assert.equal(host.agents.get("run-1")!.metadata["switchboard/handled"], undefined, "not even marked");
});

test("GET /schedules shows the name without the mark and the expiry from the mark, also after a restart", async (t) => {
  const first = await ready(t);
  assert.equal((await first.create({ ...VALID, expiresIn: "7d" })).status, 202);
  const expected = [
    {
      id: "a0000001",
      name: "Switchboard: Daily build check",
      cron: VALID.cron,
      timezone: null,
      nextRunAt: "2026-12-06T09:00:00.000Z",
      expiresAt: new Date(Date.parse(NOW) + 7 * DAY).toISOString(),
    },
  ];
  assert.deepEqual(JSON.parse((await first.list()).body), { schedules: expected });
  await first.stop();
  first.host.restoreConsole();

  const host = createHost();
  mkdirSync(dataDir(host), { recursive: true });
  copyFileSync(join(dataDir(first.host), "secret"), join(dataDir(host), "secret"));
  const again = await ready(t, {}, { env: first.env }, host);
  assert.deepEqual(JSON.parse((await again.list()).body), { schedules: expected });
});

test("stage 1: a silent run of a schedule with a valid mark for the run's project is archived", async (t) => {
  const { host, create } = await ready(t, { schedules: [] });
  assert.equal((await create()).status, 202);
  const run = addAlphaRun(host, { scheduleId: "a0000001", says: "silent" });
  await host.fire("agent.turn.after", turnAfter(run));
  assert.deepEqual(archivedAgents(host), ["run-1"]);
});

// Tidying up gives no new rights, it only archives silent runs: an agent schedule's runs are tidied up as long as Paseo
// lists the schedule with its mark, whether its project still allows schedules set by agents or not (GLOSSARY "Enabled
// schedule").
test("stage 1: a silent run of an agent schedule is archived also once stage 3 is off for its project", async (t) => {
  const { host, create, settle } = await ready(t, { schedules: [] });
  assert.equal((await create()).status, 202);
  await settle({ agentSchedules: alphaWith({ enabled: false }) });
  const run = addAlphaRun(host, { scheduleId: "a0000001", says: "silent" });
  await host.fire("agent.turn.after", turnAfter(run));
  assert.deepEqual(archivedAgents(host), ["run-1"]);
});

test("stage 1: a run of a schedule the owner did not enable, in a project without settings for schedules set by agents, reads no schedule list", async (t) => {
  const { host, cli, settle } = await ready(t, { schedules: [] });
  await settle({ agentSchedules: {} });
  const before = callsOf(cli, "ls").length;
  const run = addAlphaRun(host, { scheduleId: "a0000009", says: "silent" });
  await host.fire("agent.turn.after", turnAfter(run));
  assert.deepEqual(archivedAgents(host), []);
  assert.equal(callsOf(cli, "ls").length, before, "no ls: agent schedules exist only in projects that had settings for them");
});

test("stage 1: a report run of an agent schedule sends its push also once messages between projects are off", async (t) => {
  const { host, create, settle } = await ready(t, { schedules: [] });
  assert.equal((await create()).status, 202);
  await settle({ stage2Enabled: false });
  const run = addAlphaRun(host, { scheduleId: "a0000001", says: "2" });
  await host.fire("agent.turn.after", turnAfter(run));
  assert.deepEqual(archivedAgents(host), []);
  assert.equal((host.notifications.at(-1) as { key?: string } | undefined)?.key, "switchboard:run:run-1");
});

test("stage 1: a run of an agent schedule placed in another project than the mark's is left alone", async (t) => {
  const { host, create } = await ready(t, { schedules: [], agentSchedules: { ...ALPHA_ON, ...BETA_ON } });
  assert.equal((await create(VALID, "agent-2")).status, 202, "Beta's agent schedule");
  const run = addAlphaRun(host, { scheduleId: "a0000001", says: "silent" });
  await host.fire("agent.turn.after", turnAfter(run));
  assert.deepEqual(archivedAgents(host), []);
});

test("stage 3 writes nothing into the private folder", async (t) => {
  const host = createHost();
  const { create, list, remove } = await ready(t, {}, {}, host);
  assert.equal((await create()).status, 202);
  assert.equal((await list()).status, 200);
  assert.equal((await remove("a0000001")).status, 202);
  assert.deepEqual(readdirSync(dataDir(host)).sort(), ["secret", "token-sha256"]);
});

test("a name or prompt sent with an unpaired surrogate reaches the CLI with U+FFFD in its place; the mark arrives whole and the schedule is an agent schedule", async (t) => {
  const { create, list, cli } = await ready(t);
  const replacement = String.fromCodePoint(0xfffd);
  // A lone high surrogate at the end of the name, a lone low one inside the prompt, written as JSON escapes.
  const body = JSON.stringify({ ...VALID, name: "Build check X", prompt: "Check the build Y and report." })
    .replace("check X", "check \\ud83d")
    .replace("build Y and", "build \\udc00 and");
  assert.equal((await create(body)).status, 202);
  const argv = creates(cli)[0]!.argv;
  assert.match(nameIn(argv), MARK_FORM);
  assert.ok(nameIn(argv).startsWith(`Switchboard: Build check ${replacement} #`), nameIn(argv));
  assert.equal(argv.at(-1), `Check the build ${replacement} and report.`);
  assert.deepEqual(
    JSON.parse((await list()).body).schedules.map((s: { name: string }) => s.name),
    [`Switchboard: Build check ${replacement}`],
  );
});
