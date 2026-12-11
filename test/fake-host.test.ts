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

// `agent.open.before` results, checked as Paseo checks them (`checkOpenResult`, docs/agents/paseo-facts.md
// "`agent.open.before`"): a request without `capabilities` is 0.18.2's, one with them 0.21.0's.
const OPEN = {
  agentId: "agent-1", workspaceId: "ws-1", provider: "claude", cwd: "/projects/alpha", reason: "create",
  purpose: "interactive", title: null, background: false, labels: {}, metadata: {}, tools: [], env: {}, mcpServers: {},
};
const CAPS = { tools: false, disabledTools: [], appendSystemPrompt: true, mcpServers: false };

function hook(h: Host, change: (request: Record<string, any>) => Record<string, any>) {
  // The fake takes any handler; the cast leaves Paseo's handler type to the plugin's own code.
  (h.server as unknown as { addHook: (name: string, handler: (payload: any) => unknown) => void }).addHook(
    "agent.open.before",
    ({ request }: { request: Record<string, any> }) => change(request),
  );
}

test("Paseo 0.18.2: an open result with a key Paseo does not know, or a changed target, fails the open", async (t) => {
  const h = host(t);
  hook(h, (request) => ({ ...request, extra: 1 }));
  await assert.rejects(h.open(OPEN), /unknown keys: extra/);
  const other = host(t);
  hook(other, (request) => ({ ...request, cwd: "/projects/beta" }));
  await assert.rejects(other.open(OPEN), /can only change env/);
});

test("Paseo 0.21.0: unknown keys are dropped, capabilities are frozen, kept when left out, and may not change", async (t) => {
  const h = host(t);
  let frozen = false;
  hook(h, (request) => {
    frozen = Object.isFrozen(request.capabilities) && Object.isFrozen(request.capabilities.disabledTools);
    const { capabilities: _left, ...rest } = request;
    return { ...rest, extra: 1, env: { A: "1" } };
  });
  const opened = await h.open({ ...OPEN, capabilities: CAPS });
  assert.equal(frozen, true);
  assert.equal("extra" in opened, false);
  assert.deepEqual([opened.env, opened.capabilities], [{ A: "1" }, CAPS]);

  const partial = host(t);
  hook(partial, (request) => ({ ...request, capabilities: { tools: false } }));
  assert.deepEqual((await partial.open({ ...OPEN, capabilities: CAPS })).capabilities, CAPS);

  const changed = host(t);
  hook(changed, (request) => ({ ...request, capabilities: { ...request.capabilities, tools: true } }));
  await assert.rejects(changed.open({ ...OPEN, capabilities: CAPS }), /can only change env/);
});

test("Paseo 0.21.0 suppresses only a send that opens an agent; any other send is sent", async (t) => {
  const h = host(t);
  h.notify.result = "suppressed";
  const send = (input: Record<string, unknown>) => (h.server as any).notifications.send({ title: "T", body: "B", ...input });
  assert.deepEqual(await send({ open: { type: "agent", agentId: "agent-1" } }), { status: "suppressed", reason: "focused" });
  assert.equal((await send({})).status, "sent");
  assert.equal((await send({ open: { type: "screen", screenId: "settings" } })).status, "sent");
});
