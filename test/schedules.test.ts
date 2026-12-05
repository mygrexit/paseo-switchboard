// An agent creates a schedule in its own project: spec #1 "Stage 3: schedules created by agents",
// "Settings document" (`agentSchedules`) and "Testing Decisions"; ticket #9. Real HTTP requests to
// 127.0.0.1, and a fake `paseo` executable first on the PATH the plugin hands to its real `execFile`
// call. Codes, defaults, arguments and texts come from the spec.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PluginDeps } from "../server/plugin";
import { createHost, type FakeProject, type Host } from "./harness";
import { installFakePaseo, type FakePaseo } from "./fake-paseo";
import { addRun, archivedAgents, turnAfter } from "./runs";
import { NOW, TOKEN, addAgent, badgeOf, dataDir, freePort, send, start } from "./stage2";

const ALPHA: FakeProject = { projectId: "prj_aaaaaaaaaaaaaaaa", name: "Alpha", rootPath: "/projects/alpha" };
const BETA: FakeProject = { projectId: "prj_bbbbbbbbbbbbbbbb", name: "Beta", rootPath: "/projects/beta" };

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

const PROMPT = "Check the build and report what changed.";
/** A request the default rules accept. */
const VALID = {
  prompt: PROMPT,
  cron: "0 9 * * *",
  expiresIn: "7d",
  provider: "claude/sonnet",
  mode: "default",
  name: "Daily build check",
};
/** Stage 3 on for Alpha with the spec's defaults and one approved provider/mode pair. */
const ALPHA_ON = { [ALPHA.projectId]: { enabled: true, allowed: [{ provider: "claude/sonnet", mode: "default" }] } };

/** A clock the test moves by hand. */
function clock(start = NOW) {
  let ms = Date.parse(start);
  return {
    now: () => new Date(ms),
    advance(by: number) {
      ms += by;
    },
  };
}

/**
 * Stage 2 on and listening, a token set, agent-1 in Alpha and agent-2 in Beta, the fake `paseo` first
 * on the plugin's PATH and an agent ID in the plugin's environment, as when the daemon was started
 * from an agent. The rate limit is raised unless the test sets it.
 */
async function ready(t: TestContext, over: Record<string, unknown> = {}, deps: PluginDeps = {}, host: Host = createHost()) {
  const port = await freePort();
  const time = clock();
  const cli = installFakePaseo(host.dir);
  const settings = {
    stage2Enabled: true,
    listenAddress: "127.0.0.1",
    listenPort: port,
    rateLimitPerHour: 100,
    agentSchedules: ALPHA_ON,
    ...over,
  };
  const env = { PASEO_HOME: host.dir, PATH: cli.path, PASEO_AGENT_ID: "agent-daemon", LANG: "C.UTF-8" };
  const started = start(t, settings, { now: time.now, env, ...deps }, host);
  await host.setSettings(settings);
  await host.rpc("switchboard.token.set", { token: TOKEN });
  for (const project of [ALPHA, BETA]) host.projects.set(project.projectId, project);
  addAgent(host, "agent-1", { id: ALPHA.projectId, name: ALPHA.name });
  addAgent(host, "agent-2", { id: BETA.projectId, name: BETA.name });
  const headers = (agentId: string): Record<string, string> => ({
    "content-type": "application/json",
    authorization: `Bearer ${TOKEN}`,
    "x-switchboard-agent": agentId,
    "x-switchboard-badge": badgeOf(host, agentId),
  });
  /** POST /schedules as `agentId` (agent-1 in Alpha by default). */
  const create = (body: unknown = VALID, agentId = "agent-1") =>
    send(port, { path: "/schedules", headers: headers(agentId), body: typeof body === "string" ? body : JSON.stringify(body) });
  /** Replaces the whole settings document, keeping the listener where it is. */
  const settle = (next: Record<string, unknown>) => host.setSettings({ ...settings, ...next });
  return { ...started, port, time, cli, env, headers, create, settle };
}

/** The `schedule create` calls the fake `paseo` saw. */
const creates = (cli: FakePaseo) => cli.calls().filter((c) => c.argv[0] === "schedule" && c.argv[1] === "create");

/** The argument list the spec fixes for `body` in Alpha. */
function argsFor(body: Record<string, unknown>, expiresIn: string, name: string): string[] {
  return [
    "schedule",
    "create",
    "--cwd",
    ALPHA.rootPath,
    "--cron",
    String(body.cron),
    ...(body.timezone === undefined ? [] : ["--timezone", String(body.timezone)]),
    "--provider",
    String(body.provider),
    "--mode",
    String(body.mode),
    "--expires-in",
    expiresIn,
    "--no-archive-on-finish",
    "--name",
    name,
    "--json",
    "--",
    String(body.prompt),
  ];
}

test("an accepted schedule is created through `paseo schedule create` with the spec's fixed arguments and answers 202 { schedule }", async (t) => {
  const { create, cli } = await ready(t);
  const answer = await create();
  assert.equal(answer.status, 202);
  assert.deepEqual(JSON.parse(answer.body), { schedule: "a0000001" });
  const calls = creates(cli);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0]!.argv, argsFor(VALID, "604800s", "Switchboard: Daily build check"));
});

