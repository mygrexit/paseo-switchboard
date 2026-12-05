// A schedule Paseo makes for a `paseo schedule create` the plugin got no schedule from: tickets #43
// and #82 to #85. Every create gets a pending clean-up for its project in the private folder before
// it runs, removed once its schedule is recorded; its mark, a random value at the end of the
// schedule's name, is what recognises the schedule. An entry that stays is looked for again at the
// project's next stage-3 request, before that request's own work, and when the plugin stops. It
// counts toward the cap until a list read that began after its due time showed no schedule with its
// mark, or until it is dropped once the schedule it stands for would have expired. Real HTTP
// requests and the fake `paseo`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHost } from "./harness";
import { NOW, dataDir, freePort, start } from "./stage2";
import {
  ALPHA,
  ALPHA_ON,
  BETA,
  DAY,
  MINUTE,
  VALID,
  alphaWith,
  callsOf,
  creates,
  identityRefusal,
  markIn,
  nameIn,
  pending,
  pendingFile,
  ready,
  recordFile,
  recordedIds,
} from "./stage3";

/** The CLI time limit in these tests; a create's clean-up is due two limits after it was written. */
const CLI_MS = 400;

/** The `schedule …` calls since `from`, as subcommand and ID. */
const callsSince = (cli: Parameters<typeof callsOf>[0], from: number) =>
  cli
    .calls()
    .slice(from)
    .map((c) => (c.argv[1] === "create" || c.argv[1] === "ls" ? c.argv[1] : `${c.argv[1]} ${c.argv[2]}`));

test("a schedule Paseo makes after the clean-up's first ls is deleted at the project's next stage-3 request, before its own work", async (t) => {
  for (const route of ["POST /schedules", "GET /schedules"] as const) {
    await t.test(route, async (t) => {
      const { host, create, list, cli } = await ready(t, {}, { limits: { cliMs: CLI_MS } });
      cli.answer("create", { kind: "late" });
      assert.equal((await create()).status, 404);
      // The first clean-up's ls did not show it; Paseo made it right after.
      assert.deepEqual(
        cli.schedules().map((s) => s.id),
        ["a0000001"],
      );
      assert.deepEqual(callsOf(cli, "delete"), []);

      cli.answer("create", { kind: "paseo" });
      const from = cli.calls().length;
      const answer = route === "POST /schedules" ? await create({ ...VALID, cron: "0 18 * * *" }) : await list();
      assert.equal(answer.status, route === "POST /schedules" ? 202 : 200);
      const own = route === "POST /schedules" ? ["create"] : [];
      assert.deepEqual(callsSince(cli, from), ["ls", "inspect a0000001", "delete a0000001", ...own]);
      assert.deepEqual(
        cli.schedules().map((s) => s.id),
        route === "POST /schedules" ? ["a0000002"] : [],
      );
      assert.deepEqual(recordedIds(host), route === "POST /schedules" ? ["a0000002"] : []);
      assert.deepEqual(pending(host), []);
      const line = host.logs.filter((l) => l.includes("request from agent agent-1")).at(-1);
      assert.ok(line?.includes("pending clean-up: a0000001 deleted"), `log line: ${line}`);
    });
  }
});

test("a schedule found and deleted right away settles its pending clean-up: the next request reads no list", async (t) => {
  const { host, create, cli } = await ready(t, {}, { limits: { cliMs: CLI_MS } });
  cli.answer("create", { kind: "created-then", then: "exit" });
  assert.equal((await create()).status, 404);
  assert.deepEqual(
    callsOf(cli, "delete").map((c) => c.argv[2]),
    ["a0000001"],
  );
  assert.deepEqual(pending(host), []);
  cli.answer("create", { kind: "paseo" });
  const from = cli.calls().length;
  assert.equal((await create()).status, 202);
  assert.deepEqual(callsSince(cli, from), ["create"]);
});

test("a pending clean-up counts toward the cap: with the cap reached that way, POST /schedules answers 429 without a create call", async (t) => {
  const { host, create, cli } = await ready(t, { agentSchedules: alphaWith({ cap: 1 }) }, { limits: { cliMs: CLI_MS } });
  cli.answer("create", { kind: "hang" });
  assert.equal((await create()).status, 404);
  assert.equal(pending(host).length, 1);
  assert.equal(pending(host)[0]!.projectId, ALPHA.projectId);
  cli.answer("create", { kind: "paseo" });
  assert.equal((await create()).status, 429);
  assert.equal(creates(cli).length, 1, "no second create call");
  assert.deepEqual(recordedIds(host), []);
});

