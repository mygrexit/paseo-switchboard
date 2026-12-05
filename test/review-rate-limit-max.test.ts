// Review reproduction (Codex, unproven there): the rate counter keeps at most RATE_LIMIT_MAX (1000)
// times per project and refuses only above the setting, so at the highest setting nothing is ever
// refused. Spec "Rate limit": a request over the sending project's hourly limit gets 429.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { FakeProject } from "./harness";
import { NOW, TOKEN, addAgent, badgeOf, freePort, send, start } from "./stage2";

const ALPHA: FakeProject = { projectId: "prj_aaaaaaaaaaaaaaaa", name: "Alpha", rootPath: "/projects/alpha" };
const BETA: FakeProject = { projectId: "prj_bbbbbbbbbbbbbbbb", name: "Beta", rootPath: "/projects/beta" };
const A_TO_B = { fromProject: ALPHA.projectId, toProject: BETA.projectId, provider: "claude", model: "opus", mode: "plan" };

test("at the highest rate limit, 1000 per hour, the 1001st request of a project within the hour gets 429", async (t) => {
  const port = await freePort();
  const settings = { stage2Enabled: true, listenAddress: "127.0.0.1", listenPort: port, pairs: [A_TO_B], rateLimitPerHour: 1000 };
  const { host } = start(t, settings, { now: () => new Date(NOW) });
  await host.setSettings(settings);
  await host.rpc("switchboard.token.set", { token: TOKEN });
  for (const project of [ALPHA, BETA]) host.projects.set(project.projectId, project);
  addAgent(host, "agent-1", { id: ALPHA.projectId, name: ALPHA.name });
  const headers = {
    "content-type": "application/json",
    authorization: `Bearer ${TOKEN}`,
    "x-switchboard-agent": "agent-1",
    "x-switchboard-badge": badgeOf(host, "agent-1"),
  };
  // 1000 identified requests, each counted though refused for its body: the hour's limit is used up.
  for (let i = 1; i <= 1000; i++) {
    const answer = await send(port, { headers, body: "{not json" });
    assert.equal(answer.status, 400, `request ${i}`);
  }
  const over = await send(port, { headers, body: JSON.stringify({ to: "Beta", text: "hello there" }) });
  assert.equal(over.status, 429, "the 1001st request within the hour");
  assert.equal(host.ops("agent.create").length, 0, "no agent created for a request over the limit");
});
