// Every write is decided by reads that begin after the plugin's last other call before it, by the
// same decision as the flow's first one, in full (issue #104, CODING_STANDARDS.md "Fresh decision").
// Each test changes what a write's decision reads while another call of the same flow is under way:
// a write that acts on a decision made before that call does what the change forbids.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import type { PluginDeps } from "../server/plugin";
import { answer, prompt, type FakeProject, type Host } from "./harness";
import { addRun, archivedWorkspaces, duringMarkerWrite, start as startStage1, turnAfter } from "./runs";
import { TOKEN, addAgent, badgeOf, freePort, send, start, waitFor } from "./stage2";
import { ALPHA, VALID, alphaWith, callsOf, creates, identityRefusal, ready as readyStage3, recordedIds } from "./stage3";

// ---- stage 1 ----

test("a schedule disabled while a report run's marker is written: no push for the report", async (t) => {
  const host = startStage1(t);
  const run = addRun(host, { says: "2 deadline" });
  duringMarkerWrite(host, () => void host.setSettings({ schedules: [] }));
  await host.fire("agent.turn.after", turnAfter(run));
  assert.deepEqual(host.notifications, [], "pushed although the schedule was no longer enabled");
});

test("push turned off while a report run's marker is written: no push", async (t) => {
  const host = startStage1(t);
  const run = addRun(host, { says: "2 deadline" });
  duringMarkerWrite(host, () => void host.setSettings({ schedules: [{ scheduleId: "sched-1", push: false }] }));
  await host.fire("agent.turn.after", turnAfter(run));
  assert.deepEqual(host.notifications, [], "pushed although the owner turned the push off");
});

test("a schedule disabled while a silent run is archived: its workspace is not archived", async (t) => {
  const host = startStage1(t);
  const run = addRun(host);
  const ref = host.paseo.agents.ref;
  host.paseo.agents.ref = (id: string) => {
    const handle = ref(id);
    const archive = handle.archive;
    handle.archive = async () => {
      void host.setSettings({ schedules: [] });
      return archive();
    };
    return handle;
  };
  await host.fire("agent.turn.after", turnAfter(run));
  assert.deepEqual(archivedWorkspaces(host), [], "workspace archived although the schedule was no longer enabled");
  assert.ok(host.logs.some((line) => line.includes("workspace not archived") && line.includes("(schedule-not-enabled)")), host.logs.join("\n"));
});

// Paseo reloads an archived agent in history mode for a timeline read and rebuilds its timeline from
// the provider's history: turn IDs may differ, and the provider may not replay it at all. The run's
// timeline, read before its archive, stands for the decision before the workspace archive.
test("a silent run whose timeline Paseo rebuilds after its archive: its workspace is still archived", async (t) => {
  const rebuilt: Array<[string, (host: ReturnType<typeof startStage1>) => void]> = [
    ["with another turn ID", (host) => void (host.agents.get("run-1")!.timeline = [prompt("Write the status report.", "t9"), answer("silent", "t9")])],
    ["not at all: the read fails", (host) => void (host.agents.get("run-1")!.timeline = "unreadable")],
  ];
  for (const [what, rebuild] of rebuilt) {
    await t.test(what, async (t) => {
      const host = startStage1(t);
      const run = addRun(host);
      const ref = host.paseo.agents.ref;
      host.paseo.agents.ref = (id: string) => {
        const handle = ref(id);
        const archive = handle.archive;
        handle.archive = async () => {
          const archived = await archive();
          rebuild(host);
          return archived;
        };
        return handle;
      };
      await host.fire("agent.turn.after", turnAfter(run));
      assert.deepEqual(archivedWorkspaces(host), ["ws-run-1"], host.logs.join("\n"));
      assert.equal(host.ops("agent.timeline").length, 2, "the timeline is read before the marker and before the run's archive only");
    });
  }
});

// ---- stage 2 ----

const BETA: FakeProject = { projectId: "prj_bbbbbbbbbbbbbbbb", name: "Beta", rootPath: "/projects/beta" };
const A_TO_B = { fromProject: ALPHA.projectId, toProject: BETA.projectId, provider: "claude", model: "opus", mode: "plan" };

/** Stage 2 on and listening with A → B allowed, a token set, agent-1 in Alpha. */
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
  /** Runs `change` once Paseo created an agent, before the create call answers. */
  const duringCreate = (change: () => void) => {
    const create = host.paseo.agents.create;
    host.paseo.agents.create = async (options: unknown) => {
      const made = await create(options);
      change();
      return made;
    };
  };
  return { host, settings, post, duringCreate };
}

const sentTexts = (host: Host) => host.ops("agent.send").map((c) => (c.arg as { text: string }).text);
const recordWrites = (host: Host, id: string) =>
  host.ops("agent.setMetadata").filter((c) => c.id === id && (c.arg as Record<string, unknown>)["switchboard/thread"] != null);

test("a sender archived while its message's agent is created: no thread record is written into that agent", async (t) => {
  const { host, post, duringCreate } = await ready(t);
  duringCreate(() => (host.agents.get("agent-1")!.archivedAt = "2026-12-05T10:00:01.000Z"));
  const answer = await post({ to: "Beta", text: "hello from a sender archived meanwhile" });
  assert.equal(answer?.status, 404);
  assert.deepEqual(recordWrites(host, "created-1"), [], "a thread record was written for an archived sender");
  assert.equal(host.agents.get("created-1")?.archivedAt != null, true, "the agent is discarded");
});

