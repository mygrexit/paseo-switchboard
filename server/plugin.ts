import type { PluginServerContext } from "@getpaseo/plugin/server";
import { settingsDefinition } from "../shared/settings";
import { createStage1 } from "./stage1";

export interface PluginDeps {
  /** The clock; replaceable for tests. */
  now?: () => Date;
}

export function createPlugin(server: PluginServerContext, deps: PluginDeps = {}): () => void {
  const now = deps.now ?? (() => new Date());
  const settings = server.registerSettings(settingsDefinition);
  const stage1 = createStage1({ settings, now });

  const removers = [server.addHook("agent.turn.after", (event, { paseo }) => stage1.turnAfter(event, paseo))];

  return () => {
    for (const remove of removers) remove();
  };
}
