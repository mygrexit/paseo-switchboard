// An agent wakes an agent in its own project: spec #1 "Stage 2: endpoint" (row 9), "Stage 2: new message",
// "Stage 2: reply" and "Settings document" (`allowSameProject`, `pairs`); ticket #8. Real HTTP requests
// to 127.0.0.1; codes, configuration and the switch's default come from the spec.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import type { FakeProject, Host } from "./harness";
import { TOKEN, addAgent, badgeOf, freePort, send, start } from "./stage2";

const ALPHA: FakeProject = { projectId: "prj_aaaaaaaaaaaaaaaa", name: "Alpha", rootPath: "/projects/alpha" };
const BETA: FakeProject = { projectId: "prj_bbbbbbbbbbbbbbbb", name: "Beta", rootPath: "/projects/beta" };

const A_TO_A = { fromProject: ALPHA.projectId, toProject: ALPHA.projectId, provider: "codex", model: "gpt-5", mode: "acceptEdits" };
const A_TO_B = { fromProject: ALPHA.projectId, toProject: BETA.projectId, provider: "claude", model: "opus", mode: "plan" };
const SWITCH_ON = { [ALPHA.projectId]: true };

/**
 * Stage 2 on and listening with the given settings, a token set, agent-1 and agent-3 in Alpha,
 * agent-2 in Beta. The rate limit is raised unless the test sets it.
 */
async function ready(t: TestContext, over: Record<string, unknown> = {}) {
  const port = await freePort();
  const base = { stage2Enabled: true, listenAddress: "127.0.0.1", listenPort: port, rateLimitPerHour: 100 };
  const settings = { ...base, ...over };
  const { host } = start(t, settings);
  await host.setSettings(settings);
  await host.rpc("switchboard.token.set", { token: TOKEN });
  for (const project of [ALPHA, BETA]) host.projects.set(project.projectId, project);
  addAgent(host, "agent-1", { id: ALPHA.projectId, name: ALPHA.name });
  addAgent(host, "agent-2", { id: BETA.projectId, name: BETA.name });
  addAgent(host, "agent-3", { id: ALPHA.projectId, name: ALPHA.name });
  const headers = (agentId: string): Record<string, string> => ({
    "content-type": "application/json",
    authorization: `Bearer ${TOKEN}`,
    "x-switchboard-agent": agentId,
    "x-switchboard-badge": badgeOf(host, agentId),
  });
  /** POST /message as `agentId` (agent-1 in Alpha by default). */
  const message = (to: string, agentId = "agent-1") =>
    send(port, { headers: headers(agentId), body: JSON.stringify({ to, text: "Please look at the build." }) });
  /** POST /reply as `agentId`. */
  const reply = (agentId: string) => send(port, { path: "/reply", headers: headers(agentId), body: JSON.stringify({ text: "Build is green." }) });
  /** A request with a wrong service token: the body every identity refusal gets. */
  const refusal = () =>
    send(port, { headers: { ...headers("agent-1"), authorization: "Bearer wrong" }, body: JSON.stringify({ to: "Alpha", text: "x" }) });
  /** Replaces the whole settings document, keeping the listener where it is. */
  const settle = (next: Record<string, unknown>) => host.setSettings({ ...base, ...next });
  return { host, message, reply, refusal, settle };
}

const created = (host: Host) => host.ops("agent.create").map((c) => c.arg as Record<string, any>);
const sendsInto = (host: Host, agentId: string) => host.ops("agent.send").filter((c) => c.id === agentId);

test("settings: allowSameProject is an empty map by default, so the switch is off for every project", async (t) => {
  const { host } = await ready(t);
  const schema = host.settingsDefinition().schema;
  assert.deepEqual(schema.parse({}).allowSameProject, {});
  assert.deepEqual(schema.parse({ allowSameProject: SWITCH_ON }).allowSameProject, SWITCH_ON);
});

test("A → A with the switch on and an A → A pair starts an agent in A's root with the pair's provider, model and mode", async (t) => {
  const { host, message } = await ready(t, { allowSameProject: SWITCH_ON, pairs: [A_TO_B, A_TO_A] });
  const answer = await message("Alpha");
  assert.equal(answer.status, 202);
  const creates = created(host);
  assert.equal(creates.length, 1);
  assert.equal(creates[0]!.cwd, ALPHA.rootPath);
  assert.equal(creates[0]!.title, "Message from Alpha");
  assert.deepEqual(creates[0]!.config, { provider: "codex/gpt-5", modeId: "acceptEdits" });
  assert.deepEqual(creates[0]!.labels, { "switchboard.from-project": ALPHA.projectId, switchboard: "message" });
  const thread = JSON.parse(answer.body).thread as string;
  assert.equal(sendsInto(host, thread).length, 1, "the framed text reaches the new agent");
});

test("A → A under a rule without a mode starts the agent in plan mode", async (t) => {
  const { mode: _mode, ...withoutMode } = A_TO_A;
  const { host, message } = await ready(t, { allowSameProject: SWITCH_ON, pairs: [withoutMode] });
  assert.equal((await message("Alpha")).status, 202);
  assert.deepEqual(created(host)[0]!.config, { provider: "codex/gpt-5", modeId: "plan" });
});