/** The 404 body every identity refusal gets, to compare refusals with. */
function identityRefusal(port: number) {
  return send(port, { path: "/schedules", headers: { authorization: "Bearer wrong-token" }, body: "{}" });
}

/** Asserts a refusal with `status` and no CLI call; a 404 must have the identity refusal's body. */
async function refusedWithoutCli(cli: FakePaseo, answer: { status: number; body: string }, status: number, what: string, port?: number) {
  assert.equal(answer.status, status, what);
  if (status === 404 && port !== undefined) assert.equal(answer.body, (await identityRefusal(port)).body, what);
  assert.deepEqual(cli.calls(), [], `${what}: no CLI call`);
}

const recordFile = (host: Host) => join(dataDir(host), "agent-schedules.json");
const recorded = (host: Host) => (existsSync(recordFile(host)) ? JSON.parse(readFileSync(recordFile(host), "utf8")) : []);
/** Alpha's rules with some values changed. */
const alphaWith = (over: Record<string, unknown>) => ({ [ALPHA.projectId]: { ...ALPHA_ON[ALPHA.projectId], ...over } });

// --- Settings -------------------------------------------------------------------------------------

test("settings: agentSchedules is empty by default, and a project's entry defaults to off, cap 3, 30 minutes, 30 days, nothing approved", async (t) => {
  const { host } = await ready(t);
  const schema = host.settingsDefinition().schema;
  assert.deepEqual(schema.parse({}).agentSchedules, {});
  assert.deepEqual(schema.parse({ agentSchedules: { [ALPHA.projectId]: {} } }).agentSchedules, {
    [ALPHA.projectId]: { enabled: false, cap: 3, minIntervalMinutes: 30, maxExpiryDays: 30, allowed: [] },
  });
});

test("settings: a project entry that does not parse counts as off and leaves the rest of the document valid", async (t) => {
  const { host } = await ready(t);
  const schema = host.settingsDefinition().schema;
  const parsed = schema.safeParse({
    stage2Enabled: true,
    agentSchedules: { [ALPHA.projectId]: { enabled: "yes", cap: 3 }, [BETA.projectId]: { enabled: true, cap: -1 } },
  });
  assert.ok(parsed.success);
  assert.equal(parsed.data.stage2Enabled, true);
  assert.equal(parsed.data.agentSchedules[ALPHA.projectId].enabled, false);
  assert.equal(parsed.data.agentSchedules[BETA.projectId].enabled, false);
});

// --- Preconditions --------------------------------------------------------------------------------

test("with the sender's project's stage-3 switch off, POST /schedules gets the identity refusal's 404 and Paseo's CLI is never called", async (t) => {
  const approved = [{ provider: "claude/sonnet", mode: "default" }];
  const cases: Record<string, unknown> = {
    "no agentSchedules": {},
    "Alpha switched off": { [ALPHA.projectId]: { enabled: false, allowed: approved } },
    "only Beta switched on": { [BETA.projectId]: { enabled: true, allowed: approved } },
    "Alpha's switch not exactly true": { [ALPHA.projectId]: { enabled: "true", allowed: approved } },
    "the switch under the project's name": { Alpha: { enabled: true, allowed: approved } },
  };
  for (const [what, agentSchedules] of Object.entries(cases)) {
    await t.test(what, async (t) => {
      const { create, cli, port } = await ready(t, { agentSchedules });
      await refusedWithoutCli(cli, await create(), 404, what, port);
      // Not even a body that is no JSON gets anything but the same 404.
      await refusedWithoutCli(cli, await create("{not json"), 404, `${what}, bad body`, port);
    });
  }
});

test("with stage 2 off nothing listens, so no schedule can be created", async (t) => {
  const { create, settle, cli } = await ready(t);
  await settle({ stage2Enabled: false });
  await assert.rejects(create());
  assert.deepEqual(cli.calls(), []);
});

test("POST /schedules passes the same identity checks as stage 2: wrong token, wrong badge, archived agent get 404 without a CLI call", async (t) => {
  const { host, port, headers, cli } = await ready(t);
  const body = JSON.stringify(VALID);
  const answers = [
    await send(port, { path: "/schedules", headers: { ...headers("agent-1"), authorization: "Bearer wrong-token" }, body }),
    await send(port, { path: "/schedules", headers: { ...headers("agent-1"), "x-switchboard-badge": badgeOf(host, "agent-2") }, body }),
    await send(port, { path: "/schedules", headers: { ...headers("agent-1"), "x-switchboard-agent": "agent-2" }, body }),
  ];
  host.agents.get("agent-1")!.archivedAt = "2026-12-05T09:00:00.000Z";
  answers.push(await send(port, { path: "/schedules", headers: headers("agent-1"), body }));
  for (const answer of answers) assert.equal(answer.status, 404);
  for (const answer of answers) assert.equal(answer.body, answers[0]!.body);
  assert.deepEqual(cli.calls(), []);
});

test("POST /schedules counts toward the sending project's rate limit: over it, 429 and no CLI call", async (t) => {
  const { create, cli } = await ready(t, { rateLimitPerHour: 2, agentSchedules: alphaWith({ cap: 5 }) });
  assert.equal((await create()).status, 202);
  assert.equal((await create({ ...VALID, cron: "0 18 * * *" })).status, 202);
  assert.equal((await create()).status, 429);
  assert.equal(creates(cli).length, 2);
});