test("a pending clean-up whose schedule never appears is cleared by a list read that begins after its due time; then the place is free", async (t) => {
  const { host, create, cli, time } = await ready(t, { agentSchedules: alphaWith({ cap: 1 }) }, { limits: { cliMs: CLI_MS } });
  cli.answer("create", { kind: "hang" });
  assert.equal((await create()).status, 404);
  cli.answer("create", { kind: "paseo" });
  // Paseo may still make it until one more create time limit has passed.
  assert.equal((await create()).status, 429);
  assert.equal(pending(host).length, 1);
  time.advance(CLI_MS + 1000);
  assert.equal((await create()).status, 202);
  assert.deepEqual(pending(host), []);
  assert.deepEqual(recordedIds(host), ["a0000001"]);
  const line = host.logs.filter((l) => l.includes("request from agent agent-1")).at(-1);
  assert.ok(line?.includes("pending clean-up: 1 cleared, 0 dropped, 0 kept"), `log line: ${line}`);
});

test("fail closed: a pending clean-up is kept while Paseo's list cannot be read, and counts toward the cap", async (t) => {
  const { host, create, cli, time } = await ready(t, { agentSchedules: alphaWith({ cap: 1 }) }, { limits: { cliMs: CLI_MS } });
  cli.answer("create", { kind: "hang" });
  assert.equal((await create()).status, 404);
  cli.answer("ls", { kind: "exit", code: 1, stderr: JSON.stringify({ error: { code: "DAEMON_UNREACHABLE", message: "x" } }) });
  cli.answer("create", { kind: "paseo" });
  time.advance(DAY);
  assert.equal((await create()).status, 429);
  assert.equal(pending(host).length, 1);
  const line = host.logs.filter((l) => l.includes("request from agent agent-1")).at(-1);
  assert.ok(
    line?.includes("pending clean-up: 0 cleared, 0 dropped, 1 kept; paseo schedule ls failed (exit 1, DAEMON_UNREACHABLE)"),
    `log line: ${line}`,
  );
});

test("a pending clean-up is dropped once the schedule it stands for would have expired, and then no longer counts", async (t) => {
  const { host, create, cli, time } = await ready(t, { agentSchedules: alphaWith({ cap: 1 }) }, { limits: { cliMs: CLI_MS } });
  cli.answer("create", { kind: "hang" });
  assert.equal((await create({ ...VALID, expiresIn: "2d" })).status, 404);
  // Paseo's list never answers, so no look can clear it.
  cli.answer("ls", { kind: "exit", code: 1 });
  cli.answer("create", { kind: "paseo" });
  time.advance(2 * DAY);
  assert.equal((await create()).status, 429);
  assert.equal(pending(host).length, 1);
  // The cap's minute of grace after the expiry, as for a recorded agent schedule.
  time.advance(MINUTE + 1);
  assert.equal((await create()).status, 202);
  assert.deepEqual(pending(host), []);
  const line = host.logs.filter((l) => l.includes("request from agent agent-1")).at(-1);
  assert.ok(line?.includes("pending clean-up: 0 cleared, 1 dropped, 0 kept"), `log line: ${line}`);
});

test("a pending clean-up survives a restart of the plugin: it still counts, and is looked for at the next request", async (t) => {
  const first = await ready(t, { agentSchedules: alphaWith({ cap: 1 }) }, { limits: { cliMs: CLI_MS } });
  first.cli.answer("create", { kind: "hang" });
  assert.equal((await first.create()).status, 404);
  await first.stop();
  first.host.restoreConsole();
  assert.equal(pending(first.host).length, 1);

  // A new plugin process with the same PASEO_HOME and the same fake `paseo`. The new fake host gets a
  // copy of the badge key, so its agents present badges the plugin accepts.
  const host = createHost();
  mkdirSync(dataDir(host), { recursive: true });
  for (const file of ["secret", "installation-id"]) copyFileSync(join(dataDir(first.host), file), join(dataDir(host), file));
  const again = await ready(t, { agentSchedules: alphaWith({ cap: 1 }) }, { limits: { cliMs: CLI_MS }, env: first.env }, host);
  first.cli.answer("create", { kind: "paseo" });
  assert.equal((await again.create()).status, 429);
  assert.equal(creates(first.cli).length, 1, "no second create call");
  // Made late after all, and found at the next request after the restart.
  first.cli.add({
    id: "0c000001",
    name: nameIn(creates(first.cli)[0]!.argv),
    cadence: "cron:0 9 * * *",
    target: "new-agent:claude/sonnet",
    prompt: VALID.prompt,
    cwd: ALPHA.rootPath,
    mode: "default",
  });
  const from = first.cli.calls().length;
  assert.equal((await again.create()).status, 202);
  assert.deepEqual(callsSince(first.cli, from), ["ls", "inspect 0c000001", "delete 0c000001", "create"]);
  assert.deepEqual(pending(first.host), []);
});

