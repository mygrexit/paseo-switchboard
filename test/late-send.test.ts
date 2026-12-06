// A message discarded after its thread record was written, and a send of its framing that Paseo
// completes after the plugin's time limit; issue #42. Paseo cannot cancel a call: the late send may
// still reach the discarded agent. A create that completes after its limit, issue #126: the agent
// appears after the request was refused. Real HTTP requests to 127.0.0.1 on a fake host.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import type { PluginDeps } from "../server/plugin";
import type { FakeProject, Host } from "./harness";
import { TOKEN, addAgent, badgeOf, freePort, send, start, waitFor } from "./stage2";

const ALPHA: FakeProject = { projectId: "prj_aaaaaaaaaaaaaaaa", name: "Alpha", rootPath: "/projects/alpha" };
const BETA: FakeProject = { projectId: "prj_bbbbbbbbbbbbbbbb", name: "Beta", rootPath: "/projects/beta" };
const A_TO_B = { fromProject: ALPHA.projectId, toProject: BETA.projectId, provider: "claude", model: "opus", mode: "plan" };
const RECORD = "switchboard/thread";
/** The time limit for Paseo calls in these tests. */
const LIMIT_MS = 50;

/** Stage 2 on and listening with A → B allowed, a token set, agent-1 in Alpha; a small time limit. */
async function ready(t: TestContext, deps: PluginDeps = {}) {
  const port = await freePort();
  const settings = { stage2Enabled: true, listenAddress: "127.0.0.1", listenPort: port, pairs: [A_TO_B], rateLimitPerHour: 100 };
  const { host } = start(t, settings, { limits: { paseoCallMs: LIMIT_MS }, ...deps });
  await host.setSettings(settings);
  await host.rpc("switchboard.token.set", { token: TOKEN });
  for (const p of [ALPHA, BETA]) host.projects.set(p.projectId, p);
  addAgent(host, "agent-1", { id: ALPHA.projectId, name: ALPHA.name });
  const headers = (agentId: string): Record<string, string> => ({
    "content-type": "application/json",
    authorization: `Bearer ${TOKEN}`,
    "x-switchboard-agent": agentId,
    "x-switchboard-badge": badgeOf(host, agentId),
  });
  /** agent-1 messages Beta. */
  const message = () => send(port, { headers: headers("agent-1"), body: JSON.stringify({ to: "Beta", text: "Can you check the invoice?" }) });
  /** POST /reply as `agentId`. */
  const reply = (agentId: string) => send(port, { path: "/reply", headers: headers(agentId), body: JSON.stringify({ text: "The invoice is fine." }) });
  return { host, settings, message, reply };
}

const archives = (host: Host) => host.ops("agent.archive").map((c) => c.id);

test("a send that settles after the time limit: the agent is archived again once it settled, and that is logged", async (t) => {
  const { host, message } = await ready(t);
  host.late.send = true;
  assert.equal((await message()).status, 404);
  assert.deepEqual(archives(host), ["created-1"]);
  const before = host.logs.length;

  host.releaseSends();
  await waitFor(() => archives(host).length === 2, "the archive after the late send");
  assert.deepEqual(archives(host), ["created-1", "created-1"]);
  await waitFor(() => host.logs.length > before, "the log line");
  const lines = host.logs.slice(before);
  assert.equal(lines.length, 1, lines.join("\n"));
  assert.match(lines[0]!, /created-1/);
  assert.match(lines[0]!, /after the time limit/);
  assert.match(lines[0]!, /archived/);
});

test("if the archive after a late send fails, that is logged with a fixed word and the next message is served", async (t) => {
  const { host, message } = await ready(t);
  host.late.send = true;
  assert.equal((await message()).status, 404);
  const before = host.logs.length;
  host.fail.archiveAgent = true;
  host.releaseSends();
  await waitFor(() => host.logs.length > before, "the log line");
  const lines = host.logs.slice(before);
  assert.equal(lines.length, 1, lines.join("\n"));
  assert.match(lines[0]!, /created-1 .*after the time limit and could not be archived again: error/);
  assert.ok(!lines[0]!.includes("agent archive failed"), lines[0]);

  host.fail.archiveAgent = false;
  host.late.send = false;
  assert.equal((await message()).status, 202);
});

