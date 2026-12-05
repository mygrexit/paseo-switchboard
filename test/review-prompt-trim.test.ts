// Review reproduction (#82, round trip): Paseo's CLI trims the prompt before it stores a schedule
// (packages/cli/src/commands/schedule/shared.ts, parseScheduleCreateInput: `options.prompt.trim()`;
// the daemon's normalizePrompt trims again), and a name at both ends. The fake keeps them as Paseo
// would. Since #115 nothing the plugin keeps is compared with the stored prompt: the schedule is
// recognised by the signed mark at the end of its name, which Paseo's trim leaves as it is.
import { test } from "node:test";
import assert from "node:assert/strict";
import { VALID, alphaWith, ready } from "./stage3";

const CLI_MS = 400;

test("a schedule Paseo made late from a prompt that ended in a line feed counts toward the cap; the cap holds", async (t) => {
  const { create, list, cli, time } = await ready(t, { agentSchedules: alphaWith({ cap: 1 }) }, { limits: { cliMs: CLI_MS } });
  cli.answer("create", { kind: "late" });
  assert.equal((await create({ ...VALID, name: ` ${VALID.name}\n`, prompt: `${VALID.prompt}\n` })).status, 404);
  cli.answer("create", { kind: "paseo" });
  assert.equal((await create({ ...VALID, cron: "0 18 * * *" })).status, 429, "counted in memory");
  // Paseo made it after the CLI gave up, with the prompt trimmed as its CLI does.
  assert.deepEqual(cli.schedules().map((s) => [s.id, s.prompt]), [["a0000001", VALID.prompt]]);

  time.advance(2 * CLI_MS + 1000);
  const second = await create({ ...VALID, cron: "0 19 * * *" });
  const alive = cli.schedules().map((s) => s.id);
  assert.ok(!(second.status === 202 && alive.includes("a0000001")), `cap 1 exceeded: status ${second.status}, Paseo holds ${alive.join(", ")}`);
  assert.deepEqual(JSON.parse((await list()).body).schedules.map((s: { id: string; name: string }) => [s.id, s.name]), [["a0000001", "Switchboard: Daily build check"]]);
});