test("when the plugin stops, its pending clean-ups are looked for again and a schedule found is deleted", async (t) => {
  const { host, create, cli, stop } = await ready(t, {}, { limits: { cliMs: CLI_MS } });
  cli.answer("create", { kind: "late" });
  assert.equal((await create()).status, 404);
  assert.deepEqual(
    cli.schedules().map((s) => s.id),
    ["a0000001"],
  );
  await stop();
  assert.deepEqual(
    callsOf(cli, "delete").map((c) => c.argv[2]),
    ["a0000001"],
  );
  assert.deepEqual(cli.schedules(), []);
  assert.deepEqual(pending(host), []);
  assert.ok(host.logs.some((l) => l.includes(`at stop, project ${ALPHA.projectId}: pending clean-up: a0000001 deleted`)));
});

test("blocker: the look at stop ends within its time even when Paseo's CLI never answers; the clean-up stays pending", async (t) => {
  const { host, create, cli, stop } = await ready(t, {}, { limits: { cliMs: 30_000, stopMs: 300 } });
  cli.answer("create", { kind: "exit", code: 1 });
  assert.equal((await create()).status, 404);
  cli.answer("ls", { kind: "hang" });
  const started = Date.now();
  await stop();
  assert.ok(Date.now() - started < 1500, `stop took ${Date.now() - started} ms`);
  assert.equal(pending(host).length, 1);
});

test("a pending clean-up keeps no prompt: only what recognises the schedule, in a 0600 file of the private folder", async (t) => {
  const { host, create, cli } = await ready(t, {}, { limits: { cliMs: CLI_MS } });
  cli.answer("create", { kind: "hang" });
  assert.equal((await create()).status, 404);
  assert.ok(!readFileSync(pendingFile(host), "utf8").includes(VALID.prompt), "the prompt is not kept");
  assert.equal(statSync(pendingFile(host)).mode & 0o777, 0o600);
  const [entry] = pending(host);
  const mark = markIn(creates(cli)[0]!.argv);
  assert.deepEqual(
    { ...entry, id: undefined, promptMac: undefined },
    {
      id: undefined,
      projectId: ALPHA.projectId,
      mark,
      name: `Switchboard: Daily build check #${mark}`,
      cron: "0 9 * * *",
      timeZone: null,
      provider: "claude/sonnet",
      mode: "default",
      root: ALPHA.rootPath,
      promptMac: undefined,
      from: NOW,
      // The create's own time limit, and one more for Paseo to finish a create the CLI gave up on.
      dueAt: new Date(Date.parse(NOW) + 2 * CLI_MS).toISOString(),
      expiresAt: "2026-12-12T10:00:00.000Z",
    },
  );
});

// --- The entry is written before the create (#83) -------------------------------------------------

test("a successful create leaves no pending clean-up: written before the create, removed once the schedule is recorded", async (t) => {
  const { host, create } = await ready(t);
  assert.equal((await create()).status, 202);
  assert.ok(existsSync(pendingFile(host)), "the list was written");
  assert.deepEqual(pending(host), []);
  assert.deepEqual(recordedIds(host), ["a0000001"]);
  assert.deepEqual(
    host.logs.filter((l) => l.includes("request from agent")).map((l) => l.slice(l.indexOf("bytes: "))),
    ["bytes: 202; push sent"],
  );
});

