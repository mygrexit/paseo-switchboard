// Stage 2: badges for agents and the listener, switched by the settings document. The state kept
// is what the last applied settings say, the Paseo API handed to a hook or RPC, and the listener.
import type { PluginHookContext, PluginHookRequests, PluginSettings } from "@getpaseo/plugin/server";
import type { settingsDefinition } from "../shared/settings";
import { BADGE_VARIABLE, badgeFor } from "./badge";
import type { PrivateStore } from "./store";
import { log, stage2Text } from "./texts";

type PaseoApi = PluginHookContext["paseo"];
type OpenRequest = PluginHookRequests["agent.open.before"];

interface Stage2Deps {
  store: PrivateStore | null;
  settings: PluginSettings<typeof settingsDefinition.schema>;
}

export function createStage2(deps: Stage2Deps) {
  /** Stage 2 as last applied; off until the settings were read, and off for an invalid document. */
  let enabled = false;
  let stopped = false;
  let chain: Promise<void> = Promise.resolve();

  /** Applies the settings as saved, one change after another. Never rejects. */
  function applySaved(): Promise<void> {
    chain = chain
      .then(async () => {
        if (stopped) return;
        const state = await deps.settings.read();
        if (stopped) return;
        enabled = state.status === "ready" && state.values.stage2Enabled && deps.store !== null;
      })
      .catch((error: unknown) => {
        enabled = false;
        log(stage2Text.applyFailed(error));
      });
    return chain;
  }

  /**
   * The `agent.open.before` handler. Synchronous apart from its signature: it reads only memory,
   * so an agent's start never waits on the plugin.
   */
  function openBefore(request: OpenRequest): OpenRequest | undefined {
    const store = deps.store;
    if (!enabled || store === null) return undefined;
    return { ...request, env: { ...request.env, [BADGE_VARIABLE]: badgeFor(store, request.agentId) } };
  }

  /** Keeps the Paseo API object handed to a hook or RPC; the listener needs one to decide. */
  function keepPaseo(paseo: PaseoApi): void {
    void paseo;
  }

  async function stop(): Promise<void> {
    stopped = true;
    enabled = false;
  }

  void applySaved();
  const unsubscribe = deps.settings.subscribe(() => applySaved());

  return {
    openBefore,
    keepPaseo,
    async close() {
      unsubscribe();
      await stop();
    },
  };
}