test("a body that is no JSON object gets 400, and so does a prompt that is not a string", async (t) => {
  const { create, cli } = await ready(t);
  const { prompt: _prompt, ...withoutPrompt } = VALID;
  for (const body of ["{not json", "[]", '"text"', JSON.stringify({ ...VALID, prompt: 42 }), JSON.stringify(withoutPrompt)]) {
    await refusedWithoutCli(cli, await create(body), 400, body);
  }
});

test("an identified agent with stage 3 on gets 404 and no CLI call for any other method or path under /schedules", async (t) => {
  const { port, headers, cli } = await ready(t);
  const body = JSON.stringify(VALID);
  const requests: Array<{ method: string; path: string }> = [
    // Listing and deleting come with the next ticket; updating never does.
    { method: "GET", path: "/schedules" },
    { method: "PUT", path: "/schedules" },
    { method: "PATCH", path: "/schedules" },
    { method: "DELETE", path: "/schedules" },
    { method: "DELETE", path: "/schedules/a0000001" },
    { method: "PATCH", path: "/schedules/a0000001" },
    { method: "POST", path: "/schedules/" },
    { method: "POST", path: "/schedules?cwd=/etc" },
    { method: "POST", path: "/schedules/a0000001" },
  ];
  // Declared, because Node's client frames no body of a GET or DELETE by itself.
  const declared = { ...headers("agent-1"), "content-length": String(Buffer.byteLength(body)) };
  for (const { method, path } of requests) {
    await refusedWithoutCli(cli, await send(port, { method, path, headers: declared, body }), 404, `${method} ${path}`, port);
  }
});

// --- The sender's own project ---------------------------------------------------------------------

test("blocker: project and cwd come from the sender's placement; cwd and project fields in the body are ignored", async (t) => {
  const { host, create, cli } = await ready(t);
  const answer = await create({ ...VALID, cwd: "/etc", project: "Beta", projectId: BETA.projectId, projectRootPath: BETA.rootPath, to: "Beta" });
  assert.equal(answer.status, 202);
  const argv = creates(cli)[0]!.argv;
  assert.deepEqual(argv.slice(2, 4), ["--cwd", ALPHA.rootPath]);
  assert.ok(!argv.includes("/etc") && !argv.includes(BETA.rootPath));
  assert.equal(recorded(host)[0].projectId, ALPHA.projectId);
});

test("an agent in Beta creates its schedule in Beta's root, under Beta's switch only", async (t) => {
  const betaOn = { [BETA.projectId]: { enabled: true, allowed: [{ provider: "claude/sonnet", mode: "default" }] } };
  await t.test("Beta switched on", async (t) => {
    const { host, create, cli, port } = await ready(t, { agentSchedules: betaOn });
    assert.equal((await create(VALID, "agent-2")).status, 202);
    assert.deepEqual(creates(cli)[0]!.argv.slice(2, 4), ["--cwd", BETA.rootPath]);
    assert.equal(recorded(host)[0].projectId, BETA.projectId);
    assert.equal(recorded(host)[0].createdBy, "agent-2");
    // Alpha's agent gets nothing from Beta's switch.
    const answer = await create(VALID, "agent-1");
    assert.equal(answer.status, 404);
    assert.equal(answer.body, (await identityRefusal(port)).body);
    assert.equal(creates(cli).length, 1);
  });
  await t.test("only Alpha switched on", async (t) => {
    const { create, cli, port } = await ready(t);
    await refusedWithoutCli(cli, await create(VALID, "agent-2"), 404, "Beta under Alpha's switch", port);
  });
});

test("a sender whose project Paseo lists without an absolute root path gets 404 and no CLI call", async (t) => {
  const { host, create, cli, port } = await ready(t);
  host.projects.set(ALPHA.projectId, { ...ALPHA, rootPath: "" });
  await refusedWithoutCli(cli, await create(), 404, "no root path", port);
  host.projects.set(ALPHA.projectId, { ...ALPHA, rootPath: "relative/alpha" });
  await refusedWithoutCli(cli, await create(), 404, "a relative root path", port);
});

// --- Guard rails ----------------------------------------------------------------------------------

test("blocker: over the cap, the fourth agent schedule of a project gets 429 and no CLI call; another project keeps its own cap", async (t) => {
  const both = { ...ALPHA_ON, [BETA.projectId]: { enabled: true, allowed: [{ provider: "claude/sonnet", mode: "default" }] } };
  const { create, cli } = await ready(t, { agentSchedules: both });
  for (let i = 1; i <= 3; i++) assert.equal((await create()).status, 202, `schedule ${i}`);
  assert.equal((await create()).status, 429);
  assert.equal(creates(cli).length, 3);
  assert.equal((await create(VALID, "agent-2")).status, 202, "Beta's first");
});

test("the cap is the project's own setting", async (t) => {
  const { create } = await ready(t, { agentSchedules: alphaWith({ cap: 1 }) });
  assert.equal((await create()).status, 202);
  assert.equal((await create()).status, 429);
});

