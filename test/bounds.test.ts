// The limits the owner sets, at the bounds the settings schema gives them (CODING_STANDARDS "Bounds",
// tickets #103 and #110): at each bound the limit holds; one past it, the settings document is
// invalid (the rate limit) or the project's stage-3 rules do not parse and count as off (cap, minimum
// interval, maximum expiry, GLOSSARY "Stage-3 rules"), and the plugin fails closed. The rate limit at
// 1 and at 1000 is tested in `misuse.test.ts`, `review-rate-limit-max.test.ts` and
// `schedules.test.ts`; the cap at 1 in `schedules.test.ts` ("the cap is the project's own setting").
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { inProcessPaseo } from "./fake-paseo";
import { createHost, type Host } from "./harness";
import { addRun, archivedAgents, turnAfter } from "./runs";
import { NOW, listening } from "./stage2";
import { VALID, alphaWith, ready, refusedWithoutCli } from "./stage3";

/** The log line of agent-1's last request and its reason word, if any. */
function lastDecision(host: Host) {
  const line = host.logs.filter((l) => l.includes("request from agent agent-1")).at(-1) ?? "";
  return { reason: /: \d{3} \(([a-z0-9-]+)\)/.exec(line)?.[1] ?? null, line };
}

/** The answer to a request of agent-1 with the reason word of its log line. */
async function decided(host: Host, answer: Promise<{ status: number; body: string }>) {
  const { status } = await answer;
  return { status, ...lastDecision(host) };
}

/** Stage 3 for Alpha with `rules`; at a cap of 20, the in-process fake `paseo` keeps 21 requests fast. */
async function readyWith(t: TestContext, rules: Record<string, unknown>, inProcess = false) {
  const host = createHost();
  if (inProcess) {
    const paseo = inProcessPaseo({ now: () => NOW, begin: async () => undefined });
    t.after(paseo.install());
    return { ...(await ready(t, { agentSchedules: alphaWith(rules) }, {}, host)), paseo };
  }
  return { ...(await ready(t, { agentSchedules: alphaWith(rules) }, {}, host)), paseo: null };
}

// --- Rate limit per hour: 1 to 1000 ----------------------------------------------------------------

test("a rate limit one past its bounds, 0 or 1001, makes the settings document invalid: nothing listens and stage 1 archives nothing", async (t) => {
  for (const rateLimitPerHour of [0, 1001]) {
    await t.test(String(rateLimitPerHour), async (t) => {
      const { host, port, settle, create, cli } = await ready(t, { schedules: [{ scheduleId: "sched-1", push: true }] });
      assert.equal(await listening(port), true, "listening on the valid document");
      await settle({ rateLimitPerHour });
      assert.equal(await listening(port), false, "the listener is closed");
      await assert.rejects(create());
      assert.deepEqual(cli.calls(), []);
      const run = addRun(host, { says: "silent" });
      await host.fire("agent.turn.after", turnAfter(run));
      assert.deepEqual(archivedAgents(host), [], "a silent run of an enabled schedule is left alone");
    });
  }
});

// --- Cap: 1 to 20 ---------------------------------------------------------------------------------

test("at the highest cap, 20, the project's 20th agent schedule is created and the 21st gets 429 without a create call", async (t) => {
  const { host, create, paseo } = await readyWith(t, { cap: 20 }, true);
  for (let i = 1; i <= 20; i++) assert.equal((await create()).status, 202, `schedule ${i}`);
  const over = await decided(host, create());
  assert.equal(over.status, 429, over.line);
  assert.equal(over.reason, "over-cap", over.line);
  assert.equal(paseo!.calls.filter((c) => c.argv[1] === "create").length, 20);
});

test("a cap one past its bounds, 0 or 21, does not parse: the project's stage 3 is off, 404 and no CLI call", async (t) => {
  for (const cap of [0, 21]) {
    await t.test(String(cap), async (t) => {
      const { host, create, cli, port } = await readyWith(t, { cap });
      await refusedWithoutCli(cli, await create(), 404, `cap ${cap}`, port);
      assert.equal(lastDecision(host).reason, "stage3-off", lastDecision(host).line);
    });
  }
});

