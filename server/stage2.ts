// Stage 2: badges for agents and the listener, switched by the settings document. The state kept
// is what the last applied settings say, the listener status they left, the Paseo API handed to a
// hook or RPC, and the listener.
import type { PluginHookContext, PluginHookRequests, PluginNotifications, PluginSettings } from "@getpaseo/plugin/server";
import type { settingsDefinition } from "../shared/settings";
import { BADGE_VARIABLE, badgeFor } from "./badge";
import { createListener, listenTarget, type ListenTarget, type ListenerLimits, type MoveOutcome, type TargetProblem } from "./listener";
import { createRequestHandler, type RequestLimits } from "./requests";
import type { PrivateStore } from "./store";
import { listenerText, log, stage2Text } from "./texts";
import { within } from "./within";

type PaseoApi = PluginHookContext["paseo"];
type OpenRequest = PluginHookRequests["agent.open.before"];

export type Stage2Limits = ListenerLimits & RequestLimits;

/** Why the listener is not listening; the settings reasons are the listener's own `TargetProblem`. */
export type NotListeningReason = TargetProblem | "store-refused" | "settings-unread" | "settings-invalid" | "bind-failed" | "apply-failed";

/** The listener as the plugin last applied the settings. A reason carries at most an error code, never a message. */
export type ListenerStatus =
  | { state: "off" }
  | { state: "listening"; address: string; port: number }
  | { state: "not-listening"; reason: NotListeningReason; code: string | null };

const notListening = (reason: NotListeningReason, code: string | null = null): ListenerStatus => ({ state: "not-listening", reason, code });

/** The status after the listener was moved to `target`. */
function statusAfter(target: ListenTarget, moved: MoveOutcome): ListenerStatus {
  switch (moved.kind) {
    case "listening":
      return { state: "listening", address: target.address, port: target.port };
    case "bind-failed":
      return notListening("bind-failed", moved.code);
    // Only once the plugin stopped.
    case "closed":
      return { state: "off" };
  }
}

interface Stage2Deps {
  store: PrivateStore | null;
  settings: PluginSettings<typeof settingsDefinition.schema>;
  now: () => Date;
  limits: Stage2Limits;
  notifications: PluginNotifications;
  /** The plugin's environment, for Paseo's CLI (stage 3). */
  env: NodeJS.ProcessEnv;
}

export function createStage2(deps: Stage2Deps) {
  /** Stage 2 as last applied; off until the settings were read, and off for an invalid document. */
  let enabled = false;
  let stopped = false;
  let paseo: PaseoApi | null = null;
  let chain: Promise<void> = Promise.resolve();
  /** The listener as last applied; replaced on every apply. */
  let status: ListenerStatus = { state: "off" };

  const store = deps.store;
  const requests =
    store === null
      ? null
      : createRequestHandler({
          store,
          settings: deps.settings,
          paseo: () => paseo,
          now: deps.now,
          limits: deps.limits,
          notifications: deps.notifications,
          env: deps.env,
        });
  const listener = requests === null ? null : createListener(deps.limits, requests.handle);

  /**
   * What the saved settings ask for: badges on or off, and where to listen; without a target, the
   * listener status that says why.
   */
  async function wanted(): Promise<{ enabled: boolean; target: ListenTarget } | { enabled: boolean; target: null; status: ListenerStatus }> {
    let state;
    try {
      // A read that fails or runs over the limit counts as an invalid document; a late result is ignored.
      state = await within(deps.settings.read(), deps.limits.paseoCallMs);
    } catch {
      log(stage2Text.settingsUnread);
      return { enabled: false, target: null, status: notListening("settings-unread") };
    }
    if (state.status !== "ready") {
      log(stage2Text.settingsInvalid);
      return { enabled: false, target: null, status: notListening("settings-invalid") };
    }
    if (!state.values.stage2Enabled) return { enabled: false, target: null, status: { state: "off" } };
    if (store === null) return { enabled: false, target: null, status: notListening("store-refused") };
    const target = listenTarget(state.values.listenAddress, state.values.listenPort);
    if (typeof target === "string") {
      log(listenerText.invalidTarget(target));
      return { enabled: true, target: null, status: notListening(target) };
    }
    return { enabled: true, target };
  }

  /** Applies the settings as saved, one change after another, and replaces the status. Never rejects. */
  function applySaved(): Promise<void> {
    chain = chain
      .then(async () => {
        if (stopped) return;
        const next = await wanted();
        if (stopped) return;
        enabled = next.enabled;
        const moved = (await listener?.moveTo(next.target)) ?? { kind: "closed" };
        status = next.target === null ? next.status : statusAfter(next.target, moved);
      })
      .catch(async (error: unknown) => {
        enabled = false;
        status = notListening("apply-failed");
        log(stage2Text.applyFailed(error));
        await listener?.moveTo(null);
      });
    return chain;
  }

  /**
   * The `agent.open.before` handler. It reads only memory, so an agent's start never waits on
   * the plugin.
   */
  function openBefore(request: OpenRequest): OpenRequest | undefined {
    if (!enabled || store === null) return undefined;
    return { ...request, env: { ...request.env, [BADGE_VARIABLE]: badgeFor(store, request.agentId) } };
  }

  /**
   * Keeps the Paseo API object handed to a hook or RPC. Paseo passes one object per plugin
   * process to every handler, so the first one is kept.
   */
  function keepPaseo(api: PaseoApi): void {
    paseo ??= api;
  }

  void applySaved();
  const unsubscribe = deps.settings.subscribe(() => applySaved());

  return {
    openBefore,
    keepPaseo,
    /** The listener status as last applied, from memory only. */
    listenerStatus: (): ListenerStatus => status,
    /**
     * Stops applying settings and closes the listener for good, without waiting on a change under way;
     * then looks once more, within the stop's time, for schedules failed creates may have left.
     */
    async close(): Promise<void> {
      stopped = true;
      enabled = false;
      requests?.stop();
      unsubscribe();
      await listener?.shutdown();
      await requests?.lookAgainAtStop();
    },
  };
}
