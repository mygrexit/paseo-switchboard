// Review reproduction (Codex, unproven there; decision (d): the clean-up of left-behind schedules must
// never delete a schedule of the owner's). A pending clean-up recognises its schedule by name, cadence,
// target, prompt MAC, working directory, mode and a creation time no earlier than the request; there
// is no upper bound and nothing only Switchboard's create carries. A schedule the owner makes later in
// the app with the same fields, for example by hand after the agent reported its failed request, is
// taken for the left-behind one and deleted.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ALPHA, MINUTE, VALID, callsOf, ready } from "./stage3";

const CLI_MS = 400;

test("a schedule the owner makes after a failed create, with the same fields, is never deleted by its clean-up", async (t) => {
  const { create, list, cli, time } = await ready(t, {}, { limits: { cliMs: CLI_MS } });
  // Paseo refuses the create and makes nothing; the failure still leaves a pending clean-up.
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

  // Alpha's next stage-3 request looks for the left-behind schedule first.
  time.advance(MINUTE);
  assert.equal((await list()).status, 200);
  assert.deepEqual(
    callsOf(cli, "delete").map((c) => c.argv[2]),
    [],
    "the clean-up deleted a schedule Switchboard never made",
  );
  assert.deepEqual(
    cli.schedules().map((s) => s.id),
    ["0c000001"],
  );
});