test("parallel requests cannot take more places than the cap", async (t) => {
  const { create, cli } = await ready(t);
  const answers = await Promise.all(Array.from({ length: 6 }, () => create()));
  assert.deepEqual(answers.map((a) => a.status).sort(), [202, 202, 202, 429, 429, 429]);
  assert.equal(creates(cli).length, 3);
});

test("an expired agent schedule no longer counts toward the cap", async (t) => {
  const { create, time } = await ready(t);
  for (let i = 1; i <= 3; i++) assert.equal((await create()).status, 202);
  time.advance(7 * DAY - MINUTE);
  assert.equal((await create()).status, 429, "not expired yet");
  time.advance(3 * MINUTE);
  assert.equal((await create()).status, 202, "all three expired");
});

test("blocker: any two runs up to the expiry closer than the minimum interval get 404 and no CLI call", async (t) => {
  const tooClose: Record<string, string> = {
    "every 15 minutes": "*/15 * * * *",
    "every minute": "* * * * *",
    "two runs ten minutes apart each day": "0,10 9 * * *",
    "two runs 29 minutes apart each day": "0,29 9 * * *",
    "the last minute of one hour and the first of the next": "0,59 8-9 * * *",
  };
  for (const [what, cron] of Object.entries(tooClose)) {
    await t.test(what, async (t) => {
      const { create, cli, port } = await ready(t);
      await refusedWithoutCli(cli, await create({ ...VALID, cron }), 404, what, port);
    });
  }
});

test("runs exactly the minimum apart, and sparser cadences, are accepted", async (t) => {
  for (const cron of ["*/30 * * * *", "0,30 9 * * *", "0 9 * * *", "0 9 * * 1-5", "15 */2 * * *", "0 9 1 * *"]) {
    await t.test(cron, async (t) => {
      const { create, cli } = await ready(t);
      assert.equal((await create({ ...VALID, cron, expiresIn: "30d" })).status, 202, cron);
      const argv = creates(cli)[0]!.argv;
      assert.equal(argv[argv.indexOf("--cron") + 1], cron);
    });
  }
});

test("the project's own minimum interval applies", async (t) => {
  const { create } = await ready(t, { agentSchedules: alphaWith({ minIntervalMinutes: 90 }) });
  assert.equal((await create({ ...VALID, cron: "0 9,10 * * *" })).status, 404, "60 minutes under a 90-minute minimum");
  assert.equal((await create({ ...VALID, cron: "0 9,11 * * *" })).status, 202, "120 minutes");
});

test("the runs are those of the schedule's time zone, including a wall-clock time repeated when summer time ends", async (t) => {
  // Europe/Berlin leaves summer time on 2026-10-25: 02:30 happens at 00:30 and at 01:30 UTC, an hour apart.
  const rules = { agentSchedules: alphaWith({ minIntervalMinutes: 90 }) };
  const daily = { ...VALID, cron: "30 2 * * *", expiresIn: "10d" };
  const cases: Array<[string, Record<string, unknown>, number]> = [
    ["Europe/Berlin across the end of summer time", { ...daily, timezone: "Europe/Berlin" }, 404],
    ["UTC, no time zone", daily, 202],
    ["Asia/Tokyo, no summer time", { ...daily, timezone: "Asia/Tokyo" }, 202],
    ["Asia/Kathmandu, offset 5:45", { ...daily, timezone: "Asia/Kathmandu" }, 202],
  ];
  for (const [what, body, status] of cases) {
    await t.test(what, async (t) => {
      const { create, cli } = await ready(t, rules, { now: () => new Date("2026-10-20T10:00:00.000Z") });
      assert.equal((await create(body)).status, status, what);
      if (status === 202) assert.deepEqual(creates(cli)[0]!.argv, argsFor(body, "864000s", "Switchboard: Daily build check"));
    });
  }
});

test("a cron expression or time zone the plugin cannot evaluate gets 404 and no CLI call", async (t) => {
  const crons: unknown[] = [
    "not a cron",
    "",
    "* * * *",
    "0 9 * * * *",
    "60 * * * *",
    "* 24 * * *",
    "0 9 0 * *",
    "0 9 * 13 *",
    "0 9 * * 7",
    "5/10 * * * *",
    "*/0 * * * *",
    "10-5 * * * *",
    "0 9 * * MON",
    "0 9 * JAN *",
    "@daily",
    "0 9 ? * *",
    "0 9 L * *",
    "-1 * * * *",
    "0 9 * * *; rm -rf /",
    "0\t9 * * *",
    42,
    null,
  ];
  const { create, cli, port } = await ready(t);
  for (const cron of crons) await refusedWithoutCli(cli, await create({ ...VALID, cron }), 404, JSON.stringify(cron), port);
  for (const timezone of ["Mars/Olympus", "-Europe/Berlin", "Europe/Berlin; id", "../../etc/passwd", "", 1]) {
    await refusedWithoutCli(cli, await create({ ...VALID, timezone }), 404, `time zone ${JSON.stringify(timezone)}`, port);
  }
});

test("a cron expression without a run before the expiry gets 404", async (t) => {
  const { create, cli, port } = await ready(t);
  await refusedWithoutCli(cli, await create({ ...VALID, cron: "0 0 30 2 *" }), 404, "30 February", port);
  await refusedWithoutCli(cli, await create({ ...VALID, cron: "0 9 1 1 *", expiresIn: "7d" }), 404, "1 January, seven days from 5 December", port);
});

