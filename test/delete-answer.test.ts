// A `paseo schedule delete` counts as done only when Paseo answers `{ status: "deleted" }`, for every
// delete the plugin makes (fail closed). `DELETE /schedules/<id>` and the settings screen's delete are
// in list-delete.test.ts ("no status"); here are the clean-up's own two: the delete of a left-behind
// schedule and the delete of a created schedule that could not be recorded. After any other answer the
// pending clean-up stays (GLOSSARY "Pending clean-up": "while one is still there (not inspected, not
// deleted, or different from the request) it stays") and keeps its place under the cap.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { ALPHA, VALID, alphaWith, creates, markIn, pending, ready, recordFile } from "./stage3";

const CLI_MS = 400;
/** Exit 0 and JSON, but not Paseo's `{ id, status: "deleted" }`; the fake deletes nothing. */
const NO_STATUS = { kind: "exit", code: 0, stdout: "{}" } as const;

test("a left-behind schedule whose delete answers without status deleted keeps its pending clean-up and its place under the cap", async (t) => {
  const { host, create, cli } = await ready(t, { agentSchedules: alphaWith({ cap: 1 }) }, { limits: { cliMs: CLI_MS } });
  cli.answer("create", { kind: "created-then", then: "exit" });
  cli.answer("delete", NO_STATUS);
  assert.equal((await create()).status, 404);
  assert.equal(cli.schedules().length, 1, "Paseo still holds the left-behind schedule");
  const kept = pending(host).map((e) => e.mark);
  cli.answer("create", { kind: "paseo" });
  const second = await create({ ...VALID, cron: "0 18 * * *" });
  const alpha = cli.schedules().filter((s) => s.cwd === ALPHA.rootPath).map((s) => s.id);
  assert.ok(!(second.status === 202 && alpha.length > 1), `cap 1 exceeded: status ${second.status}, Paseo holds ${alpha.join(", ")} for Alpha`);
  assert.deepEqual(kept, [markIn(creates(cli)[0]!.argv)], "the pending clean-up stays while its schedule is still there");
});

test("a created schedule that could not be recorded and whose delete answers without status deleted keeps its pending clean-up", async (t) => {
  const { host, create, cli } = await ready(t, {}, { limits: { cliMs: CLI_MS } });
  mkdirSync(recordFile(host));
  cli.answer("delete", NO_STATUS);
  assert.equal((await create()).status, 404);
  assert.equal(cli.schedules().length, 1, "Paseo still holds the unrecorded schedule");
  assert.deepEqual(
    pending(host).map((e) => e.mark),
    [markIn(creates(cli)[0]!.argv)],
    "the pending clean-up stays while its schedule is still there",
  );
  const line = host.logs.find((l) => l.includes("request from agent agent-1"));
  assert.ok(!line?.includes("deleted again"), `the log line says the schedule was deleted again: ${line}`);
});
