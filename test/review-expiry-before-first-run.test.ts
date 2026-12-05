// Review reproduction (#88): a schedule must have a run after the request and before the earliest
// moment it can expire, the request time plus the requested expiry (GLOSSARY "Minimum interval").
// The CLI's time limit widens only the window of the minimum interval, because Paseo may expire the
// schedule that much later; a run in that extra time is not a first run, and a request whose only
// run in reach lies there is refused as never running.
import { test } from "node:test";
import assert from "node:assert/strict";
import { VALID, creates, ready } from "./stage3";

test("a schedule whose only run in reach lies after its expiry is refused as never running", async (t) => {
  const { create, cli, time, host } = await ready(t, {}, { limits: { cliMs: 20_000 } });
  // 10:00:45 UTC; the schedule expires at 10:00:50 (Paseo's clock may add up to 20 s); the first
  // matching minute is 10:01:00.
  time.advance(45_000);
  const answer = await create({ ...VALID, cron: "1 * * * *", expiresIn: "5s" });
  const line = host.logs.find((l) => l.includes("request from agent agent-1"));
  assert.equal(answer.status, 404, `log line: ${line}`);
  assert.equal(creates(cli).length, 0, "no CLI create");
});