test("blocker: a missing expiry, or one beyond the project's maximum, gets 404 and no CLI call", async (t) => {
  const { create, cli, port } = await ready(t);
  const { expiresIn: _drop, ...withoutExpiry } = VALID;
  await refusedWithoutCli(cli, await create(withoutExpiry), 404, "missing", port);
  for (const expiresIn of [null, "", "0", "0d", "0s", "31d", "30d1s", "721h", 7, "7 days", "-7d", "1y", "7D", " 7d", "2592001"]) {
    await refusedWithoutCli(cli, await create({ ...VALID, expiresIn }), 404, JSON.stringify(expiresIn), port);
  }
});

test("the CLI gets the expiry in seconds, in Paseo's duration grammar", async (t) => {
  const cases: Array<[string, string]> = [
    ["30d", "2592000s"],
    ["720h", "2592000s"],
    ["2h30m", "9000s"],
    ["86400", "86400s"],
    ["1d12h", "129600s"],
  ];
  const { create, cli } = await ready(t, { agentSchedules: alphaWith({ cap: 10 }) });
  for (const [expiresIn, seconds] of cases) {
    // Hourly, so that even the shortest expiry here has a run.
    assert.equal((await create({ ...VALID, cron: "0 * * * *", expiresIn })).status, 202, expiresIn);
    const argv = creates(cli).at(-1)!.argv;
    assert.equal(argv[argv.indexOf("--expires-in") + 1], seconds, expiresIn);
  }
});

test("the project's own maximum expiry applies", async (t) => {
  const { create } = await ready(t, { agentSchedules: alphaWith({ maxExpiryDays: 7 }) });
  assert.equal((await create({ ...VALID, expiresIn: "8d" })).status, 404);
  assert.equal((await create({ ...VALID, expiresIn: "7d" })).status, 202);
});

test("blocker: a provider/mode pair not on the project's approved list gets 404 and no CLI call; there is no default mode", async (t) => {
  const { create, cli, port } = await ready(t);
  const { mode: _mode, ...withoutMode } = VALID;
  const { provider: _provider, ...withoutProvider } = VALID;
  const cases: Record<string, unknown> = {
    "no mode": withoutMode,
    "no provider": withoutProvider,
    "a mode not approved": { ...VALID, mode: "bypassPermissions" },
    "a model not approved": { ...VALID, provider: "claude/opus" },
    "the provider without its model": { ...VALID, provider: "claude" },
    "the mode in another case": { ...VALID, mode: "Default" },
    "a trailing space": { ...VALID, provider: "claude/sonnet " },
    "a list": { ...VALID, provider: ["claude/sonnet"] },
    "another provider with the approved mode": { ...VALID, provider: "codex/gpt-5" },
  };
  for (const [what, body] of Object.entries(cases)) await refusedWithoutCli(cli, await create(body), 404, what, port);
});

test("an incomplete approved pair, or one approved only for another project, approves nothing", async (t) => {
  const cases: Array<[string, Record<string, unknown>, Record<string, unknown>]> = [
    ["approved without a model", alphaWith({ allowed: [{ provider: "claude", mode: "default" }] }), { ...VALID, provider: "claude" }],
    ["approved without a mode", alphaWith({ allowed: [{ provider: "claude/sonnet", mode: "" }] }), { ...VALID, mode: "" }],
    ["a mode that reads as an option", alphaWith({ allowed: [{ provider: "claude/sonnet", mode: "--yolo" }] }), { ...VALID, mode: "--yolo" }],
    [
      "approved for Beta",
      { ...alphaWith({ allowed: [] }), [BETA.projectId]: { enabled: true, allowed: [{ provider: "claude/sonnet", mode: "default" }] } },
      VALID,
    ],
  ];
  for (const [what, agentSchedules, body] of cases) {
    await t.test(what, async (t) => {
      const { create, cli, port } = await ready(t, { agentSchedules });
      await refusedWithoutCli(cli, await create(body), 404, what, port);
    });
  }
});

test("a prompt over 4096 UTF-8 bytes, an empty prompt, or one with a NUL byte gets 404 and no CLI call; 4096 bytes are accepted", async (t) => {
  const { create, cli, port } = await ready(t);
  const cases: Array<[string, string]> = [
    ["4097 bytes", `${"é".repeat(2048)}a`],
    ["empty", ""],
    ["blank", " \n\t "],
    ["a NUL byte", "Check the build\u0000 now"],
  ];
  for (const [what, prompt] of cases) await refusedWithoutCli(cli, await create({ ...VALID, prompt }), 404, what, port);
  assert.equal((await create({ ...VALID, prompt: "é".repeat(2048) })).status, 202, "4096 bytes");
  assert.equal(creates(cli)[0]!.argv.at(-1), "é".repeat(2048));
});

test("a name over 80 characters, or not a string, gets 404 and no CLI call; 80 characters are accepted", async (t) => {
  const { create, cli, port } = await ready(t);
  await refusedWithoutCli(cli, await create({ ...VALID, name: "n".repeat(81) }), 404, "81 characters", port);
  await refusedWithoutCli(cli, await create({ ...VALID, name: 42 }), 404, "a number", port);
  assert.equal((await create({ ...VALID, name: "n".repeat(80) })).status, 202);
  const argv = creates(cli)[0]!.argv;
  assert.equal(argv[argv.indexOf("--name") + 1], `Switchboard: ${"n".repeat(80)}`);
});

