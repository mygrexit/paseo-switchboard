// Review reproduction (#85, recognised by resemblance; decision (d): Switchboard must never act on a
// schedule of the owner's as its own). Before #115, a pending clean-up recognised its schedule by name,
// cadence, target, prompt MAC, working directory, mode and creation time, and took a schedule the
// owner made later in the app with the same fields for the left-behind one and deleted it. Since
// #115 nothing is looked for after a failed create, and only a mark signed for the project makes a
// schedule an agent schedule: the owner's is never listed, counted, deleted or enabled for stage 1.
import { test } from "node:test";
import assert from "node:assert/strict";
import { archivedAgents, turnAfter } from "./runs";
import { ALPHA, MINUTE, VALID, addAlphaRun, alphaWith, callsOf, ready } from "./stage3";

const CLI_MS = 400;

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
    mode: VALID.mode,
    createdAt: "2026-12-05T10:02:00.000Z",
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