// --- Minimum interval: 5 to 10080 minutes -----------------------------------------------------------

test("at the lowest minimum interval, 5 minutes, runs 5 minutes apart are accepted and runs 4 minutes apart refused", async (t) => {
  const { host, create, cli } = await readyWith(t, { minIntervalMinutes: 5 });
  const close = await decided(host, create({ ...VALID, cron: "*/4 * * * *" }));
  assert.equal(close.status, 404, close.line);
  assert.equal(close.reason, "interval-too-short", close.line);
  const apart = await decided(host, create({ ...VALID, cron: "*/5 * * * *" }));
  assert.equal(apart.status, 202, apart.line);
  assert.equal(cli.calls().filter((c) => c.argv[1] === "create").length, 1);
});

test("at the highest minimum interval, 10080 minutes (7 days), weekly runs are accepted and runs 3 and 4 days apart refused", async (t) => {
  const { host, create, cli } = await readyWith(t, { minIntervalMinutes: 10080 });
  const close = await decided(host, create({ ...VALID, cron: "0 9 * * 1,4", expiresIn: "30d" }));
  assert.equal(close.status, 404, close.line);
  assert.equal(close.reason, "interval-too-short", close.line);
  const weekly = await decided(host, create({ ...VALID, cron: "0 9 * * 1", expiresIn: "30d" }));
  assert.equal(weekly.status, 202, weekly.line);
  assert.equal(cli.calls().filter((c) => c.argv[1] === "create").length, 1);
});

test("a minimum interval one past its bounds, 4 or 10081 minutes, does not parse: the project's stage 3 is off, 404 and no CLI call", async (t) => {
  for (const minIntervalMinutes of [4, 10081]) {
    await t.test(String(minIntervalMinutes), async (t) => {
      const { host, create, cli, port } = await readyWith(t, { minIntervalMinutes });
      await refusedWithoutCli(cli, await create({ ...VALID, cron: "0 9 * * 1", expiresIn: "30d" }), 404, `interval ${minIntervalMinutes}`, port);
      assert.equal(lastDecision(host).reason, "stage3-off", lastDecision(host).line);
    });
  }
});

// --- Maximum expiry: 1 to 90 days -----------------------------------------------------------------

test("at the lowest maximum expiry, 1 day, an expiry of 1 day is accepted and one of a day and a second refused", async (t) => {
  const { host, create, cli } = await readyWith(t, { maxExpiryDays: 1 });
  const over = await decided(host, create({ ...VALID, expiresIn: "86401" }));
  assert.equal(over.status, 404, over.line);
  assert.equal(over.reason, "expiry-too-long", over.line);
  const at = await decided(host, create({ ...VALID, expiresIn: "1d" }));
  assert.equal(at.status, 202, at.line);
  assert.equal(cli.calls().filter((c) => c.argv[1] === "create").length, 1);
});

test("at the highest maximum expiry, 90 days, an expiry of 90 days is accepted and one of 90 days and a second refused", async (t) => {
  const { host, create, cli } = await readyWith(t, { maxExpiryDays: 90 });
  const over = await decided(host, create({ ...VALID, expiresIn: "90d1s" }));
  assert.equal(over.status, 404, over.line);
  assert.equal(over.reason, "expiry-too-long", over.line);
  const at = await decided(host, create({ ...VALID, expiresIn: "90d" }));
  assert.equal(at.status, 202, at.line);
  assert.equal(cli.calls().filter((c) => c.argv[1] === "create").length, 1);
});

test("a maximum expiry one past its bounds, 0 or 91 days, does not parse: the project's stage 3 is off, 404 and no CLI call", async (t) => {
  for (const maxExpiryDays of [0, 91]) {
    await t.test(String(maxExpiryDays), async (t) => {
      const { host, create, cli, port } = await readyWith(t, { maxExpiryDays });
      await refusedWithoutCli(cli, await create({ ...VALID, expiresIn: "1d" }), 404, `expiry ${maxExpiryDays}`, port);
      assert.equal(lastDecision(host).reason, "stage3-off", lastDecision(host).line);
    });
  }
});