test("without a name the schedule is named after its cron expression, never after the prompt", async (t) => {
  const { create, cli } = await ready(t);
  const { name: _name, ...withoutName } = VALID;
  assert.equal((await create(withoutName)).status, 202);
  const argv = creates(cli)[0]!.argv;
  assert.equal(argv[argv.indexOf("--name") + 1], "Switchboard: 0 9 * * *");
});

test("a name with line breaks or control characters stays on one line", async (t) => {
  const { create, cli } = await ready(t);
  assert.equal((await create({ ...VALID, name: "Build\ncheck‮\u0007daily\r\n" })).status, 202);
  const argv = creates(cli)[0]!.argv;
  assert.equal(argv[argv.indexOf("--name") + 1], "Switchboard: Build check daily");
});

// --- The CLI call ---------------------------------------------------------------------------------

test("the CLI call: a time zone, when given, follows the cron expression", async (t) => {
  const { create, cli } = await ready(t);
  const body = { ...VALID, timezone: "Europe/Berlin" };
  assert.equal((await create(body)).status, 202);
  assert.deepEqual(creates(cli)[0]!.argv, argsFor(body, "604800s", "Switchboard: Daily build check"));
});

test("the CLI's environment is the plugin's own without PASEO_AGENT_ID", async (t) => {
  const { create, cli, env } = await ready(t);
  assert.equal((await create()).status, 202);
  const seen = creates(cli)[0]!.env;
  assert.equal(seen.PASEO_AGENT_ID, undefined);
  assert.equal(seen.PASEO_HOME, env.PASEO_HOME);
  assert.equal(seen.PATH, env.PATH);
});

test("blocker: a prompt starting with - or holding shell syntax arrives as exactly one argument, the last, after --, and nothing runs it", async (t) => {
  const host = createHost();
  const marker = join(host.dir, "pwned");
  const prompts = [
    "-rf /",
    "--cwd=/etc",
    "--",
    "--json",
    `$(touch ${marker})`,
    `\`touch ${marker}\`; touch ${marker} && echo | cat > ${marker}`,
    `'"; touch ${marker}; echo "'`,
    "line one\nline two\r\n--name evil",
    "*",
    "$HOME ${PATH} %PATH%",
  ];
  const { create, cli } = await ready(t, { agentSchedules: alphaWith({ cap: 20 }) }, {}, host);
  for (const prompt of prompts) {
    assert.equal((await create({ ...VALID, prompt })).status, 202, JSON.stringify(prompt));
    const argv = creates(cli).at(-1)!.argv;
    assert.deepEqual(argv, argsFor({ ...VALID, prompt }, "604800s", "Switchboard: Daily build check"), JSON.stringify(prompt));
    assert.equal(argv.indexOf("--"), argv.length - 2, "the first -- is the one before the prompt");
  }
  assert.ok(!existsSync(marker), "no shell ran the prompt");
});

test("blocker: prompt text reaches no argument but the last, also when the name is left out", async (t) => {
  const { create, cli } = await ready(t);
  const { name: _name, ...withoutName } = VALID;
  const prompt = "Summarise yesterday's incidents and open tickets";
  assert.equal((await create({ ...withoutName, prompt })).status, 202);
  const argv = creates(cli)[0]!.argv;
  for (const arg of argv.slice(0, -1)) {
    for (const word of prompt.split(" ").filter((w) => w.length > 4)) assert.ok(!arg.includes(word), `"${word}" in ${JSON.stringify(arg)}`);
  }
});

// --- CLI failures ---------------------------------------------------------------------------------

test("a CLI failure, timeout, missing executable, flood or unusable output gives 404; nothing is recorded or pushed; the log has a short detail and no prompt", async (t) => {
  const echo = JSON.stringify({ error: { code: "DAEMON_UNREACHABLE", message: `could not schedule: ${PROMPT}` } });
  const cases: Array<[string, Parameters<FakePaseo["answer"]>[1] | "no-paseo", string]> = [
    ["exit 1 with Paseo's error", { kind: "exit", code: 1, stderr: echo }, "failed (exit 1, DAEMON_UNREACHABLE)"],
    ["exit 1 with the error on stdout", { kind: "exit", code: 1, stdout: echo }, "failed (exit 1, DAEMON_UNREACHABLE)"],
    ["exit 2 without output", { kind: "exit", code: 2 }, "failed (exit 2)"],
    ["no answer", { kind: "hang" }, "gave no answer within 400 ms"],
    ["more output than allowed", { kind: "flood", bytes: 3 * 1024 * 1024 }, "more output than allowed"],
    ["output that is no JSON", { kind: "exit", code: 0, stdout: `Created ${PROMPT}` }, "not JSON"],
    ["JSON without an ID", { kind: "exit", code: 0, stdout: "{}" }, "without a usable schedule ID"],
    ["an ID that reads as an option", { kind: "exit", code: 0, stdout: JSON.stringify({ id: "-rf" }) }, "without a usable schedule ID"],
    ["an ID that is a path", { kind: "exit", code: 0, stdout: JSON.stringify({ id: "../../x" }) }, "without a usable schedule ID"],
    ["no paseo on the PATH", "no-paseo", "could not be started (ENOENT)"],
  ];
  for (const [what, answer, detail] of cases) {
    await t.test(what, async (t) => {
      const host = createHost();
      const empty = join(host.dir, "empty-bin");
      mkdirSync(empty);
      const deps: PluginDeps = { limits: { cliMs: 400 } };
      if (answer === "no-paseo") deps.env = { PASEO_HOME: host.dir, PATH: empty };
      const { create, cli, port } = await ready(t, {}, deps, host);
      if (answer !== "no-paseo") cli.answer("create", answer);
      const started = Date.now();
      const reply = await create();
      assert.equal(reply.status, 404, what);
      assert.equal(reply.body, (await identityRefusal(port)).body);
      assert.ok(Date.now() - started < 5000, "the request did not wait on the CLI beyond its time limit");
      assert.deepEqual(recorded(host), []);
      assert.deepEqual(host.notifications, []);
      const line = host.logs.find((l) => l.includes("request from agent agent-1") && l.includes(": 404"));
      assert.ok(line?.includes("cli-failed"), `log line: ${line}`);
      assert.ok(line?.includes(detail), `log line: ${line}`);
      assert.ok(line!.length < 600, "a shortened detail");
    });
  }
});

