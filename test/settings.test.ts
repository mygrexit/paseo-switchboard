// The settings document and the server side of the settings screen, through the server entry.
// Expected values come from spec #1 ("Settings document") and ticket #2.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createPlugin } from "../server/plugin";
import { createHost, type FakeAgent, type Host } from "./harness";

function start(t: TestContext): Host {
  const host = createHost();
  t.after(() => host.restoreConsole());
  const stop = createPlugin(host.server, { now: () => new Date("2026-12-04T08:30:00.000Z"), env: { PASEO_HOME: host.dir } });
  t.after(() => stop());
  return host;
}

function addAgent(host: Host, id: string, labels: Record<string, string>, over: Partial<FakeAgent> = {}) {
  host.agents.set(id, {
    id,
    workspaceId: `ws-${id}`,
    cwd: "/projects/alpha",
    provider: "claude",
    title: null,
    labels,
    metadata: {},
    archivedAt: null,
    pendingPermissions: [],
    background: false,
    timeline: [],
    ...over,
  });
}

test("the plugin registers a host-scope settings document with the id switchboard", (t) => {
  const host = start(t);
  const definition = host.settingsDefinition();
  assert.equal(definition.id, "switchboard");
  assert.equal(definition.scope, "host");
});

test("settings: pushLanguage is en by default and can be de", (t) => {
  const host = start(t);
  const schema = host.settingsDefinition().schema;
  assert.equal(schema.parse({}).pushLanguage, "en");
  assert.equal(schema.parse({ pushLanguage: "de" }).pushLanguage, "de");
  assert.equal(schema.safeParse({ pushLanguage: "fr" }).success, false);
});

test("settings: schedules is empty by default; an entry is { scheduleId, push } with push on by default", (t) => {
  const host = start(t);
  const schema = host.settingsDefinition().schema;
  assert.deepEqual(schema.parse({}).schedules, []);
  assert.deepEqual(schema.parse({ schedules: [{ scheduleId: "sched-1" }] }).schedules, [{ scheduleId: "sched-1", push: true }]);
  assert.deepEqual(schema.parse({ schedules: [{ scheduleId: "sched-2", push: false }] }).schedules, [
    { scheduleId: "sched-2", push: false },
  ]);
});

test("the settings screen gets the schedule IDs seen on visible run agents, each once", async (t) => {
  const host = start(t);
  addAgent(host, "run-1", { "paseo.schedule-id": "sched-b" });
  addAgent(host, "run-2", { "paseo.schedule-id": "sched-a" });
  addAgent(host, "run-3", { "paseo.schedule-id": "sched-b" });
  addAgent(host, "chat-1", {});
  addAgent(host, "run-old", { "paseo.schedule-id": "sched-archived" }, { archivedAt: "2026-12-01T10:00:00.000Z" });
  addAgent(host, "helper", { "paseo.schedule-id": "sched-background" }, { background: true });
  addAgent(host, "run-blank", { "paseo.schedule-id": "  " });
  const result = await host.rpc("switchboard.seen-schedules", {});
  assert.deepEqual(result, { scheduleIds: ["sched-a", "sched-b"] });
});

test("when the agents cannot be listed, the settings screen gets an error and the plugin keeps running", async (t) => {
  const host = start(t);
  host.fail.listAgents = true;
  await assert.rejects(host.rpc("switchboard.seen-schedules", {}), /could not be listed/);
  host.fail.listAgents = false;
  assert.deepEqual(await host.rpc("switchboard.seen-schedules", {}), { scheduleIds: [] });
});
