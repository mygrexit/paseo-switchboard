import type { PluginServerContext } from "@getpaseo/plugin/server";
import { seenSchedulesRpc } from "../shared/rpc";
import { settingsDefinition } from "../shared/settings";
import { listOpenAgents } from "./agents";
import { SCHEDULE_LABEL, createStage1 } from "./stage1";
import { log, rpcText } from "./texts";

export interface PluginDeps {
  /** The clock; replaceable for tests. */
  now?: () => Date;
}

export function createPlugin(server: PluginServerContext, deps: PluginDeps = {}): () => void {
  const now = deps.now ?? (() => new Date());
  const settings = server.registerSettings(settingsDefinition);
  const stage1 = createStage1({ settings, notifications: server.notifications, now });

  const removers = [server.addHook("agent.turn.after", (event, { paseo }) => stage1.turnAfter(event, paseo))];

  server.handle(seenSchedulesRpc, async (_input, { paseo }) => {
    let agents;
    try {
      agents = await listOpenAgents(paseo, false);
    } catch (error) {
      log(rpcText.failed(seenSchedulesRpc.name, error));
      throw new Error(rpcText.agentsUnlisted);
    }
    const ids = new Set<string>();
    for (const { agent } of agents) {
      const id = agent.labels[SCHEDULE_LABEL];
      if (id !== undefined && id.trim() !== "" && agent.background !== true) ids.add(id);
    }
    return { scheduleIds: [...ids].sort() };
  });

  return () => {
    for (const remove of removers) remove();
  };
}
