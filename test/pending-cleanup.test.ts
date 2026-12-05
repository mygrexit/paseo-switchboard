// A schedule Paseo makes after a failed `paseo schedule create`: ticket #43. The failed create leaves
// a pending clean-up for its project in the private folder; it is looked for again at the project's
// next stage-3 request, before that request's own work, and when the plugin stops. It counts toward
// the cap until a list read that began after its due time did not show it, or until it is dropped
// once the schedule it stands for would have expired. Real HTTP requests and the fake `paseo`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHost, type Host } from "./harness";
import { NOW, dataDir, freePort, start } from "./stage2";
import { ALPHA, ALPHA_ON, DAY, MINUTE, VALID, alphaWith, callsOf, creates, ready, recordedIds } from "./stage3";

/** The CLI time limit in these tests; a failed create's clean-up is due one limit after it failed. */
const CLI_MS = 400;

const pendingFile = (host: Host) => join(dataDir(host), "pending-cleanups.json");
/** The pending clean-ups in the private folder; none while the file does not exist. */
const pending = (host: Host): Array<Record<string, unknown>> => (existsSync(pendingFile(host)) ? JSON.parse(readFileSync(pendingFile(host), "utf8")) : []);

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
    name: "Switchboard: Daily build check",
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
  assert.deepEqual(
    { ...entry, id: undefined, promptMac: undefined },
    {
      id: undefined,
      projectId: ALPHA.projectId,
      name: "Switchboard: Daily build check",
      cron: "0 9 * * *",
      timeZone: null,
      provider: "claude/sonnet",
      mode: "default",
      root: ALPHA.rootPath,
      promptMac: undefined,
      from: NOW,
      dueAt: new Date(Date.parse(NOW) + CLI_MS).toISOString(),
      expiresAt: "2026-12-12T10:00:00.000Z",
    },
  );
});

test("when a pending clean-up cannot be kept, the failed request's log line says to check by hand", async (t) => {
  const { host, create, cli } = await ready(t, {}, { limits: { cliMs: CLI_MS } });
  // A folder where the list belongs: the atomic write cannot replace it.
  mkdirSync(pendingFile(host));
  cli.answer("create", { kind: "hang" });
  assert.equal((await create()).status, 404);
  const line = host.logs.find((l) => l.includes(": 404 (cli-failed)"));
  assert.ok(line?.includes("left behind: none found; not written, error (EISDIR)"), `log line: ${line}`);
  assert.ok(line?.includes("check `paseo schedule ls` by hand"), `log line: ${line}`);
});

test("regression: a pending clean-up that cannot be written still holds its place, so a retry cannot go over the cap", async (t) => {
  const { host, create, cli } = await ready(t, { agentSchedules: alphaWith({ cap: 1 }) }, { limits: { cliMs: CLI_MS } });
  // A folder where the list belongs: the atomic write cannot replace it.
  mkdirSync(pendingFile(host));
  cli.answer("create", { kind: "late" });
  assert.equal((await create()).status, 404);
  assert.deepEqual(
    cli.schedules().map((s) => s.id),
    ["a0000001"],
  );
  cli.answer("create", { kind: "paseo" });
  const from = cli.calls().length;
  assert.equal((await create({ ...VALID, cron: "0 18 * * *" })).status, 202);
  assert.deepEqual(callsSince(cli, from), ["ls", "inspect a0000001", "delete a0000001", "create"]);
  assert.deepEqual(
    cli.schedules().map((s) => s.id),
    ["a0000002"],
  );
  cli.answer("create", { kind: "paseo" });
  assert.equal((await create({ ...VALID, cron: "0 20 * * *" })).status, 429);
  assert.equal(cli.schedules().length, 1);
  const line = host.logs.find((l) => l.includes(": 404 (cli-failed)"));
  assert.ok(line?.includes("looked for again at the project's next schedule request, not after a restart"), `log line: ${line}`);
});

test("a malformed pending clean-up list is refused, not overwritten: stage 2 stays off", async (t) => {
  const host = createHost();
  mkdirSync(dataDir(host), { recursive: true, mode: 0o700 });
  writeFileSync(pendingFile(host), '[{"id":"x"}]', { mode: 0o600 });
  start(t, { stage2Enabled: true, listenAddress: "127.0.0.1", listenPort: await freePort(), agentSchedules: ALPHA_ON }, {}, host);
  assert.ok(host.logs.some((l) => l.includes("the private folder cannot be used")));
  assert.equal(readFileSync(pendingFile(host), "utf8"), '[{"id":"x"}]');
});