test("after a CLI that never answered, the listener serves the next request normally", async (t) => {
  const { create, cli } = await ready(t, {}, { limits: { cliMs: 300 } });
  cli.answer("create", { kind: "hang" });
  assert.equal((await create()).status, 404);
  cli.answer("create", { kind: "paseo" });
  assert.equal((await create()).status, 202);
});

// --- Recording ------------------------------------------------------------------------------------

test("a created schedule is recorded in the private folder, 0600, before the 202 answer", async (t) => {
  const { host, create } = await ready(t);
  assert.equal((await create()).status, 202);
  assert.deepEqual(recorded(host), [
    { id: "a0000001", projectId: ALPHA.projectId, createdBy: "agent-1", created: NOW, expiresAt: "2026-12-12T10:00:00.000Z" },
  ]);
  assert.equal(statSync(recordFile(host)).mode & 0o777, 0o600);
});

test("recording keeps earlier entries and leaves no temporary file", async (t) => {
  const { host, create } = await ready(t);
  await create();
  await create({ ...VALID, cron: "0 18 * * *" });
  assert.deepEqual(
    recorded(host).map((e: { id: string }) => e.id),
    ["a0000001", "a0000002"],
  );
  assert.deepEqual(
    readdirSync(dataDir(host)).filter((f) => f.endsWith(".tmp")),
    [],
  );
});

test("if recording fails, the schedule is deleted again through `paseo schedule delete <id> --json` and the answer is 404", async (t) => {
  const { host, create, cli, port } = await ready(t);
  // A folder where the list belongs: the atomic write cannot replace it.
  mkdirSync(recordFile(host));
  const answer = await create();
  assert.equal(answer.status, 404);
  assert.equal(answer.body, (await identityRefusal(port)).body);
  const deletes = cli.calls().filter((c) => c.argv[1] === "delete");
  assert.deepEqual(
    deletes.map((c) => c.argv),
    [["schedule", "delete", "a0000001", "--json"]],
  );
  assert.equal(deletes[0]!.env.PASEO_AGENT_ID, undefined);
  assert.deepEqual(host.notifications, []);
  assert.ok(host.logs.some((l) => l.includes("record-failed") && l.includes("schedule a0000001 deleted again")));
});

test("if recording fails and the delete fails too, the answer is still 404 and the log says to delete it by hand", async (t) => {
  const { host, create, cli } = await ready(t);
  mkdirSync(recordFile(host));
  cli.answer("delete", { kind: "exit", code: 1, stderr: JSON.stringify({ error: { code: "DAEMON_UNREACHABLE", message: "x" } }) });
  assert.equal((await create()).status, 404);
  assert.ok(host.logs.some((l) => l.includes("schedule a0000001 could not be deleted, delete it by hand") && l.includes("DAEMON_UNREACHABLE")));
});

test("a restart keeps the recorded agent schedules", async (t) => {
  const first = await ready(t);
  assert.equal((await first.create()).status, 202);
  await first.stop();
  first.host.restoreConsole();
  const again = start(t, { schedules: [] }, { env: { PASEO_HOME: first.host.dir } }, createHost());
  const run = addRun(again.host, { scheduleId: "a0000001", says: "silent" });
  await again.host.fire("agent.turn.after", turnAfter(run));
  assert.deepEqual(archivedAgents(again.host), ["run-1"]);
});

test("a malformed agent-schedule list is refused, not overwritten: stage 2 stays off", async (t) => {
  const host = createHost();
  mkdirSync(dataDir(host), { recursive: true, mode: 0o700 });
  writeFileSync(recordFile(host), '[{"id":"x"}]', { mode: 0o600 });
  const port = await freePort();
  start(t, { stage2Enabled: true, listenAddress: "127.0.0.1", listenPort: port, agentSchedules: ALPHA_ON }, {}, host);
  assert.ok(host.logs.some((l) => l.includes("the private folder cannot be used")));
  assert.equal(readFileSync(recordFile(host), "utf8"), '[{"id":"x"}]');
});

