// Every effect (GLOSSARY "Effect": creating an agent, sending a text into one, creating a schedule) is
// decided again on the settings as saved right before it; issue #41. Real HTTP requests to
// 127.0.0.1 on a fake host; the owner changes the settings while a request waits in its project's
// queue or while its turn is under way.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import type { PluginDeps } from "../server/plugin";
import type { FakeProject, Host } from "./harness";
import { TOKEN, addAgent, badgeOf, freePort, listening, send, start, waitFor } from "./stage2";
import { creates, pending, ready as readyStage3, refusedWithoutCli } from "./stage3";

const ALPHA: FakeProject = { projectId: "prj_aaaaaaaaaaaaaaaa", name: "Alpha", rootPath: "/projects/alpha" };
const BETA: FakeProject = { projectId: "prj_bbbbbbbbbbbbbbbb", name: "Beta", rootPath: "/projects/beta" };
const A_TO_B = { fromProject: ALPHA.projectId, toProject: BETA.projectId, provider: "claude", model: "opus", mode: "plan" };

// Regression test from the issue body: a message queued behind a slow one must not be delivered once
// stage 2 is turned off.
test("no message is delivered once the owner turned stage 2 off", async (t) => {
  const port = await freePort();
  const settings = { stage2Enabled: true, listenAddress: "127.0.0.1", listenPort: port, pairs: [A_TO_B] };
  const { host } = start(t, settings, { limits: { paseoCreateMs: 500 } });
  await host.setSettings(settings);
  await host.rpc("switchboard.token.set", { token: TOKEN });
  for (const p of [ALPHA, BETA]) host.projects.set(p.projectId, p);
  addAgent(host, "agent-1", { id: ALPHA.projectId, name: ALPHA.name });
  const post = (text: string) =>
    send(port, {
      headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}`, "x-switchboard-agent": "agent-1", "x-switchboard-badge": badgeOf(host, "agent-1") },
      body: JSON.stringify({ to: "Beta", text }),
    }).catch(() => null);

  host.hang.create = true;
  const first = post("first");
  await waitFor(() => host.ops("agent.create").length === 1, "first create");
  const second = post("second, queued");
  await new Promise((r) => setTimeout(r, 100));
  // The owner turns stage 2 off; the pair rule stays saved.
  await host.setSettings({ ...settings, stage2Enabled: false });
  await waitFor(async () => !(await listening(port)), "listener closed");
  host.hang.create = false;
  await first;
  await second;
  await new Promise((r) => setTimeout(r, 1500));
  const sent = host.ops("agent.send").map((c) => (c.arg as { text: string }).text);
  assert.deepEqual(sent.filter((s) => s.includes("second, queued")), [], `delivered after stage 2 off: ${sent.length} send(s)`);
});

/**
 * Stage 2 on and listening with A → B allowed, a token set, agent-1 in Alpha. `post` sends as
 * agent-1 (or another agent) and resolves to null when the listener closed the connection.
 */
async function ready(t: TestContext, over: Record<string, unknown> = {}, deps: PluginDeps = {}) {
  const port = await freePort();
  const settings = { stage2Enabled: true, listenAddress: "127.0.0.1", listenPort: port, pairs: [A_TO_B], rateLimitPerHour: 100, ...over };
  const { host } = start(t, settings, deps);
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
  const post = (body: unknown, path = "/message", agentId = "agent-1") =>
    send(port, { path, headers: headers(agentId), body: JSON.stringify(body) }).catch(() => null);
  /** The body every identity refusal gets. */
  const refusal = async () => (await send(port, { headers: { authorization: "Bearer wrong-token" }, body: "{}" })).body;
  /** Runs `change` once Paseo created an agent, before the create call answers. */
  const duringCreate = (change: () => void) => {
    const create = host.paseo.agents.create;
    host.paseo.agents.create = async (options: unknown) => {
      const made = await create(options);
      change();
      return made;
    };
  };
  return { host, port, settings, post, refusal, duringCreate };
}

/** The texts sent into any agent. */
const sentTexts = (host: Host) => host.ops("agent.send").map((c) => (c.arg as { text: string }).text);
const archivedIds = (host: Host) => host.ops("agent.archive").map((c) => c.id);

test("stage 2 turned off while a message's agent is being created: no text is sent and the agent is discarded", async (t) => {
  const { host, settings, post, duringCreate } = await ready(t);
  // Stored at once; the listener closes in the background.
  duringCreate(() => void host.setSettings({ ...settings, stage2Enabled: false }));
  await post({ to: "Beta", text: "hello while stage 2 goes off" });
  await waitFor(() => host.agents.get("created-1")?.archivedAt != null, "created agent discarded");
  assert.equal(host.ops("agent.create").length, 1);
  assert.deepEqual(sentTexts(host), [], "no text sent");
  assert.deepEqual(archivedIds(host), ["created-1"]);
});

test("a pair removed during a message's turn: no text is sent, the agent is discarded and the answer is the common 404", async (t) => {
  const { host, settings, post, refusal, duringCreate } = await ready(t);
  duringCreate(() => void host.setSettings({ ...settings, pairs: [] }));
  const answer = await post({ to: "Beta", text: "hello after the pair went" });
  assert.equal(answer?.status, 404);
  assert.equal(answer?.body, await refusal());
  assert.deepEqual(sentTexts(host), [], "no text sent");
  assert.deepEqual(archivedIds(host), ["created-1"]);
  assert.ok(host.logs.some((line) => line.includes("(pair-not-allowed)")), "the log line names the reason");
});

test("a pair whose mode changed during a message's turn: the agent created under the old rule gets no text", async (t) => {
  const { host, settings, post, duringCreate } = await ready(t);
  duringCreate(() => void host.setSettings({ ...settings, pairs: [{ ...A_TO_B, mode: "bypassPermissions" }] }));
  const answer = await post({ to: "Beta", text: "hello under the old rule" });
  assert.equal(answer?.status, 404);
  assert.deepEqual(sentTexts(host), [], "no text sent");
  assert.deepEqual(archivedIds(host), ["created-1"]);
});

test("stage 2 turned off before a queued reply's turn: the reply is not sent", async (t) => {
  const { host, port, settings, post } = await ready(t, {}, { limits: { paseoCallMs: 500 } });
  const opened = await post({ to: "Beta", text: "Can you check the invoice?" });
  assert.equal(opened?.status, 202);
  const holder = JSON.parse(opened!.body).thread as string;
  // The first reply hangs in its send; the second waits behind it in Beta's queue.
  host.hang.send = true;
  const first = post({ text: "first reply, hangs" }, "/reply", holder);
  await waitFor(() => host.ops("agent.send").some((c) => c.id === "agent-1"), "first reply send");
  const second = post({ text: "second reply, queued" }, "/reply", holder);
  await new Promise((r) => setTimeout(r, 100));
  await host.setSettings({ ...settings, stage2Enabled: false });
  await waitFor(async () => !(await listening(port)), "listener closed");
  host.hang.send = false;
  await first;
  await second;
  await new Promise((r) => setTimeout(r, 1000));
  assert.deepEqual(sentTexts(host).filter((s) => s.includes("second reply, queued")), [], "reply sent after stage 2 off");
});

test("the project's stage-3 switch turned off before paseo schedule create: no CLI create", async (t) => {
  const { host, port, cli, create, settle } = await readyStage3(t);
  const list = host.paseo.projects.list;
  // The project list is the last Paseo call before the CLI create.
  host.paseo.projects.list = async () => {
    void settle({ agentSchedules: {} });
    return list();
  };
  await refusedWithoutCli(cli, await create(), 404, "stage 3 switched off during the turn", port);
  assert.deepEqual(creates(cli), []);
});

test("settings unreadable at the effect: no agent create, no message send, no reply send, no CLI create", async (t) => {
  await t.test("before the agent create", async (t) => {
    const { host, post, refusal } = await ready(t);
    const list = host.paseo.projects.list;
    host.paseo.projects.list = async () => {
      const listed = await list();
      host.fail.settingsRead = true;
      return listed;
    };
    const answer = await post({ to: "Beta", text: "hello into unknown settings" });
    assert.equal(answer?.status, 404);
    assert.equal(answer?.body, await refusal());
    assert.deepEqual(host.ops("agent.create"), [], "no agent created");
  });
  await t.test("before the message send", async (t) => {
    const { host, post, duringCreate } = await ready(t);
    duringCreate(() => (host.fail.settingsRead = true));
    const answer = await post({ to: "Beta", text: "hello into unknown settings" });
    assert.equal(answer?.status, 404);
    assert.deepEqual(sentTexts(host), [], "no text sent");
    assert.deepEqual(archivedIds(host), ["created-1"]);
  });
  await t.test("before the message send, a read over its time limit", async (t) => {
    const { host, post, duringCreate } = await ready(t, {}, { limits: { paseoCallMs: 300 } });
    duringCreate(() => (host.hang.settingsRead = true));
    const answer = await post({ to: "Beta", text: "hello into a hung read" });
    assert.equal(answer?.status, 404);
    assert.deepEqual(sentTexts(host), [], "no text sent");
    assert.deepEqual(archivedIds(host), ["created-1"]);
  });
  await t.test("before the reply send", async (t) => {
    const { host, post } = await ready(t);
    const opened = await post({ to: "Beta", text: "Can you check the invoice?" });
    const holder = JSON.parse(opened!.body).thread as string;
    const before = sentTexts(host).length;
    // The count is the last Paseo call before the reply's send.
    const ref = host.paseo.agents.ref;
    host.paseo.agents.ref = (id: string) => {
      const agent = ref(id);
      return {
        ...agent,
        async setMetadata(patch: Parameters<typeof agent.setMetadata>[0]) {
          await agent.setMetadata(patch);
          host.fail.settingsRead = true;
        },
      };
    };
    const answer = await post({ text: "reply into unknown settings" }, "/reply", holder);
    assert.equal(answer?.status, 404);
    assert.equal(sentTexts(host).length, before, "no reply sent");
  });
  await t.test("before paseo schedule create", async (t) => {
    const { host, port, cli, create } = await readyStage3(t);
    const list = host.paseo.projects.list;
    host.paseo.projects.list = async () => {
      const listed = await list();
      host.fail.settingsRead = true;
      return listed;
    };
    await refusedWithoutCli(cli, await create(), 404, "settings unreadable before the CLI create", port);
  });
});

/** Archives `archived` right after each metadata write, as the owner (or a project removal) could. */
function archiveAfterRecordWrite(host: Host, archived: (id: string) => string) {
  const ref = host.paseo.agents.ref;
  host.paseo.agents.ref = (id: string) => {
    const agent = ref(id);
    return {
      ...agent,
      async setMetadata(patch: Parameters<typeof agent.setMetadata>[0]) {
        await agent.setMetadata(patch);
        host.agents.get(archived(id))!.archivedAt ??= "2026-12-05T11:00:00.000Z";
      },
    };
  };
}

// Found by the request model (#46): the recipient of a send was last looked at before the record
// write; archived in between, it still got the text. The recipient is looked at again right before
// the settings read of the send.
test("a message's agent archived while its record is written gets no text, and the answer is the common 404", async (t) => {
  const { host, post, refusal } = await ready(t);
  archiveAfterRecordWrite(host, (id) => id);
  const answer = await post({ to: "Beta", text: "hello into an archived agent" });
  assert.equal(answer?.status, 404);
  assert.equal(answer?.body, await refusal());
  assert.deepEqual(sentTexts(host), [], "no text sent");
  assert.ok(host.logs.some((line) => line.includes("(recipient-gone)")), "the log line names the reason");
});

test("a reply whose original chat is archived while the reply is counted is discarded, not sent", async (t) => {
  const { host, post } = await ready(t);
  const opened = await post({ to: "Beta", text: "Can you check the invoice?" });
  const holder = JSON.parse(opened!.body).thread as string;
  const before = sentTexts(host).length;
  archiveAfterRecordWrite(host, () => "agent-1");
  const answer = await post({ text: "reply into an archived chat" }, "/reply", holder);
  // As for a chat archived before the reply: accepted, counted and discarded.
  assert.equal(answer?.status, 202);
  assert.equal(sentTexts(host).length, before, "no reply sent");
  assert.equal((host.agents.get(holder)!.metadata["switchboard/thread"] as { replies: number }).replies, 1, "the reply stays counted");
  assert.ok(host.logs.some((line) => line.includes("reply discarded, the original chat agent-1 is archived")));
});

// Issue #97: a send's recipient must also still be placed where the pair rule names it: the
// message's agent in the target project, the chat that sent the message in the sending project.

/** A project no pair rule names. */
const GAMMA = "prj_cccccccccccccccc";

/** Runs `change(id)` right after each metadata write on agent `id`. */
function afterRecordWrite(host: Host, change: (id: string) => void) {
  const ref = host.paseo.agents.ref;
  host.paseo.agents.ref = (id: string) => {
    const agent = ref(id);
    return {
      ...agent,
      async setMetadata(patch: Parameters<typeof agent.setMetadata>[0]) {
        await agent.setMetadata(patch);
        change(id);
      },
    };
  };
}

/** Ways Paseo can stop placing `agentId` in its project: in another one, or in none. */
const displacements: Array<[string, (host: Host, agentId: string) => void]> = [
  ["placed in a project no pair rule names", (host, id) => Object.assign(host.workspaces.get(host.agents.get(id)!.workspaceId!)!, { projectId: GAMMA, projectName: "Gamma" })],
  ["left without a placement", (host, id) => void host.workspaces.delete(host.agents.get(id)!.workspaceId!)],
];

test("a message's agent no longer placed in the target project after its record write gets no text and is discarded", async (t) => {
  for (const [what, displace] of displacements) {
    await t.test(what, async (t) => {
      const { host, post, refusal } = await ready(t);
      afterRecordWrite(host, (id) => {
        if (id !== "agent-1") displace(host, id);
      });
      const answer = await post({ to: "Beta", text: `hello into an agent ${what}` });
      assert.equal(answer?.status, 404);
      assert.equal(answer?.body, await refusal());
      assert.deepEqual(sentTexts(host), [], "no text sent");
      const made = host.ops("agent.create").length;
      assert.equal(made, 1);
      const agent = [...host.agents.values()].find((a) => a.id !== "agent-1")!;
      assert.notEqual(agent.archivedAt, null, "the message's agent is archived");
      assert.equal(agent.metadata["switchboard/thread"] ?? null, null, "its thread record is removed");
      assert.ok(host.logs.some((line) => line.includes("(recipient-moved)")), "the log line names the reason");
    });
  }
});

test("a reply whose original chat stops being placed in the sending project while the reply is counted: 404, nothing sent, it stays counted", async (t) => {
  for (const [what, displace] of displacements) {
    await t.test(what, async (t) => {
      const { host, post, refusal } = await ready(t);
      const opened = await post({ to: "Beta", text: "Can you check the invoice?" });
      const holder = JSON.parse(opened!.body).thread as string;
      const before = sentTexts(host).length;
      afterRecordWrite(host, (id) => {
        if (id === holder) displace(host, "agent-1");
      });
      const answer = await post({ text: `a reply into a chat ${what}` }, "/reply", holder);
      assert.equal(answer?.status, 404);
      assert.equal(answer?.body, await refusal());
      assert.equal(sentTexts(host).length, before, "no reply sent");
      assert.equal((host.agents.get(holder)!.metadata["switchboard/thread"] as { replies: number }).replies, 1, "the reply stays counted");
      assert.ok(host.logs.some((line) => line.includes("(recipient-moved)")), "the log line names the reason");
    });
  }
});

// Found by the request model (#46): a request whose settings read before its effect was still under
// way when the plugin stopped went on to the effect after the stop, next to the plugin started anew
// (Paseo ends the old process only seconds later). A stopped plugin reaches no effect.
test("a request under way when the plugin stops reaches no effect", async (t) => {
  await t.test("no paseo schedule create", async (t) => {
    const { host, cli, create, stop } = await readyStage3(t);
    const list = host.paseo.projects.list;
    // The project list is the last Paseo call before the settings read of the CLI create.
    host.paseo.projects.list = async () => {
      const listed = await list();
      host.hang.settingsRead = true;
      return listed;
    };
    const answer = create().catch(() => null);
    await waitFor(() => host.ops("projects.list").length === 1, "the request reached its settings read");
    await stop();
    host.hang.settingsRead = false;
    host.releaseSettingsReads();
    await answer;
    await new Promise((r) => setTimeout(r, 200));
    assert.deepEqual(creates(cli), [], "no CLI create after the stop");
  });
  await t.test("no agent create", async (t) => {
    const { host, headers, port, stop } = await readyStage3(t, { pairs: [A_TO_B] });
    const list = host.paseo.projects.list;
    // The project list is the last Paseo call before the settings read of the agent create.
    host.paseo.projects.list = async () => {
      const listed = await list();
      host.hang.settingsRead = true;
      return listed;
    };
    const answer = send(port, { headers: headers("agent-1"), body: JSON.stringify({ to: "Beta", text: "hello across a stop" }) }).catch(() => null);
    await waitFor(() => host.ops("projects.list").length === 1, "the request reached its settings read");
    await stop();
    host.hang.settingsRead = false;
    host.releaseSettingsReads();
    await answer;
    await new Promise((r) => setTimeout(r, 200));
    assert.deepEqual(host.ops("agent.create"), [], "no agent created after the stop");
  });
});

// Issue #86: the sender is looked up again before every effect (GLOSSARY "Sender": it must exist, not
// be archived and have a placement, here still the project it was identified in).

/** Runs `change` after the project list answered: the last Paseo call before the first effect's gate. */
function afterProjectList(host: Host, change: () => void) {
  const list = host.paseo.projects.list;
  host.paseo.projects.list = async () => {
    const listed = await list();
    change();
    return listed;
  };
}

test("a sender that is no longer the identified one before the agent create: no agent is created, the answer is the common 404", async (t) => {
  const cases: Array<{ what: string; reason: string; change(host: Host): void }> = [
    {
      what: "moved to another project",
      reason: "sender-moved",
      change: (host) => Object.assign(host.workspaces.get("ws-agent-1")!, { projectId: BETA.projectId, projectName: BETA.name }),
    },
    { what: "without a placement", reason: "sender-moved", change: (host) => void host.workspaces.delete("ws-agent-1") },
    { what: "unknown to Paseo", reason: "sender-unknown", change: (host) => void host.agents.delete("agent-1") },
    { what: "archived", reason: "sender-archived", change: (host) => void (host.agents.get("agent-1")!.archivedAt = "2026-12-05T10:00:01.000Z") },
  ];
  for (const { what, reason, change } of cases) {
    await t.test(what, async (t) => {
      const { host, post, refusal } = await ready(t);
      afterProjectList(host, () => change(host));
      const answer = await post({ to: "Beta", text: `hello from a sender ${what}` });
      assert.equal(answer?.status, 404);
      assert.equal(answer?.body, await refusal());
      assert.deepEqual(host.ops("agent.create"), [], "no agent created");
      assert.deepEqual(sentTexts(host), [], "no text sent");
      assert.ok(host.logs.some((line) => line.includes(`(${reason}); refused before the agent create`)), "the log line names the reason and the effect");
    });
  }
});

test("a sender lookup that fails or runs over its time limit before the agent create: no agent is created", async (t) => {
  await t.test("the lookup fails", async (t) => {
    const { host, post, refusal } = await ready(t);
    afterProjectList(host, () => (host.fail.refresh = true));
    const answer = await post({ to: "Beta", text: "hello into a failed lookup" });
    host.fail.refresh = false;
    assert.equal(answer?.status, 404);
    assert.equal(answer?.body, await refusal());
    assert.deepEqual(host.ops("agent.create"), [], "no agent created");
  });
  await t.test("the lookup runs over its time limit", async (t) => {
    const { host, post, refusal } = await ready(t, {}, { limits: { paseoCallMs: 300 } });
    afterProjectList(host, () => (host.hang.refresh = true));
    const answer = await post({ to: "Beta", text: "hello into a hung lookup" });
    host.hang.refresh = false;
    assert.equal(answer?.status, 404);
    assert.equal(answer?.body, await refusal());
    assert.deepEqual(host.ops("agent.create"), [], "no agent created");
  });
});

test("a sender archived while its message's agent is created: no record is written, no text is sent and the agent is discarded", async (t) => {
  const { host, post, refusal, duringCreate } = await ready(t);
  duringCreate(() => (host.agents.get("agent-1")!.archivedAt = "2026-12-05T10:00:01.000Z"));
  const answer = await post({ to: "Beta", text: "hello from a sender archived meanwhile" });
  assert.equal(answer?.status, 404);
  assert.equal(answer?.body, await refusal());
  assert.deepEqual(sentTexts(host), [], "no text sent");
  assert.deepEqual(archivedIds(host), ["created-1"]);
  assert.ok(host.logs.some((line) => line.includes("(sender-archived); refused before the thread record write")), "the log line names the reason and the effect");
});

test("a replying agent archived while its reply is counted: the reply is not sent and the answer is the common 404", async (t) => {
  const { host, post, refusal } = await ready(t);
  const opened = await post({ to: "Beta", text: "Can you check the invoice?" });
  const holder = JSON.parse(opened!.body).thread as string;
  const before = sentTexts(host).length;
  // The count is the last Paseo call before the reply's send; the holder is the reply's sender.
  archiveAfterRecordWrite(host, (id) => id);
  const answer = await post({ text: "reply from an archived holder" }, "/reply", holder);
  assert.equal(answer?.status, 404);
  assert.equal(answer?.body, await refusal());
  assert.equal(sentTexts(host).length, before, "no reply sent");
  assert.equal((host.agents.get(holder)!.metadata["switchboard/thread"] as { replies: number }).replies, 1, "the reply stays counted");
  assert.ok(host.logs.some((line) => line.includes("(sender-archived); refused before the reply send")), "the log line names the reason and the effect");
});

test("a replying agent and its original chat both archived while the reply is counted: refused, not answered as a dropped reply", async (t) => {
  const { host, post, refusal } = await ready(t);
  const opened = await post({ to: "Beta", text: "Can you check the invoice?" });
  const holder = JSON.parse(opened!.body).thread as string;
  const before = sentTexts(host).length;
  archiveAfterRecordWrite(host, (id) => id);
  archiveAfterRecordWrite(host, () => "agent-1");
  const answer = await post({ text: "reply between two archived agents" }, "/reply", holder);
  assert.equal(answer?.status, 404);
  assert.equal(answer?.body, await refusal());
  assert.equal(sentTexts(host).length, before, "no reply sent");
});

test("a sender archived before paseo schedule create: no pending clean-up is written and the CLI is not called", async (t) => {
  const { host, port, cli, create } = await readyStage3(t);
  afterProjectList(host, () => (host.agents.get("agent-1")!.archivedAt = "2026-12-05T10:00:01.000Z"));
  await refusedWithoutCli(cli, await create(), 404, "the sender was archived during the turn", port);
  assert.deepEqual(pending(host), [], "no pending clean-up");
  assert.ok(host.logs.some((line) => line.includes("(sender-archived); refused before paseo schedule create")), "the log line names the reason and the effect");
});
