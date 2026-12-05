// Review reproduction: Paseo's CLI trims the prompt before it stores a schedule
// (packages/cli/src/commands/schedule/shared.ts, parseScheduleCreateInput: `options.prompt.trim()`;
// the daemon's normalizePrompt trims again). The fake keeps the stored prompt as Paseo would.
import { test } from "node:test";
import assert from "node:assert/strict";
import { VALID, alphaWith, ready } from "./stage3";

const CLI_MS = 400;

test("a left-behind schedule whose prompt ended in a line feed is found and deleted; the cap holds", async (t) => {
  const { create, cli, time } = await ready(t, { agentSchedules: alphaWith({ cap: 1 }) }, { limits: { cliMs: CLI_MS } });
  cli.answer("create", { kind: "late" });
  assert.equal((await create({ ...VALID, prompt: `${VALID.prompt}\n` })).status, 404);
  // Paseo made it after the CLI gave up, with the prompt trimmed as its CLI does.
  cli.change("a0000001", { prompt: VALID.prompt });
  assert.deepEqual(cli.schedules().map((s) => s.id), ["a0000001"]);

  cli.answer("create", { kind: "paseo" });
  time.advance(CLI_MS + 1000);
  const second = await create({ ...VALID, cron: "0 18 * * *" });
  // With cap 1, Alpha may hold one agent schedule: either the left-behind one was deleted, or the
  // second request was refused at the cap.
  const alive = cli.schedules().map((s) => s.id);
  assert.ok(!(second.status === 202 && alive.includes("a0000001")), `cap 1 exceeded: status ${second.status}, Paseo holds ${alive.join(", ")}`);
});
