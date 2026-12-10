// The threads screen's read: GLOSSARY "Threads screen". The RPC `switchboard.threads` lists the threads of the
// last 7 days, newest first: every agent Paseo lists (archived ones too) created within the thread lifetime
// and one hour more, whose thread record verifies for it, with its title, projects, age, replies left, done, the
// state of the message agent and of its origin agent. It reads only, and never returns a text.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import type { FakeProject } from "./harness";
import { TOKEN, addAgent, badgeOf, freePort, send, start } from "./stage2";
import { clock } from "./stage3";

const ALPHA: FakeProject = { projectId: "prj_aaaaaaaaaaaaaaaa", name: "Alpha", rootPath: "/projects/alpha" };
const BETA: FakeProject = { projectId: "prj_bbbbbbbbbbbbbbbb", name: "Beta", rootPath: "/projects/beta" };
const A_TO_B = { fromProject: ALPHA.projectId, toProject: BETA.projectId, provider: "claude", model: "opus", mode: "plan" };
const RECORD = "switchboard/thread";
const DAY = 24 * 60 * 60 * 1000;

async function ready(t: TestContext) {
  const port = await freePort();
  const time = clock();
  const settings = { stage2Enabled: true, listenAddress: "127.0.0.1", listenPort: port, pairs: [A_TO_B], rateLimitPerHour: 100 };
  const { host } = start(t, settings, { now: time.now });
  await host.setSettings(settings);
  await host.rpc("switchboard.token.set", { token: TOKEN });
  for (const project of [ALPHA, BETA]) host.projects.set(project.projectId, project);
  addAgent(host, "agent-1", { id: ALPHA.projectId, name: ALPHA.name });
  const headers = (agentId: string): Record<string, string> => ({
    "content-type": "application/json",
    authorization: `Bearer ${TOKEN}`,
    "x-switchboard-agent": agentId,
    "x-switchboard-badge": badgeOf(host, agentId),
  });
  const thread = async (): Promise<string> => {
    const answer = await send(port, { headers: headers("agent-1"), body: JSON.stringify({ to: "Beta", subject: "Invoice check", text: "Secret invoice text" }) });
    assert.equal(answer.status, 202);
    return JSON.parse(answer.body).thread;
  };
  const reply = async (agentId: string, body: Record<string, unknown>) => {
    const answer = await send(port, { path: "/reply", headers: headers(agentId), body: JSON.stringify(body) });
    assert.equal(answer.status, 202);
  };
  const threads = async (): Promise<Array<Record<string, any>>> => (await host.rpc("switchboard.threads", {})).threads;
  return { host, time, thread, reply, threads };
}

test("a new thread is listed with its title, projects, age, replies left, and both agents' states; never its text", async (t) => {
  const { host, thread, threads } = await ready(t);
  const holder = await thread();
  const rows = await threads();
  assert.deepEqual(rows, [
    {
      agentId: holder,
      title: "Alpha: Invoice check",
      fromProject: { id: ALPHA.projectId, name: "Alpha" },
      toProject: { id: BETA.projectId, name: "Beta" },
      fromAgent: "agent-1",
      created: "2026-12-05T10:00:00.000Z",
      repliesLeft: 5,
      done: false,
      state: "waiting",
      origin: "open",
    },
  ]);
  assert.ok(!JSON.stringify(rows).includes("Secret invoice text"));
  void host;
});

test("the message agent's state: working while running or starting, error, done, archived", async (t) => {
  const { host, thread, reply, threads } = await ready(t);
  const holder = await thread();
  const agent = host.agents.get(holder)!;
  agent.running = true;
  assert.equal((await threads())[0]!.state, "working");
  agent.running = false;
  for (const [lifecycle, state] of [["initializing", "working"], ["error", "error"], ["closed", "waiting"]] as const) {
    agent.lifecycle = lifecycle;
    assert.equal((await threads())[0]!.state, state, lifecycle);
  }
  delete agent.lifecycle;
  await reply(holder, { text: "Fine.", done: true });
  const [row] = await threads();
  assert.equal(row!.state, "done");
  assert.equal(row!.done, true);
  assert.equal(row!.repliesLeft, 4);
  // Paseo closes the runtime of an agent idle for an hour, and of every agent when the daemon stops.
  agent.lifecycle = "closed";
  assert.equal((await threads())[0]!.state, "done");
  delete agent.lifecycle;
  agent.archivedAt = "2026-12-05T11:00:00.000Z";
  assert.equal((await threads())[0]!.state, "archived");
});