test("fail closed: when the pending clean-up cannot be written, the request is refused and no create is called; nothing holds a place", async (t) => {
  const { host, create, cli, port } = await ready(t, { agentSchedules: alphaWith({ cap: 1 }) });
  // A folder where the list belongs: the atomic write cannot replace it.
  mkdirSync(pendingFile(host));
  const answer = await create();
  assert.equal(answer.status, 404);
  assert.equal(answer.body, (await identityRefusal(port)).body);
  assert.deepEqual(cli.calls(), [], "no CLI call");
  const line = host.logs.find((l) => l.includes("request from agent agent-1"));
  assert.ok(line?.includes(": 404 (record-failed); pending clean-up not written, error (EISDIR); paseo schedule create not called"), `log line: ${line}`);
  // The entry that could not be written is not kept in memory either: there was no create to stand for.
  rmdirSync(pendingFile(host));
  assert.equal((await create()).status, 202);
  assert.deepEqual(pending(host), []);
});

test("a create that could not be started leaves no pending clean-up", async (t) => {
  const host = createHost();
  const empty = join(host.dir, "empty-bin");
  mkdirSync(empty);
  const { create } = await ready(t, { agentSchedules: alphaWith({ cap: 1 }) }, { env: { PASEO_HOME: host.dir, PATH: empty } }, host);
  assert.equal((await create()).status, 404);
  assert.deepEqual(pending(host), []);
  // No place held: the next request fails at the create again, not at the cap.
  assert.equal((await create()).status, 404);
  assert.ok(host.logs.every((l) => !l.includes("over-cap")));
});

test("a created schedule that could not be recorded keeps its pending clean-up only while it could not be deleted again", async (t) => {
  for (const deleted of [true, false]) {
    await t.test(deleted ? "deleted again" : "not deleted", async (t) => {
      const { host, create, cli } = await ready(t);
      mkdirSync(recordFile(host));
      if (!deleted) cli.answer("delete", { kind: "exit", code: 1 });
      assert.equal((await create()).status, 404);
      assert.deepEqual(
        pending(host).map((e) => e.mark),
        deleted ? [] : [markIn(creates(cli)[0]!.argv)],
      );
    });
  }
});

test("a created schedule that could be neither recorded nor deleted is deleted by its pending clean-up after a restart", async (t) => {
  const first = await ready(t, { agentSchedules: alphaWith({ cap: 1 }) });
  mkdirSync(recordFile(first.host));
  first.cli.answer("delete", { kind: "exit", code: 1 });
  assert.equal((await first.create()).status, 404);
  await first.stop();
  first.host.restoreConsole();
  assert.deepEqual(
    first.cli.schedules().map((s) => s.id),
    ["a0000001"],
  );
  rmdirSync(recordFile(first.host));

  const host = createHost();
  mkdirSync(dataDir(host), { recursive: true });
  for (const file of ["secret", "installation-id"]) copyFileSync(join(dataDir(first.host), file), join(dataDir(host), file));
  const again = await ready(t, { agentSchedules: alphaWith({ cap: 1 }) }, { env: first.env }, host);
  // Still in Paseo and not deletable: it holds the project's one place.
  assert.equal((await again.create({ ...VALID, cron: "0 18 * * *" })).status, 429);
  first.cli.answer("delete", { kind: "paseo" });
  assert.equal((await again.create({ ...VALID, cron: "0 18 * * *" })).status, 202);
  assert.deepEqual(
    first.cli.schedules().map((s) => s.id),
    ["a0000002"],
  );
  assert.deepEqual(pending(first.host), []);
});

// --- The mark (#85) -------------------------------------------------------------------------------

