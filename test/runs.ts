// Helpers shared by the stage-1 tests: start the plugin on a fake host, add a run, fire its
// `agent.turn.after` event, and read what the plugin did.
import type { TestContext } from "node:test";
import { createPlugin, type PluginDeps } from "../server/plugin";
import { answer, createHost, prompt, type FakeAgent, type Host } from "./harness";

export const NOW = "2026-12-04T08:30:00.000Z";
export const RUN_RECORD_KEY = "switchboard/handled";

export function start(
  t: TestContext,
  settings: unknown = { schedules: [{ scheduleId: "sched-1", push: true }] },
  deps: PluginDeps = {},
): Host {
  const { host, close } = open(settings, deps);
  t.after(close);
  return host;
}

/**
 * The plugin on a fake host, stopped by `close`; for a test that starts one per generated case.
 * Within one test, close each before opening the next.
 */
export function open(
  settings: unknown = { schedules: [{ scheduleId: "sched-1", push: true }] },
  deps: PluginDeps = {},
): { host: Host; close(): Promise<void> } {
  const host = createHost();
  host.setSettings(settings);
  const stop = createPlugin(host.server, { now: () => new Date(NOW), env: { PASEO_HOME: host.dir }, ...deps });
  return {
    host,
    async close() {
      try {
        await stop();
      } finally {
        host.restoreConsole();
      }
    },
  };
}

export interface RunOptions extends Partial<FakeAgent> {
  /** The first answer, as one assistant message of the first turn. */
  says?: string;
  scheduleId?: string | null;
}

export function addRun(host: Host, options: RunOptions = {}): FakeAgent {
  const { says = "silent", scheduleId = "sched-1", ...over } = options;
  const id = over.id ?? "run-1";
  const workspaceId = "workspaceId" in over ? over.workspaceId : `ws-${id}`;
  if (workspaceId && !host.workspaces.has(workspaceId)) {
    host.workspaces.set(workspaceId, { id: workspaceId, projectId: "prj-a", projectName: "Alpha", cwd: "/projects/alpha", archivedAt: null });
  }
  const agent: FakeAgent = {
    id,
    workspaceId,
    cwd: "/projects/alpha",
    provider: "claude",
    title: "Status report",
    labels: scheduleId === null ? {} : { "paseo.schedule-id": scheduleId, "paseo.schedule-run": `run-of-${id}` },
    metadata: {},
    archivedAt: null,
    pendingPermissions: [],
    background: false,
    timeline: [prompt("Write the status report.", "t1"), answer(says, "t1")],
    ...over,
  };
  host.agents.set(id, agent);
  return agent;
}

export function turnAfter(agent: FakeAgent, over: Record<string, unknown> = {}) {
  return {
    agent: {
      id: agent.id,
      workspaceId: agent.workspaceId ?? null,
      parentAgentId: null,
      provider: agent.provider,
      cwd: agent.cwd,
      title: agent.title,
      background: agent.background,
      metadata: structuredClone(agent.metadata),
    },
    turnId: "t1",
    outcome: { kind: "completed" },
    ...over,
  };
}

/**
 * Runs `meanwhile` when the plugin writes a run record, before the write takes effect: what
 * happens between stage 1's decision and its last check.
 */
export function duringRunRecordWrite(host: Host, meanwhile: () => void): void {
  const ref = host.paseo.agents.ref;
  host.paseo.agents.ref = (id: string) => {
    const handle = ref(id);
    const setMetadata = handle.setMetadata;
    handle.setMetadata = async (patch) => {
      meanwhile();
      return setMetadata(patch);
    };
    return handle;
  };
}

export const archivedAgents =(host: Host) => host.ops("agent.archive").map((c) => c.id);
export const archivedWorkspaces = (host: Host) => host.ops("workspace.archive").map((c) => c.id);
export const runRecord = (host: Host, id = "run-1") => host.agents.get(id)?.metadata[RUN_RECORD_KEY];
