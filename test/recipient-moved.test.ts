// Standards review: CODING_STANDARDS, Blockers: "An agent reaches more than the rules allow: ... a pair
// that is not enabled", and "Bound state". The effect gate looks the sender up again and refuses one
// placed in another project (GLOSSARY "Sender"). It looks a send's recipient up through the same
// lookup, which returns the recipient's placement too, but only asks whether it is open: a text goes
// into an agent that Paseo now places in a project no pair rule names.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import type { FakeProject, Host } from "./harness";
import { TOKEN, addAgent, badgeOf, freePort, send, start } from "./stage2";

const ALPHA: FakeProject = { projectId: "prj_aaaaaaaaaaaaaaaa", name: "Alpha", rootPath: "/projects/alpha" };
const BETA: FakeProject = { projectId: "prj_bbbbbbbbbbbbbbbb", name: "Beta", rootPath: "/projects/beta" };
/** A project no pair rule names. */
const GAMMA: FakeProject = { projectId: "prj_cccccccccccccccc", name: "Gamma", rootPath: "/projects/gamma" };
const A_TO_B = { fromProject: ALPHA.projectId, toProject: BETA.projectId, provider: "claude", model: "opus", mode: "plan" };

async function ready(t: TestContext) {
  const port = await freePort();
  const settings = { stage2Enabled: true, listenAddress: "127.0.0.1", listenPort: port, pairs: [A_TO_B], rateLimitPerHour: 100 };
  const { host } = start(t, settings);
  await host.setSettings(settings);
  await host.rpc("switchboard.token.set", { token: TOKEN });
  for (const p of [ALPHA, BETA, GAMMA]) host.projects.set(p.projectId, p);
  addAgent(host, "agent-1", { id: ALPHA.projectId, name: ALPHA.name });
  const post = (body: unknown, path = "/message", agentId = "agent-1") =>
    send(port, {
      path,
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${TOKEN}`,
        "x-switchboard-agent": agentId,
        "x-switchboard-badge": badgeOf(host, agentId),
      },
      body: JSON.stringify(body),
    });
  return { host, post };
}

/** Paseo now places `agentId` in Gamma, as the existing "sender moved" cases model a move. */
function moveToGamma(host: Host, agentId: string) {
  const workspaceId = host.agents.get(agentId)!.workspaceId!;
  Object.assign(host.workspaces.get(workspaceId)!, { projectId: GAMMA.projectId, projectName: GAMMA.name });
}

const sentInto = (host: Host, agentId: string) => host.ops("agent.send").filter((c) => c.id === agentId).map((c) => (c.arg as { text: string }).text);

test("a reply whose original chat Paseo now places in a project without a pair rule is not sent into it", async (t) => {
  const { host, post } = await ready(t);
  const opened = await post({ to: "Beta", text: "Can you check the invoice?" });
  assert.equal(opened.status, 202);
  const holder = JSON.parse(opened.body).thread as string;
  moveToGamma(host, "agent-1");
  await post({ text: "reply for a chat that moved away" }, "/reply", holder);
  assert.deepEqual(sentInto(host, "agent-1"), [], "Beta's agent reached an agent in Gamma; no rule enables Beta and Gamma");
});

test("a message's agent that Paseo places elsewhere while its record is written gets no text", async (t) => {
  const { host, post } = await ready(t);
  const ref = host.paseo.agents.ref;
  host.paseo.agents.ref = (id: string) => {
    const agent = ref(id);
    return {
      ...agent,
      async setMetadata(patch: Parameters<typeof agent.setMetadata>[0]) {
        await agent.setMetadata(patch);
        // After the placement check and the record write, before the send's gate.
        if (id !== "agent-1" && patch["switchboard/thread"] != null) moveToGamma(host, id);
      },
    };
  };
  await post({ to: "Beta", text: "hello into an agent that moved" });
  const created = host.ops("agent.create").length;
  assert.equal(created, 1);
  const texts = host.ops("agent.send").map((c) => (c.arg as { text: string }).text);
  assert.deepEqual(texts, [], "the text went into an agent Paseo no longer places in Beta");
});