test("A → A with the switch on but no A → A pair gets the same 404 as an identity refusal, and no agent is created", async (t) => {
  // Row 9: the switch only lifts the own-project refusal; the pair still has to be allowed.
  const { host, message, refusal } = await ready(t, { allowSameProject: SWITCH_ON, pairs: [A_TO_B] });
  const expected = await refusal();
  const answer = await message("Alpha");
  assert.equal(answer.status, 404);
  assert.equal(answer.body, expected.body);
  assert.deepEqual(created(host), []);
  assert.ok(host.logs.some((line) => line.includes("pair-not-allowed")), "the log names the missing pair");
});

test("A → A with the switch off gets the same 404 and no agent, even with an A → A pair", async (t) => {
  const cases: Record<string, unknown> = {
    "no switch set": undefined,
    "the switch set to false": { [ALPHA.projectId]: false },
    "only another project's switch on": { [BETA.projectId]: true },
    "a value that is not true": { [ALPHA.projectId]: "true" },
    "the switch under the project's name": { Alpha: true },
  };
  for (const [what, allowSameProject] of Object.entries(cases)) {
    await t.test(what, async (t) => {
      const { host, message, refusal } = await ready(t, { allowSameProject, pairs: [A_TO_A] });
      const expected = await refusal();
      const answer = await message("Alpha");
      assert.equal(answer.status, 404, what);
      assert.equal(answer.body, expected.body, what);
      assert.deepEqual(created(host), [], what);
      assert.ok(host.logs.some((line) => line.includes("same-project")), "the log names the switch");
    });
  }
});

test("a value of the switch that is not a boolean turns it off without invalidating the settings", async (t) => {
  const { host } = await ready(t);
  const schema = host.settingsDefinition().schema;
  const parsed = schema.safeParse({ stage2Enabled: true, allowSameProject: { [ALPHA.projectId]: "yes", [BETA.projectId]: true } });
  assert.ok(parsed.success);
  assert.deepEqual(parsed.data.allowSameProject, { [ALPHA.projectId]: false, [BETA.projectId]: true });
});

test("the switch is per project: Alpha's switch does not let an agent in Beta message Beta", async (t) => {
  const B_TO_B = { ...A_TO_A, fromProject: BETA.projectId, toProject: BETA.projectId };
  const { host, message } = await ready(t, { allowSameProject: SWITCH_ON, pairs: [A_TO_A, B_TO_B] });
  assert.equal((await message("Beta", "agent-2")).status, 404);
  assert.deepEqual(created(host), []);
  assert.equal((await message("Alpha")).status, 202);
});

test("the agent started within one project replies into its origin agent", async (t) => {
  const { host, message, reply } = await ready(t, { allowSameProject: SWITCH_ON, pairs: [A_TO_A] });
  const thread = JSON.parse((await message("Alpha")).body).thread as string;
  assert.equal((await reply(thread)).status, 202);
  const sent = sendsInto(host, "agent-1");
  assert.equal(sent.length, 1);
  assert.deepEqual((sent[0]!.arg as { options: unknown }).options, { activeTurnBehavior: "queue" });
  assert.deepEqual(sendsInto(host, "agent-3"), [], "never another agent of the same project");
});

test("once the owner turns the switch off, a thread within one project takes no more replies", async (t) => {
  const { host, message, reply, settle } = await ready(t, { allowSameProject: SWITCH_ON, pairs: [A_TO_A] });
  const thread = JSON.parse((await message("Alpha")).body).thread as string;
  assert.equal((await reply(thread)).status, 202);
  await settle({ allowSameProject: { [ALPHA.projectId]: false }, pairs: [A_TO_A] });
  assert.equal((await reply(thread)).status, 404);
  assert.equal(sendsInto(host, "agent-1").length, 1, "only the reply before the switch went off");
  // Back on: the same thread replies again, as for a pair rule added back.
  await settle({ allowSameProject: SWITCH_ON, pairs: [A_TO_A] });
  assert.equal((await reply(thread)).status, 202);
});

test("a cross-project pair is unaffected by any allowSameProject value", async (t) => {
  const values: Record<string, unknown> = {
    unset: undefined,
    empty: {},
    "on for the sender": SWITCH_ON,
    "off for the sender": { [ALPHA.projectId]: false },
    "on for the target": { [BETA.projectId]: true },
    "on for both": { [ALPHA.projectId]: true, [BETA.projectId]: true },
  };
  for (const [what, allowSameProject] of Object.entries(values)) {
    await t.test(what, async (t) => {
      const { host, message, reply } = await ready(t, { allowSameProject, pairs: [A_TO_B, A_TO_A] });
      const answer = await message("Beta");
      assert.equal(answer.status, 202, what);
      assert.equal(created(host)[0]!.cwd, BETA.rootPath, what);
      assert.deepEqual(created(host)[0]!.config, { provider: "claude/opus", modeId: "plan" }, what);
      assert.equal((await reply(JSON.parse(answer.body).thread)).status, 202, what);
      // Beta → Alpha stays refused: no pair, whatever the switch says.
      assert.equal((await message("Alpha", "agent-2")).status, 404, what);
      assert.equal(created(host).length, 1, what);
    });
  }
});
