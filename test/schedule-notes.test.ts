// Notes on enabled schedules (issue #56): the settings page notes each schedule ID of the owner's
// `schedules` list that `paseo schedule ls --json` was read and does not list. One `ls` per read,
// within the RPC's one time limit, and no other CLI call; when `ls` fails, the list counts as not
// read and no ID is noted. The answer carries schedule IDs and whether the list was read, nothing else.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PluginDeps } from "../server/plugin";
import { installFakePaseo } from "./fake-paseo";
import { createHost } from "./harness";
import { dataDir, start } from "./stage2";
import { VALID, ready, recordedIds } from "./stage3";

const RPC = "switchboard.schedule-notes";

const A = "0a1b2c3d";
const B = "0b2c3d4e";

const enabling = (...ids: string[]) => ({ schedules: ids.map((scheduleId) => ({ scheduleId, push: true })) });

/** The plugin with the fake `paseo` first on its PATH and `settings` stored. */
async function begin(t: TestContext, settings: unknown, deps: PluginDeps = {}, host = createHost()) {
  const cli = installFakePaseo(host.dir);
  start(t, settings, { env: { PASEO_HOME: host.dir, PATH: cli.path }, ...deps }, host);
  await host.setSettings(settings);
  return { host, cli };
}

test("an enabled schedule Paseo does not list is noted; one it lists is not", async (t) => {
  const { host, cli } = await begin(t, enabling(A, B));
  cli.add({ id: A });
  assert.deepEqual(await host.rpc(RPC, {}), { listed: true, unlisted: [B] });
});

test("an enabled ID that does not have the form of a schedule ID is noted", async (t) => {
  const odd = "Daily build check";
  const { host, cli } = await begin(t, enabling(A, odd));
  cli.add({ id: A });
  assert.deepEqual(await host.rpc(RPC, {}), { listed: true, unlisted: [odd] });
});

test("each read makes exactly one CLI call, `paseo schedule ls --json`", async (t) => {
  const { host, cli } = await begin(t, enabling(A, B));
  cli.add({ id: A });
  await host.rpc(RPC, {});
  assert.deepEqual(
    cli.calls().map((c) => c.argv),
    [["schedule", "ls", "--json"]],
  );
  await host.rpc(RPC, {});
  assert.equal(cli.calls().length, 2, "one more call for the next read");
});

for (const [what, answer] of [
  ["exits with an error", { kind: "exit", code: 1, stderr: JSON.stringify({ error: { code: "DAEMON_UNAVAILABLE", message: "x" } }) }],
  ["runs over its time limit", { kind: "hang" }],
  ["prints no JSON", { kind: "exit", code: 0, stdout: "A0000001  Daily  active\n" }],
  ["prints JSON that is not a list", { kind: "exit", code: 0, stdout: JSON.stringify({ schedules: [] }) }],
] as const) {
  test(`when \`ls\` ${what}, the list counts as not read and no ID is noted`, async (t) => {
    const { host, cli } = await begin(t, enabling(A, B), { limits: { cliMs: 60_000, rpcMs: 300 } });
    cli.add({ id: A });
    cli.answer("ls", answer);
    const started = Date.now();
    assert.deepEqual(await host.rpc(RPC, {}), { listed: false, unlisted: [] });
    assert.ok(Date.now() - started < 5000, "the RPC's own time limit applies");
    assert.equal(cli.calls().length, 1);
    assert.ok(
      host.logs.some((l) => l.includes(`${RPC} failed: paseo schedule ls`)),
      `the failure is logged: ${JSON.stringify(host.logs)}`,
    );
  });
}

test("with the private folder refused, the check still works", async (t) => {
  const host = createHost();
  mkdirSync(join(host.dir, "plugin-data"), { recursive: true, mode: 0o700 });
  writeFileSync(dataDir(host), "not a folder");
  const { cli } = await begin(t, enabling(A, B), {}, host);
  cli.add({ id: A });
  assert.deepEqual(await host.rpc(RPC, {}), { listed: true, unlisted: [B] });
});

test("the answer carries schedule IDs only, nothing else of Paseo's list", async (t) => {
  const { host, cli } = await begin(t, enabling(A, B));
  const row = cli.add({ id: A, name: "Owner's daily check", cadence: "cron:0 9 * * * (Europe/Berlin)", status: "paused" });
  const answer = await host.rpc(RPC, {});
  assert.deepEqual(Object.keys(answer).sort(), ["listed", "unlisted"]);
  const text = JSON.stringify(answer);
  for (const field of [A, row.name!, row.cadence, row.target, row.prompt, row.nextRunAt!, "paused"]) {
    assert.ok(!text.includes(field), `${field} in ${text}`);
  }
});

test("recorded agent schedules are unaffected: not noted unless the owner lists them, and not dropped", async (t) => {
  const { host, cli, create, settle } = await ready(t);
  assert.equal((await create()).status, 202);
  assert.equal((await create({ ...VALID, cron: "0 18 * * *" })).status, 202);
  // a0000001 is gone from Paseo; a0000002 the owner lists with push off, and Paseo still lists it.
  cli.remove("a0000001");
  cli.add({ id: A });
  await settle({ schedules: [{ scheduleId: A, push: true }, { scheduleId: "a0000002", push: false }] });
  assert.deepEqual(await host.rpc(RPC, {}), { listed: true, unlisted: [] });
  assert.deepEqual(recordedIds(host), ["a0000001", "a0000002"], "this read drops no recorded entry");
});

test("with no schedule enabled, nothing is noted and no CLI call is made", async (t) => {
  const { host, cli } = await begin(t, enabling("", "  "));
  assert.deepEqual(await host.rpc(RPC, {}), { listed: true, unlisted: [] });
  assert.deepEqual(cli.calls(), []);
});

test("when the settings cannot be read in time, the RPC says so and makes no CLI call", async (t) => {
  const { host, cli } = await begin(t, enabling(A, B), { limits: { paseoCallMs: 40 } });
  host.hang.settingsRead = true;
  await assert.rejects(host.rpc(RPC, {}), (error: Error) => error.message === "The settings could not be read; see the plugin log");
  assert.deepEqual(cli.calls(), []);
});

test("a slow settings read and an `ls` that never answers together stay within the RPC's one time limit", async (t) => {
  // The settings read answers just inside the limit for one Paseo call, then `ls` never answers: the
  // RPC still answers within its own limit (below Paseo's 30 s per plugin request), not the sum of both.
  const RPC_MS = 1_200;
  const { host, cli } = await begin(t, enabling(A, B), { limits: { paseoCallMs: 1_000, rpcMs: RPC_MS, cliMs: 60_000 } });
  cli.answer("ls", { kind: "hang" });
  host.hang.settingsRead = true;
  const release = setTimeout(() => host.releaseSettingsReads(), 900);
  t.after(() => clearTimeout(release));
  const started = Date.now();
  assert.deepEqual(await host.rpc(RPC, {}), { listed: false, unlisted: [] });
  const took = Date.now() - started;
  assert.ok(took < RPC_MS + 300, `answered after ${took} ms`);
  assert.equal(cli.calls().length, 1, "the `ls` was started and given up on");
});