test("the target project renamed while its message's agent is created: no text is sent, the agent is discarded", async (t) => {
  const { host, post, duringCreate } = await ready(t);
  duringCreate(() => host.projects.set(BETA.projectId, { ...BETA, name: "Beta Two" }));
  const answer = await post({ to: "Beta", text: "hello to a project that was renamed" });
  assert.equal(answer?.status, 404);
  assert.deepEqual(sentTexts(host), [], "the text went to a project the request no longer names");
  assert.equal(host.agents.get("created-1")?.archivedAt != null, true, "the agent is discarded");
});

test("the rate limit lowered while a message's agent is created: no text is sent", async (t) => {
  const { host, settings, post, duringCreate } = await ready(t);
  assert.equal((await post({ to: "Beta", text: "first message, within the limit" }))?.status, 202);
  duringCreate(() => void host.setSettings({ ...settings, rateLimitPerHour: 1 }));
  const answer = await post({ to: "Beta", text: "second message, over the lowered limit" });
  assert.equal(answer?.status, 429);
  assert.deepEqual(
    sentTexts(host).filter((text) => text.includes("second message")),
    [],
    "sent although the project is over the limit the owner set",
  );
});

test("a replying agent archived while its reply waits in its project's queue: the reply is not counted", async (t) => {
  const { host, post } = await ready(t, {}, { limits: { paseoCallMs: 500 } });
  const opened = await post({ to: "Beta", text: "Can you check the invoice?" });
  const holder = JSON.parse(opened!.body).thread as string;
  // The first reply holds Beta's queue in its send.
  host.hang.send = true;
  const first = post({ text: "first reply, held in its send" }, "/reply", holder);
  await waitFor(() => host.ops("agent.send").some((c) => c.id === "agent-1"), "first reply send");
  const looked = host.ops("agent.refresh").filter((c) => c.id === holder).length;
  const second = post({ text: "second reply, holder archived" }, "/reply", holder);
  await waitFor(() => host.ops("agent.refresh").filter((c) => c.id === holder).length > looked, "second reply identified");
  host.agents.get(holder)!.archivedAt = "2026-12-05T10:00:01.000Z";
  host.hang.send = false;
  await first;
  const answer = await second;
  assert.equal(answer?.status, 404);
  const record = host.agents.get(holder)!.metadata["switchboard/thread"] as { replies: number };
  assert.equal(record.replies, 1, "the refused reply was counted");
});

// ---- stage 3 ----

/**
 * Alpha with one recorded agent schedule (a0000001) and a pending clean-up of a create that never
 * answered, so the project's next stage-3 request first looks for left-behind schedules. Every `ls`
 * after that answers late, while the test changes something.
 */
async function withPendingLook(t: TestContext) {
  const stage3 = await readyStage3(t, {}, { limits: { cliMs: 400 } });
  const { create, cli } = stage3;
  assert.equal((await create()).status, 202);
  cli.answer("create", { kind: "hang" });
  assert.equal((await create({ ...VALID, cron: "0 18 * * *" })).status, 404);
  cli.answer("create", { kind: "paseo" });
  cli.answer("ls", { kind: "paseo", delayMs: 300 });
  /** Runs `change` while the look's `ls` is under way. */
  const duringLook = async (request: Promise<{ status: number; body: string }>, change: () => unknown) => {
    const lists = callsOf(cli, "ls").length;
    await waitFor(() => callsOf(cli, "ls").length > lists, "the look's ls");
    await change();
    return request;
  };
  return { ...stage3, duringLook };
}

test("stage 3 turned off during the look for left-behind schedules of a DELETE /schedules/<id>: no CLI delete, 404", async (t) => {
  const { host, port, cli, remove, settle, duringLook } = await withPendingLook(t);
  const answer = await duringLook(remove("a0000001"), () => settle({ agentSchedules: {} }));
  assert.equal(answer.status, 404);
  assert.equal(answer.body, (await identityRefusal(port)).body);
  assert.deepEqual(callsOf(cli, "delete"), [], "deleted although stage 3 was off");
  assert.deepEqual(recordedIds(host), ["a0000001"]);
});

test("the sender archived during the look for left-behind schedules of a DELETE /schedules/<id>: no CLI delete, 404", async (t) => {
  const { host, cli, remove, duringLook } = await withPendingLook(t);
  const answer = await duringLook(remove("a0000001"), () => (host.agents.get("agent-1")!.archivedAt = "2026-12-05T10:00:01.000Z"));
  assert.equal(answer.status, 404);
  assert.deepEqual(callsOf(cli, "delete"), [], "deleted for an archived sender");
  assert.deepEqual(recordedIds(host), ["a0000001"]);
});

test("stage-3 rules changed during the look for left-behind schedules: the create is decided on the rules as saved", async (t) => {
  const { cli, create, settle } = await readyStage3(t, {}, { limits: { cliMs: 400 } });
  cli.answer("create", { kind: "hang" });
  assert.equal((await create({ ...VALID, cron: "0 18 * * *" })).status, 404);
  cli.answer("create", { kind: "paseo" });
  cli.answer("ls", { kind: "paseo", delayMs: 300 });
  const lists = callsOf(cli, "ls").length;
  const answer = create();
  await waitFor(() => callsOf(cli, "ls").length > lists, "the look's ls");
  // The owner raises the cap; the request meets the rules before and after.
  await settle({ agentSchedules: alphaWith({ cap: 5 }) });
  assert.equal((await answer).status, 202);
  assert.equal(creates(cli).length, 2);
});