test("every create carries a random value of its own at the end of the schedule's name", async (t) => {
  const { create, cli } = await ready(t);
  assert.equal((await create()).status, 202);
  assert.equal((await create()).status, 202);
  const [first, second] = creates(cli).map((c) => c.argv);
  assert.match(nameIn(first!), /^Switchboard: Daily build check #[0-9a-f]{16}$/);
  assert.match(nameIn(second!), /^Switchboard: Daily build check #[0-9a-f]{16}$/);
  assert.notEqual(markIn(first!), markIn(second!));
  // Paseo keeps the name as passed.
  assert.deepEqual(
    cli.schedules().map((s) => s.name),
    [nameIn(first!), nameIn(second!)],
  );
});

test("the value of a failed create is kept in its pending clean-up and appears in no answer and no log line", async (t) => {
  const { host, create, list, cli, port } = await ready(t, {}, { limits: { cliMs: CLI_MS } });
  cli.answer("create", { kind: "hang" });
  const failed = await create();
  assert.equal(failed.status, 404);
  assert.equal(failed.body, (await identityRefusal(port)).body);
  const mark = markIn(creates(cli)[0]!.argv);
  assert.deepEqual(
    pending(host).map((e) => e.mark),
    [mark],
  );
  const listed = await list();
  assert.equal(listed.status, 200);
  for (const answer of [failed, listed]) assert.ok(!answer.body.includes(mark), "the answer does not hold the value");
  assert.ok(
    host.logs.every((l) => !l.includes(mark)),
    "no log line holds the value",
  );
});

test("blocker: a schedule that carries a pending clean-up's mark but is not what its request sent is never deleted, and keeps the entry and its place", async (t) => {
  const { host, create, list, cli, time } = await ready(t, { agentSchedules: alphaWith({ cap: 1 }) }, { limits: { cliMs: CLI_MS } });
  cli.answer("create", { kind: "hang" });
  assert.equal((await create()).status, 404);
  const same = {
    name: nameIn(creates(cli)[0]!.argv),
    cadence: "cron:0 9 * * *",
    target: "new-agent:claude/sonnet",
    prompt: VALID.prompt,
    cwd: ALPHA.rootPath,
    mode: "default",
    createdAt: NOW,
  };
  cli.add({ ...same, id: "0b000001", cwd: BETA.rootPath });
  cli.add({ ...same, id: "0b000002", createdAt: "2026-12-05T09:59:59.000Z" });
  cli.add({ ...same, id: "0b000003", prompt: "Another prompt" });
  cli.add({ ...same, id: "0b000004", mode: "bypassPermissions" });
  cli.add({ ...same, id: "0b000005", target: "new-agent:claude/opus" });
  time.advance(2 * CLI_MS + 1000);
  assert.equal((await list()).status, 200);
  assert.deepEqual(
    callsOf(cli, "inspect").map((c) => c.argv[2]),
    ["0b000001", "0b000002", "0b000003", "0b000004", "0b000005"],
  );
  assert.deepEqual(callsOf(cli, "delete"), []);
  assert.equal(cli.schedules().length, 5);
  assert.equal(pending(host).length, 1);
  const line = host.logs.filter((l) => l.includes("request from agent agent-1")).at(-1);
  assert.ok(
    line?.includes(
      "pending clean-up: 0 cleared, 0 dropped, 1 kept; 0b000001, 0b000002, 0b000003, 0b000004, 0b000005 with a request's mark but not as it was sent, not deleted",
    ),
    `log line: ${line}`,
  );
  cli.answer("create", { kind: "paseo" });
  assert.equal((await create({ ...VALID, cron: "0 18 * * *" })).status, 429);
});

// --- Candidates beyond the look's limit (#84) -----------------------------------------------------

test("candidates beyond the five a look inspects count as unchecked: the entry stays until a later look has been through them", async (t) => {
  const { host, create, list, cli, time } = await ready(t, {}, { limits: { cliMs: CLI_MS } });
  cli.answer("create", { kind: "hang" });
  assert.equal((await create()).status, 404);
  // Six schedules that are what the request sent, mark included.
  for (let i = 1; i <= 6; i++) {
    cli.add({
      id: `0b00000${i}`,
      name: nameIn(creates(cli)[0]!.argv),
      cadence: "cron:0 9 * * *",
      target: "new-agent:claude/sonnet",
      prompt: VALID.prompt,
      cwd: ALPHA.rootPath,
      mode: "default",
      createdAt: NOW,
    });
  }
  time.advance(2 * CLI_MS + 1000);
  assert.equal((await list()).status, 200);
  assert.deepEqual(
    cli.schedules().map((s) => s.id),
    ["0b000006"],
  );
  assert.equal(pending(host).length, 1, "the sixth was never inspected");
  const line = host.logs.filter((l) => l.includes("request from agent agent-1")).at(-1);
  assert.ok(line?.includes("0 cleared, 0 dropped, 1 kept"), `log line: ${line}`);
  assert.equal((await list()).status, 200);
  assert.deepEqual(cli.schedules(), []);
  assert.deepEqual(pending(host), []);
});

// --- The prompt as Paseo stores it (#82) ----------------------------------------------------------

test("a prompt with whitespace at its ends: Paseo stores it trimmed, and the left-behind schedule is still recognised and deleted", async (t) => {
  const { host, create, cli } = await ready(t, {}, { limits: { cliMs: CLI_MS } });
  cli.answer("create", { kind: "created-then", then: "exit" });
  assert.equal((await create({ ...VALID, prompt: `\n \t${VALID.prompt} \r\n` })).status, 404);
  assert.equal(creates(cli)[0]!.argv.at(-1), `\n \t${VALID.prompt} \r\n`, "the prompt is passed as sent");
  assert.deepEqual(
    callsOf(cli, "delete").map((c) => c.argv[2]),
    ["a0000001"],
  );
  assert.deepEqual(cli.schedules(), []);
  assert.deepEqual(pending(host), []);
});

// --- Entries of a version before the mark ---------------------------------------------------------

test("a pending clean-up of an earlier version, without a mark, never deletes anything and counts toward the cap until it is dropped at its expiry", async (t) => {
  const host = createHost();
  mkdirSync(dataDir(host), { recursive: true, mode: 0o700 });
  const secret = "5b".repeat(32);
  writeFileSync(join(dataDir(host), "secret"), secret, { mode: 0o600 });
  // As the earlier version wrote it: every field of the request, the due time long past.
  const earlier = {
    id: "0123456789abcdef",
    projectId: ALPHA.projectId,
    name: "Switchboard: Daily build check",
    cron: "0 9 * * *",
    timeZone: null,
    provider: "claude/sonnet",
    mode: "default",
    root: ALPHA.rootPath,
    promptMac: createHmac("sha256", Buffer.from(secret, "hex")).update(`prompt:${VALID.prompt}`, "utf8").digest("hex"),
    from: "2026-12-05T09:00:00.000Z",
    dueAt: "2026-12-05T09:00:30.000Z",
    expiresAt: "2026-12-07T09:00:00.000Z",
  };
  writeFileSync(pendingFile(host), JSON.stringify([earlier]), { mode: 0o600 });
  const { create, list, cli, time } = await ready(t, { agentSchedules: alphaWith({ cap: 1 }) }, { limits: { cliMs: CLI_MS } }, host);
  // A schedule with every one of those fields: the one left behind then, or one the owner made since.
  cli.add({
    id: "0c000001",
    name: "Switchboard: Daily build check",
    cadence: "cron:0 9 * * *",
    target: "new-agent:claude/sonnet",
    prompt: VALID.prompt,
    cwd: ALPHA.rootPath,
    mode: "default",
    createdAt: "2026-12-05T09:00:10.000Z",
  });
  assert.equal((await list()).status, 200);
  assert.deepEqual(cli.calls(), [], "not looked for");
  assert.equal((await create()).status, 429);
  assert.deepEqual(creates(cli), []);
  assert.deepEqual(pending(host), [earlier]);
  // Until a minute after its expiry.
  time.advance(Date.parse(earlier.expiresAt) - Date.parse(NOW) + MINUTE - 1);
  assert.equal((await create()).status, 429);
  time.advance(2);
  assert.equal((await create()).status, 202);
  assert.deepEqual(pending(host), []);
  assert.deepEqual(callsOf(cli, "delete"), []);
  assert.deepEqual(
    cli.schedules().map((s) => s.id),
    ["0c000001", "a0000001"],
  );
  const line = host.logs.filter((l) => l.includes("request from agent agent-1")).at(-1);
  assert.ok(line?.includes("pending clean-up: 0 cleared, 1 dropped, 0 kept"), `log line: ${line}`);
});

test("a malformed pending clean-up list is refused, not overwritten: stage 2 stays off", async (t) => {
  const host = createHost();
  mkdirSync(dataDir(host), { recursive: true, mode: 0o700 });
  writeFileSync(pendingFile(host), '[{"id":"x"}]', { mode: 0o600 });
  start(t, { stage2Enabled: true, listenAddress: "127.0.0.1", listenPort: await freePort(), agentSchedules: ALPHA_ON }, {}, host);
  assert.ok(host.logs.some((l) => l.includes("the private folder cannot be used")));
  assert.equal(readFileSync(pendingFile(host), "utf8"), '[{"id":"x"}]');
});