test("the origin agent's state: archived, gone when Paseo no longer knows it, unknown when its read fails", async (t) => {
  const { host, thread, threads } = await ready(t);
  await thread();
  host.fail.refresh = true;
  assert.equal((await threads())[0]!.origin, "unknown");
  host.fail.refresh = false;
  host.agents.get("agent-1")!.archivedAt = "2026-12-05T11:00:00.000Z";
  assert.equal((await threads())[0]!.origin, "archived");
  host.agents.delete("agent-1");
  assert.equal((await threads())[0]!.origin, "gone");
});

test("the title is the message agent's title as Paseo holds it now, or null without one", async (t) => {
  const { host, thread, threads } = await ready(t);
  const holder = await thread();
  host.agents.get(holder)!.title = "Renamed by the owner";
  assert.equal((await threads())[0]!.title, "Renamed by the owner");
  host.agents.get(holder)!.title = null;
  assert.equal((await threads())[0]!.title, null);
});

test("a project Paseo no longer lists is named by its ID only", async (t) => {
  const { host, thread, threads } = await ready(t);
  await thread();
  host.agents.delete("agent-1");
  host.workspaces.delete("ws-agent-1");
  host.projects.delete(ALPHA.projectId);
  const [row] = await threads();
  assert.deepEqual(row!.fromProject, { id: ALPHA.projectId, name: null });
  assert.equal(row!.origin, "gone");
});

test("only agents whose thread record verifies for them are listed: none, an edited or a copied record list nothing", async (t) => {
  const { host, thread, threads } = await ready(t);
  const holder = await thread();
  const record = structuredClone(host.agents.get(holder)!.metadata[RECORD]) as Record<string, unknown>;
  addAgent(host, "agent-2", { id: BETA.projectId, name: BETA.name }, { metadata: { [RECORD]: structuredClone(record) as never } });
  host.agents.get(holder)!.metadata[RECORD] = { ...record, replies: 0, toProject: ALPHA.projectId } as never;
  assert.deepEqual(await threads(), []);
});

test("a thread 7 days old or older is not listed; archived threads within the 7 days are", async (t) => {
  const { host, time, thread, threads } = await ready(t);
  const holder = await thread();
  // Paseo creates the message agent just before it writes the record.
  host.agents.get(holder)!.createdAt = "2026-12-05T09:59:59.000Z";
  host.agents.get(holder)!.archivedAt = "2026-12-05T11:00:00.000Z";
  time.advance(7 * DAY - 1);
  assert.equal((await threads()).length, 1);
  time.advance(1);
  assert.deepEqual(await threads(), []);
});

test("newest first, a project by the name Paseo lists now, and the list read sorted, archived ones included", async (t) => {
  const { host, time, thread, threads } = await ready(t);
  const first = await thread();
  time.advance(60_000);
  const second = await thread();
  host.agents.get(first)!.createdAt = "2026-12-05T10:00:00.000Z";
  host.agents.get(second)!.createdAt = "2026-12-05T10:01:00.000Z";
  host.projects.set(BETA.projectId, { ...BETA, name: "Beta renamed" });
  const rows = await threads();
  assert.deepEqual(rows.map((r) => r.agentId), [second, first]);
  assert.deepEqual(rows[0]!.toProject, { id: BETA.projectId, name: "Beta renamed" });
  const list = host.ops("agents.list").at(-1)!.arg as Record<string, any>;
  assert.deepEqual(list.sort, [{ key: "created_at", direction: "desc" }]);
  assert.equal(list.filter.includeArchived, true);
});

test("the list is read page by page only down to agents created before the 7 days and one hour", async (t) => {
  const { host, thread, threads } = await ready(t);
  const holder = await thread();
  for (let n = 0; n < 20; n++) addAgent(host, `old-${n}`, { id: BETA.projectId, name: BETA.name }, { createdAt: "2026-11-01T00:00:00.000Z" });
  const before = host.ops("agents.list").length;
  const rows = await threads();
  assert.deepEqual(rows.map((r) => r.agentId), [holder]);
  // The fake's pages hold 2 agents: the newest page with the old ones ends the read.
  assert.ok(host.ops("agents.list").length - before <= 3, "not every page of old agents is read");
});

test("a list that fails fails the overview with a fixed text", async (t) => {
  const { host, thread } = await ready(t);
  await thread();
  host.fail.listAgents = true;
  await assert.rejects(host.rpc("switchboard.threads", {}), /The agents could not be listed/);
});

test("the overview writes nothing", async (t) => {
  const { host, thread, threads } = await ready(t);
  await thread();
  const before = host.calls.length;
  await threads();
  const ops = new Set(host.calls.slice(before).map((c) => c.op));
  assert.deepEqual([...ops].sort(), ["agent.refresh", "agents.list", "projects.list"]);
});