// --- Push -----------------------------------------------------------------------------------------

test("the owner gets one push: the project name as title, the fixed body, opening the settings screen", async (t) => {
  const { host, create } = await ready(t);
  assert.equal((await create()).status, 202);
  assert.deepEqual(host.notifications, [
    { title: "Alpha", body: "New schedule by an agent", key: "switchboard:schedule:a0000001", data: { kind: "agent-schedule" } },
  ]);
});

test("the push body follows the push language", async (t) => {
  const { host, create } = await ready(t, { pushLanguage: "de" });
  assert.equal((await create()).status, 202);
  assert.equal((host.notifications[0] as { body: string }).body, "Neuer Zeitplan von einem Agenten");
});

test("a push that fails or is rate limited does not undo the schedule: still 202, recorded, logged", async (t) => {
  for (const result of ["throw", "rate_limited"] as const) {
    await t.test(result, async (t) => {
      const { host, create } = await ready(t);
      host.notify.result = result;
      assert.equal((await create()).status, 202);
      assert.equal(recorded(host).length, 1);
      assert.ok(host.logs.some((l) => l.includes("schedule a0000001") && l.includes("push")));
    });
  }
});

// --- Stage 1 --------------------------------------------------------------------------------------

test("stage 1: a silent run of an agent schedule is archived like a run of an enabled schedule", async (t) => {
  const { host, create } = await ready(t, { schedules: [] });
  assert.equal((await create()).status, 202);
  const run = addRun(host, { scheduleId: "a0000001", says: "silent" });
  await host.fire("agent.turn.after", turnAfter(run));
  assert.deepEqual(archivedAgents(host), ["run-1"]);
});

test("stage 1: a report run of an agent schedule sends a push, as push is on", async (t) => {
  const { host, create } = await ready(t, { schedules: [] });
  assert.equal((await create()).status, 202);
  const run = addRun(host, { scheduleId: "a0000001", says: "2" });
  await host.fire("agent.turn.after", turnAfter(run));
  assert.deepEqual(archivedAgents(host), []);
  assert.deepEqual(host.notifications.at(-1), {
    title: "Alpha",
    body: "2 new suggestions",
    key: "switchboard:run:run-1",
    open: { type: "agent", agentId: "run-1" },
  });
});

test("stage 1: the owner switches an agent schedule's push off by listing it with push off", async (t) => {
  const { host, create, settle } = await ready(t, { schedules: [] });
  assert.equal((await create()).status, 202);
  await settle({ schedules: [{ scheduleId: "a0000001", push: false }] });
  const run = addRun(host, { scheduleId: "a0000001", says: "2" });
  await host.fire("agent.turn.after", turnAfter(run));
  assert.equal(host.notifications.length, 1, "only the push about the new schedule");
  assert.deepEqual(host.agents.get("run-1")!.metadata["switchboard/handled"], { outcome: "reported", at: NOW });
});

test("stage 1: a run of a schedule neither created through Switchboard nor enabled by the owner is left alone", async (t) => {
  const { host, create } = await ready(t, { schedules: [] });
  assert.equal((await create()).status, 202);
  const run = addRun(host, { scheduleId: "a0000002", says: "silent" });
  await host.fire("agent.turn.after", turnAfter(run));
  assert.deepEqual(archivedAgents(host), []);
  assert.equal(host.agents.get("run-1")!.metadata["switchboard/handled"], undefined);
});

// --- Settings screen ------------------------------------------------------------------------------

test("the settings screen's RPC lists the recorded agent schedules, never a prompt", async (t) => {
  const { host, create } = await ready(t);
  assert.deepEqual(await host.rpc("switchboard.agent-schedules", {}), { schedules: [], usable: true });
  assert.equal((await create()).status, 202);
  const listed = await host.rpc("switchboard.agent-schedules", {});
  assert.deepEqual(listed, {
    schedules: [{ id: "a0000001", projectId: ALPHA.projectId, createdBy: "agent-1", created: NOW, expiresAt: "2026-12-12T10:00:00.000Z" }],
    usable: true,
  });
  assert.ok(!JSON.stringify(listed).includes(PROMPT));
});

test("with the private folder refused, the RPC lists nothing and says so", async (t) => {
  const host = createHost();
  mkdirSync(join(host.dir, "plugin-data"), { recursive: true, mode: 0o700 });
  writeFileSync(dataDir(host), "not a folder");
  start(t, {}, {}, host);
  assert.deepEqual(await host.rpc("switchboard.agent-schedules", {}), { schedules: [], usable: false });
});

// --- Log ------------------------------------------------------------------------------------------

test("one log line per request: time, sender agent and project, the schedule, prompt length and code; never the prompt", async (t) => {
  const { host, create } = await ready(t);
  assert.equal((await create()).status, 202);
  assert.deepEqual(
    host.logs.filter((l) => l.includes("request from agent")),
    [`switchboard: ${NOW} request from agent agent-1 of project ${ALPHA.projectId}: schedule a0000001, text ${Buffer.byteLength(PROMPT)} bytes: 202; push sent`],
  );
});
