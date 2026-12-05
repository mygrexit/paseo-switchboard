// Review reproduction: GLOSSARY "Sender": it must exist, not be archived and have a placement. The
// sender is looked up once, before the project's queue; a request that waits there reaches its
// effects after the owner archived the sending chat.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { FakeProject } from "./harness";
import { TOKEN, addAgent, badgeOf, freePort, send, start, waitFor } from "./stage2";

const ALPHA: FakeProject = { projectId: "prj_aaaaaaaaaaaaaaaa", name: "Alpha", rootPath: "/projects/alpha" };
const BETA: FakeProject = { projectId: "prj_bbbbbbbbbbbbbbbb", name: "Beta", rootPath: "/projects/beta" };
const A_TO_B = { fromProject: ALPHA.projectId, toProject: BETA.projectId, provider: "claude", model: "opus", mode: "plan" };

test("a message whose sender is archived while it waits in its project's queue starts no agent and sends nothing", async (t) => {
  const port = await freePort();
  const settings = { stage2Enabled: true, listenAddress: "127.0.0.1", listenPort: port, pairs: [A_TO_B] };
  const { host } = start(t, settings, { limits: { paseoCreateMs: 400 } });
  await host.setSettings(settings);
  await host.rpc("switchboard.token.set", { token: TOKEN });
  for (const project of [ALPHA, BETA]) host.projects.set(project.projectId, project);
  addAgent(host, "agent-1", { id: ALPHA.projectId, name: ALPHA.name });
  addAgent(host, "agent-3", { id: ALPHA.projectId, name: ALPHA.name });
  const headers = (agentId: string): Record<string, string> => ({
    "content-type": "application/json",
    authorization: `Bearer ${TOKEN}`,
    "x-switchboard-agent": agentId,
    "x-switchboard-badge": badgeOf(host, agentId),
  });
  // A first message of Alpha holds the queue: its agent create does not answer in time.
  host.hang.create = true;
  const first = send(port, { headers: headers("agent-3"), body: JSON.stringify({ to: "Beta", text: "first message, held" }) });
  await waitFor(() => host.ops("agent.create").length === 1, "the first create");
  host.hang.create = false;
  // The second, from agent-1, is identified and waits behind it.
  const second = send(port, { headers: headers("agent-1"), body: JSON.stringify({ to: "Beta", text: "second message, sender archived" }) });
  await waitFor(() => host.ops("agent.refresh").filter((c) => c.id === "agent-1").length === 1, "agent-1 identified");
  // The owner archives agent-1 while its request waits.
  host.agents.get("agent-1")!.archivedAt = "2026-12-05T10:00:01.000Z";
  assert.equal((await first).status, 404);
  const answer = await second;
  const sent = host.ops("agent.send").map((c) => (c.arg as { text: string }).text);
  assert.ok(!sent.some((text) => text.includes("second message, sender archived")), "the archived sender's message was sent");
  assert.equal(answer.status, 404);
});
