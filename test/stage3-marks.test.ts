// Stage 3 without records (ticket #115): Paseo's schedule list is the only truth. An agent schedule
// of project P is a schedule whose name ends in a mark only Switchboard can make for P, a random value
// and the requested expiry signed with the badge secret over P. The cap, `GET /schedules`, deletes,
// the settings screen and stage 1 read `paseo schedule ls` each time. A create with an unclear outcome
// counts toward the cap in memory for two CLI time limits; nothing is looked for or deleted after it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { inProcessPaseo, type InProcessCall } from "./fake-paseo";
import { createHost } from "./harness";
import { archivedAgents, turnAfter } from "./runs";
import { NOW, dataDir } from "./stage2";
import {
  ALPHA,
  ALPHA_ON,
  BETA_ON,
  DAY,
  MARK_FORM,
  VALID,
  addAlphaRun,
  alphaWith,
  callsOf,
  creates,
  nameIn,
  ready,
} from "./stage3";

const CLI_MS = 400;

/** The names a schedule identical to Alpha's agent schedule `name` would carry without a valid mark. */
function lookalikes(name: string): Array<{ what: string; name: string }> {
  const [, random, expiry, signed] = MARK_FORM.exec(name)!;
  const plain = name.slice(0, -MARK_FORM.exec(name)![0].length);
  const flip = (hex: string) => `${hex.slice(0, -1)}${hex.endsWith("0") ? "1" : "0"}`;
  return [
    { what: "no mark", name: plain },
    { what: "a changed signature", name: `${plain} #${random}.${expiry}.${flip(signed!)}` },
    { what: "a changed expiry", name: `${plain} #${random}.${Number(expiry) + 1000}.${signed}` },
    { what: "a changed random value", name: `${plain} #${flip(random!)}.${expiry}.${signed}` },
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
  for (const fake of fakes) {
    assert.equal((await remove(fake.id)).status, 404, `${fake.what}: not deleted`);
    const run = addAlphaRun(host, { id: `run-${fake.id}`, scheduleId: fake.id, says: "silent" });
    await host.fire("agent.turn.after", turnAfter(run));
  }
  assert.deepEqual(callsOf(cli, "delete"), [], "no CLI delete");
  assert.deepEqual(archivedAgents(host), [], "no run archived");
  assert.equal((await create({ ...VALID, cron: "0 18 * * *" })).status, 202, "none counted toward Alpha's cap of 1");
});

test("a create with an unclear outcome counts toward the cap: in memory before Paseo's list shows it, through the list after", async (t) => {
  const { create, cli, time } = await ready(t, { agentSchedules: alphaWith({ cap: 1 }) }, { limits: { cliMs: CLI_MS } });
  // The CLI gives up; Paseo makes the schedule only after the next `ls` has printed.
  cli.answer("create", { kind: "late" });
  assert.equal((await create()).status, 404);
  cli.answer("create", { kind: "paseo" });
  assert.equal((await create({ ...VALID, cron: "0 18 * * *" })).status, 429, "counted in memory: the list did not show it");
  assert.equal(cli.schedules().length, 1, "Paseo made it now");
  time.advance(2 * CLI_MS + 1000);
  assert.equal((await create({ ...VALID, cron: "0 19 * * *" })).status, 429, "counted through the list after the window");
  assert.equal(creates(cli).length, 1);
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
  for (const file of ["secret", "installation-id"]) copyFileSync(join(dataDir(first.host), file), join(dataDir(host), file));
  const again = await ready(t, {}, { env: first.env }, host);
  assert.deepEqual(JSON.parse((await again.list()).body), { schedules: expected });
});

test("stage 1: a silent run of a schedule with a valid mark for the run's project is archived while stage 3 is on for that project", async (t) => {
  const { host, create } = await ready(t, { schedules: [] });
  assert.equal((await create()).status, 202);
  const run = addAlphaRun(host, { scheduleId: "a0000001", says: "silent" });
  await host.fire("agent.turn.after", turnAfter(run));
  assert.deepEqual(archivedAgents(host), ["run-1"]);
});

test("stage 1: a run of an agent schedule is left alone while stage 3 is off for its project", async (t) => {
  const { host, create, settle } = await ready(t, { schedules: [] });
  assert.equal((await create()).status, 202);
  await settle({ agentSchedules: alphaWith({ enabled: false }) });
  const run = addAlphaRun(host, { scheduleId: "a0000001", says: "silent" });
  await host.fire("agent.turn.after", turnAfter(run));
  assert.deepEqual(archivedAgents(host), []);
});

test("stage 1: a run of an agent schedule placed in another project than the mark's is left alone", async (t) => {
  const { host, create } = await ready(t, { schedules: [], agentSchedules: { ...ALPHA_ON, ...BETA_ON } });
  assert.equal((await create(VALID, "agent-2")).status, 202, "Beta's agent schedule");
  const run = addAlphaRun(host, { scheduleId: "a0000001", says: "silent" });
  await host.fire("agent.turn.after", turnAfter(run));
  assert.deepEqual(archivedAgents(host), []);
});

test("stage 3 writes nothing into the private folder; files an earlier version kept there are neither read nor changed", async (t) => {
  const host = createHost();
  mkdirSync(dataDir(host), { recursive: true });
  const old = { "agent-schedules.json": "not a list\n", "pending-cleanups.json": '[{"id":"x"}]\n' };
  for (const [file, content] of Object.entries(old)) writeFileSync(join(dataDir(host), file), content, { mode: 0o600 });
  const { create, list, remove } = await ready(t, {}, {}, host);
  assert.equal((await create()).status, 202, "stage 2 is on: the old files were not read");
  assert.equal((await list()).status, 200);
  assert.equal((await remove("a0000001")).status, 202);
  assert.deepEqual(readdirSync(dataDir(host)).sort(), ["agent-schedules.json", "installation-id", "pending-cleanups.json", "secret", "token-sha256"]);
  for (const [file, content] of Object.entries(old)) assert.equal(readFileSync(join(dataDir(host), file), "utf8"), content, file);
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
