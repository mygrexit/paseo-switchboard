import type { PluginServerContext } from "@getpaseo/plugin/server";
import { seenSchedulesRpc, setTokenRpc, tokenStatusRpc } from "../shared/rpc";
import { sha256 } from "./badge";
import { settingsDefinition } from "../shared/settings";
import { listOpenAgents } from "./agents";
import { SCHEDULE_LABEL, createStage1 } from "./stage1";
import { createStage2 } from "./stage2";
import { openPrivateStore, privateDir, type PrivateStore } from "./store";
import { log, rpcText, stage2Text } from "./texts";

export interface PluginDeps {
  /** The clock; replaceable for tests. */
  now?: () => Date;
  /** The environment PASEO_HOME is read from; replaceable for tests. */
  env?: NodeJS.ProcessEnv;
  /** The user the private folder must belong to; replaceable for tests. */
  uid?: number;
}

/** The private store, or null when the folder was refused (stage 2 then stays off). */
function openStore(deps: PluginDeps): PrivateStore | null {
  try {
    return openPrivateStore(privateDir(deps.env ?? process.env), deps.uid ?? process.getuid?.());
  } catch (error) {
    log(stage2Text.storeRefused(error));
    return null;
  }
}

export function createPlugin(server: PluginServerContext, deps: PluginDeps = {}): () => Promise<void> {
  const now = deps.now ?? (() => new Date());
  const store = openStore(deps);
  const settings = server.registerSettings(settingsDefinition);
  const stage1 = createStage1({ settings, notifications: server.notifications, now });
  const stage2 = createStage2({ store, settings });

  const removers = [
    server.addHook("agent.turn.after", (event, { paseo }) => {
      stage2.keepPaseo(paseo);
      return stage1.turnAfter(event, paseo);
    }),
    // No `await` in here: an agent's start never waits on the plugin.
    server.addHook("agent.open.before", async ({ request }, { paseo }) => {
      stage2.keepPaseo(paseo);
      return stage2.openBefore(request);
    }),
  ];

  server.handle(seenSchedulesRpc, async (_input, { paseo }) => {
    stage2.keepPaseo(paseo);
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

  server.handle(tokenStatusRpc, (_input, { paseo }) => {
    stage2.keepPaseo(paseo);
    return { set: store?.tokenHash() != null, usable: store !== null };
  });

  server.handle(setTokenRpc, ({ token }, { paseo }) => {
    stage2.keepPaseo(paseo);
    if (store === null) throw new Error(rpcText.storeUnusable);
    try {
      store.setTokenHash(sha256(token));
    } catch (error) {
      // The error names the folder and the failed operation, never the token.
      log(rpcText.failed(setTokenRpc.name, error));
      throw new Error(rpcText.tokenNotStored);
    }
    log(stage2Text.tokenSet);
    return { set: true as const };
  });

  return async () => {
    for (const remove of removers) remove();
    await stage2.close();
  };
}
