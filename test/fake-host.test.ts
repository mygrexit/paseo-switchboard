// The fake host's behaviours that blocker tests rely on, each against the Paseo 0.18.2 source its doc
// comment in `test/harness.ts` names (facts in `docs/agents/paseo-facts.md`). A fake that drifts from
// Paseo lets a plugin bug pass every test (#82), so these pin the fake itself.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { answer, createHost, prompt, type FakeAgent, type Host } from "./harness";

function host(t: TestContext): Host {
  const h = createHost();
  t.after(() => h.restoreConsole());
  h.workspaces.set("ws-1", { id: "ws-1", projectId: "prj_aaaaaaaaaaaaaaaa", projectName: "Alpha", cwd: "/projects/alpha", archivedAt: null });
  return h;
}

function agent(h: Host, id: string, over: Partial<FakeAgent> = {}): FakeAgent {
  const a: FakeAgent = {
    id,
    workspaceId: "ws-1",
    cwd: "/projects/alpha",
    provider: "claude",
    title: null,
    labels: {},
    metadata: {},
    archivedAt: null,
    pendingPermissions: [],
    background: false,
    timeline: [prompt("Write the status report.", "t1"), answer("silent", "t1")],
    ...over,
  };
  h.agents.set(id, a);
  return a;
}

test("an archived agent stays readable: refresh shows it archived, and its timeline can be read", async (t) => {
  const h = host(t);
  agent(h, "run-1");
  await h.paseo.agents.ref("run-1").archive();

  const found = await h.paseo.agents.ref("run-1").refresh();
  assert.equal(found?.agent.id, "run-1");
  assert.equal(typeof found?.agent.archivedAt, "string");
  assert.equal(found?.project?.projectKey, "prj_aaaaaaaaaaaaaaaa");

  const page = await h.paseo.agents.ref("run-1").timeline.refetch({ direction: "tail", limit: 1, wholeTurns: true });
  // Rebuilt from the provider's history: the rows are there, their turn IDs are not.
  assert.deepEqual(
    page.entries.map((e: { item: unknown; turnId?: string }) => [e.item, e.turnId]),
    [
      [{ type: "user_message", text: "Write the status report." }, undefined],
      [{ type: "assistant_message", text: "silent" }, undefined],
    ],
  );
});

test("agents archived with their workspace stay readable too", async (t) => {
  const h = host(t);
  agent(h, "run-1");
  await h.paseo.workspaces.ref("ws-1").archive();
  const found = await h.paseo.agents.ref("run-1").refresh();
  assert.equal(typeof found?.agent.archivedAt, "string");
  const page = await h.paseo.agents.ref("run-1").timeline.refetch({ direction: "tail", limit: 5 });
  assert.equal(page.entries.length, 2);
});

test("refresh resolves an ID as Paseo does: trimmed, then exact, a unique prefix, a unique title", async (t) => {
  const h = host(t);
  agent(h, "agent-1", { title: "Daily report" });
  agent(h, "agent-2", { title: "Twin" });
  agent(h, "zeta-123", { title: "Twin" });
  const id = async (given: string) => (await h.paseo.agents.ref(given).refresh())?.agent.id ?? null;
  assert.equal(await id(" agent-1 "), "agent-1");
  assert.equal(await id("zeta"), "zeta-123");
  assert.equal(await id("Daily report"), "agent-1");
  assert.equal(await id("nobody"), null);
  await assert.rejects(h.paseo.agents.ref("agent-").refresh(), /ambiguous/);
  await assert.rejects(h.paseo.agents.ref("Twin").refresh(), /ambiguous/);
  await assert.rejects(h.paseo.agents.ref("  ").refresh(), /empty/);
});

test("refresh never resolves a full agent ID it does not know, nor an internal agent but by its exact ID", async (t) => {
  const h = host(t);
  agent(h, "0123abcd-0000-4000-8000-000000000001", { title: "0123abcd-0000-4000-8000-000000000002" });
  agent(h, "helper-1", { internal: true, workspaceId: undefined, title: "Branch name generator" });
  const id = async (given: string) => (await h.paseo.agents.ref(given).refresh())?.agent.id ?? null;
  assert.equal(await id("0123abcd-0000-4000-8000-000000000002"), null);
  assert.equal(await id("0123abcd-0000-4000-8000-00000000000"), "0123abcd-0000-4000-8000-000000000001");
  assert.equal(await id("helper"), null);
  assert.equal(await id("Branch name generator"), null);
  assert.equal(await id("helper-1"), "helper-1");
});

test("a created agent lands in the oldest project whose root is its cwd, else in a new project at the cwd", async (t) => {
  const h = host(t);
  h.projects.set("prj_bbbbbbbbbbbbbbbb", { projectId: "prj_bbbbbbbbbbbbbbbb", name: "Beta", rootPath: "/projects/beta" });
  h.projects.set("prj_cccccccccccccccc", { projectId: "prj_cccccccccccccccc", name: "Beta copy", rootPath: "/projects/beta" });
  const config = { provider: "claude/sonnet" };
  const inBeta = await (await h.paseo.agents.create({ cwd: "/projects/beta", config })).refresh();
  assert.equal(inBeta?.project?.projectKey, "prj_bbbbbbbbbbbbbbbb");

  const elsewhere = await (await h.paseo.agents.create({ cwd: "/projects/gamma", config })).refresh();
  const made = elsewhere?.project?.projectKey;
  assert.ok(typeof made === "string" && !["prj_aaaaaaaaaaaaaaaa", "prj_bbbbbbbbbbbbbbbb", "prj_cccccccccccccccc"].includes(made), `placed in ${made}`);
  const listed = (await h.paseo.projects.list()).projects.find((p: { projectId: string }) => p.projectId === made);
  assert.equal(listed?.projectRootPath, "/projects/gamma");
});

const EVERYTHING = { includeBackground: true, filter: { includeArchived: false, includeBackground: true, includeInternal: true }, page: { limit: 200 } };
const ids = (listed: { entries: Array<{ agent: { id: string } }> }) => listed.entries.map((e) => e.agent.id);

test("the agent list never shows Paseo's internal helper agents, even when asked", async (t) => {
  const h = host(t);
  agent(h, "agent-1");
  agent(h, "branch-namer", { internal: true, workspaceId: undefined });
  assert.deepEqual(ids(await h.paseo.agents.list(EVERYTHING)), ["agent-1"]);
});

test("the agent list leaves out agents without a placement", async (t) => {
  const h = host(t);
  agent(h, "agent-1");
  agent(h, "homeless-1", { workspaceId: undefined });
  assert.deepEqual(ids(await h.paseo.agents.list(EVERYTHING)), ["agent-1"]);
});