test("an agent create that completes after its time limit: the agent is archived once it appears, and that is logged", async (t) => {
  const { host, message } = await ready(t, { limits: { paseoCallMs: LIMIT_MS, paseoCreateMs: LIMIT_MS } });
  host.late.create = true;
  assert.equal((await message()).status, 404);
  assert.deepEqual(archives(host), [], "no agent yet");
  const before = host.logs.length;

  host.releaseCreates();
  await waitFor(() => archives(host).length === 1, "the archive after the late create");
  assert.deepEqual(archives(host), ["created-1"]);
  assert.ok(host.agents.get("created-1")!.archivedAt, "the agent is archived");
  await waitFor(() => host.logs.length > before, "the log line");
  const lines = host.logs.slice(before);
  assert.equal(lines.length, 1, lines.join("\n"));
  assert.match(lines[0]!, /^switchboard: agent created-1 was created for a message after the time limit and was archived$/);
  assert.deepEqual(host.ops("agent.send"), [], "nothing sent into it");
});

/** The ways a message is discarded after its thread record was written. */
const DISCARDS: Array<{ how: string; arrange(host: Host, settings: Record<string, unknown>): void; settle(host: Host): Promise<void> }> = [
  {
    how: "its send fails",
    arrange: (host) => (host.fail.send = true),
    settle: async () => undefined,
  },
  {
    how: "its send settles after the time limit",
    arrange: (host) => (host.late.send = true),
    settle: async (host) => {
      host.releaseSends();
      await waitFor(() => archives(host).length === 2, "the archive after the late send");
    },
  },
  {
    how: "the pair rule changed before its send",
    arrange: (host, settings) => {
      // The owner changes the rule's mode while the record is written; the pair stays allowed.
      const ref = host.paseo.agents.ref;
      host.paseo.agents.ref = (id: string) => {
        const inner = ref(id);
        return {
          ...inner,
          setMetadata: async (patch: Parameters<typeof inner.setMetadata>[0]) => {
            await inner.setMetadata(patch);
            void host.setSettings({ ...settings, pairs: [{ ...A_TO_B, mode: "default" }] });
          },
        };
      };
    },
    settle: async () => undefined,
  },
];

for (const discard of DISCARDS) {
  test(`after a message is discarded because ${discard.how}, a reply from its agent is refused, even once the agent is open again`, async (t) => {
    const { host, settings, message, reply } = await ready(t);
    discard.arrange(host, settings);
    assert.equal((await message()).status, 404);
    await discard.settle(host);
    // Paseo may open the agent again (what a queued send into an archived agent does is not
    // known): only the missing record keeps it from replying.
    host.agents.get("created-1")!.archivedAt = null;
    host.fail.send = false;
    host.late.send = false;

    assert.equal((await reply("created-1")).status, 404);
    assert.deepEqual(host.ops("agent.send").filter((c) => c.id === "agent-1"), [], "nothing sent to the sender");
  });
}

test("if removing the record fails, the agent is still archived and the log says the record was not removed", async (t) => {
  const { host, message } = await ready(t);
  host.fail.send = true;
  // The first metadata write (the record) succeeds, every later one (its removal) fails.
  const ref = host.paseo.agents.ref;
  host.paseo.agents.ref = (id: string) => {
    const inner = ref(id);
    return {
      ...inner,
      setMetadata: async (patch: Parameters<typeof inner.setMetadata>[0]) => {
        await inner.setMetadata(patch);
        host.fail.setMetadata = new Error("Paseo said ACME-ERR");
      },
    };
  };
  const before = host.logs.length;
  assert.equal((await message()).status, 404);
  assert.deepEqual(archives(host), ["created-1"]);
  assert.ok(host.agents.get("created-1")!.archivedAt, "the agent is archived");
  const line = host.logs.slice(before).find((l) => l.includes("(send-failed)"));
  assert.ok(line, host.logs.join("\n"));
  assert.match(line, /thread record of agent created-1 not removed/);
  assert.match(line, /agent created-1 archived/);
  assert.ok(!line.includes("ACME-ERR"), line);
});

test("the record is removed before the agent is archived", async (t) => {
  const { host, message } = await ready(t);
  host.fail.send = true;
  assert.equal((await message()).status, 404);
  const steps = host.calls
    .filter((c) => c.id === "created-1" && (c.op === "agent.archive" || c.op === "agent.setMetadata"))
    .map((c) => (c.op === "agent.archive" ? "archive" : c.arg));
  assert.deepEqual(steps.slice(1), [{ [RECORD]: null }, "archive"]);
});
