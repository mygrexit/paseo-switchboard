// Stage 2: badges for agents and the listener, switched by the settings document. The state kept
// is what the last applied settings say, the listener status they left, the Paseo API handed to a
// hook or RPC, and the listener.
import type { PluginHookContext, PluginHookRequests, PluginNotifications, PluginSettings } from "@getpaseo/plugin/server";
import type { z } from "zod";
import type { NotListeningReason, listenerStatusRpc } from "../shared/rpc";
import { agentScheduleRules, type settingsDefinition } from "../shared/settings";
import { BADGE_VARIABLE, badgeFor } from "./badge";
import { readInstructions } from "./instructions";
import { createListener, listenTarget, type ListenTarget, type ListenerLimits } from "./listener";
import type { ReadsModule } from "./reads";
import { createRequestHandler, type RequestLimits } from "./requests";
import type { TurnAfter } from "./run-decision";
import { createSerialQueue } from "./serial";
import type { PrivateStore } from "./store";
import { doneText, listenerText, log, stage2Text } from "./texts";
import { archiveDone, type DoneResult } from "./writes";

type PaseoApi = PluginHookContext["paseo"];
type OpenRequest = PluginHookRequests["agent.open.before"];

export type Stage2Limits = ListenerLimits & RequestLimits & { instructionsMs: number };

/** Why the listener is not listening: the list in `shared/rpc.ts`; a `TargetProblem` it lacks fails the typecheck. */
export type { NotListeningReason };

type WithoutText<T> = T extends unknown ? Omit<T, "text"> : never;

/**
 * The listener as the plugin last applied the settings: the settings screen's status without its
 * line. A reason carries at most an error code, never a message.
 */
export type ListenerStatus = WithoutText<z.output<typeof listenerStatusRpc.output>>;

const notListening = (reason: NotListeningReason, code: string | null = null): ListenerStatus => ({ state: "not-listening", reason, code });

interface Stage2Deps {
  store: PrivateStore | null;
  /** The settings document, for its changes; it is read through `reads`. */
  settings: PluginSettings<typeof settingsDefinition.schema>;
  reads: ReadsModule;
  now: () => Date;
  limits: Stage2Limits;
  notifications: PluginNotifications;
  /** The plugin's environment, for Paseo's CLI (stage 3). */
  env: NodeJS.ProcessEnv;
}

export function createStage2(deps: Stage2Deps) {
  /** Stage 2 as last applied; off until the settings were read, and off for an invalid document. */
  let enabled = false;
  /**
   * Whether the settings last applied hold any pair rule or a project with schedules set by agents on; without
   * either, no agent gets instructions.
   */
  let anyInstructions = false;
  /**
   * The plugin's one stop flag, set when its stop begins. The request handler and the listener read
   * it: no request under way makes a write after it, and no listener is opened after it.
   */
  let stopped = false;
  const isStopped = () => stopped;
  let paseo: PaseoApi | null = null;
  let chain: Promise<void> = Promise.resolve();
  /** The listener as last applied; replaced on every apply. */
  let status: ListenerStatus = { state: "off" };

  const store = deps.store;
  const handle =
    store === null
      ? null
      : createRequestHandler({
          store,
          reads: deps.reads,
          paseo: () => paseo,
          stopped: isStopped,
          now: deps.now,
          limits: deps.limits,
          notifications: deps.notifications,
          env: deps.env,
        });
  const listener = handle === null ? null : createListener(deps.limits, handle, isStopped);

  /**
   * What the saved settings ask for: badges on or off, and where to listen; without a target, the
   * listener status that says why.
   */
  async function wanted(): Promise<
    ({ enabled: boolean; target: ListenTarget } | { enabled: boolean; target: null; status: ListenerStatus }) & { anyInstructions: boolean }
  > {
    // A read that fails or runs over the limit counts as an invalid document; a late result is ignored.
    const state = await deps.reads.settings();
    if (state.state === "unread") {
      log(stage2Text.settingsUnread);
      return { enabled: false, target: null, status: notListening("settings-unread"), anyInstructions: false };
    }
    if (state.state === "invalid") {
      log(stage2Text.settingsInvalid);
      return { enabled: false, target: null, status: notListening("settings-invalid"), anyInstructions: false };
    }
    if (!state.values.stage2Enabled) return { enabled: false, target: null, status: { state: "off" }, anyInstructions: false };
    if (store === null) return { enabled: false, target: null, status: notListening("store-refused"), anyInstructions: false };
    const anyInstructions =
      state.values.pairs.length > 0 || Object.keys(state.values.agentSchedules).some((id) => agentScheduleRules(state.values, id) !== null);
    const target = listenTarget(state.values.listenAddress, state.values.listenPort);
    if (typeof target === "string") {
      log(listenerText.invalidTarget(target));
      return { enabled: true, target: null, status: notListening(target), anyInstructions };
    }
    return { enabled: true, target, anyInstructions };
  }

  /** Applies the settings as saved, one change after another, and replaces the status. Never rejects. */
  function applySaved(): Promise<void> {
    chain = chain
      .then(async () => {
        if (stopped) return;
        const next = await wanted();
        if (stopped) return;
        enabled = next.enabled;
        anyInstructions = next.anyInstructions;
        const moved: ListenerStatus = (await listener?.moveTo(next.target)) ?? { state: "off" };
        status = next.target === null ? next.status : moved;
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
   * The `agent.open.before` handler: the badge from memory, and the agent instructions
   * (`server/instructions.ts`) for an interactive open in a workspace while the settings last applied hold
   * a pair rule or a project with schedules set by agents on. Only those reads make an agent's start wait,
   * for at most `instructionsMs`; a read that fails or runs late only leaves the text out. Never rejects.
   */
  async function openBefore(request: OpenRequest, api: PaseoApi): Promise<OpenRequest | undefined> {
    if (!enabled || store === null) return undefined;
    const badged: OpenRequest = { ...request, env: { ...request.env, [BADGE_VARIABLE]: badgeFor(store, request.agentId) } };
    const { workspaceId } = request;
    if (!anyInstructions || request.purpose !== "interactive" || workspaceId === null || workspaceId === "") return badged;
    let text: string | null;
    try {
      const time = { paseoMs: () => deps.limits.instructionsMs, cliMs: () => deps.limits.instructionsMs };
      // The reads run at once, each under `instructionsMs`, so together they take no longer.
      text = await readInstructions(deps.reads.on(api, time), workspaceId);
    } catch (error) {
      log(stage2Text.instructionsUnread(request.agentId, error));
      text = null;
    }
    return text === null ? badged : { ...badged, appendSystemPrompt: [...(request.appendSystemPrompt ?? []), text] };
  }

  /**
   * Keeps the Paseo API object handed to a hook or RPC. Paseo passes one object per plugin
   * process to every handler, so the first one is kept.
   */
  function keepPaseo(api: PaseoApi): void {
    paseo ??= api;
  }

  const doneQueue = createSerialQueue();

  /** The log line for archive when done, or null for an agent it does not concern. */
  function doneLine(agentId: string, result: DoneResult): string | null {
    if (result.kind === "archived") return doneText.archived(agentId);
    if (result.kind === "failed") return doneText.archiveFailed(agentId, result.error);
    const { decided } = result;
    if (decided.reason === "agent-unreadable") return doneText.agentUnread(agentId, decided.error);
    return decided.quiet ? null : doneText.kept(agentId, decided.reason);
  }

  /**
   * The `agent.turn.after` handler of archive when done. It never throws; one turn end of an agent is
   * handled at a time.
   */
  function turnAfter(event: TurnAfter, api: PaseoApi): Promise<void> {
    const agentId = event.agent.id;
    return doneQueue.run(agentId, async () => {
      try {
        const done = {
          reads: (p: PaseoApi) => deps.reads.on(p),
          secret: store?.secret ?? null,
          stopped: isStopped,
          paseoCallMs: deps.limits.paseoCallMs,
        };
        const line = doneLine(agentId, await archiveDone(done, event, api));
        if (line !== null) log(line);
      } catch (error) {
        log(doneText.unexpected(agentId, error));
      }
    });
  }

  void applySaved();
  const unsubscribe = deps.settings.subscribe(() => applySaved());

  return {
    openBefore,
    keepPaseo,
    turnAfter,
    /** The listener status as last applied, from memory only. */
    listenerStatus: (): ListenerStatus => status,
    /**
     * Stops applying settings and closes the listener for good. Resolves once no listener is bound: it
     * waits for a listener move under way, not for a settings read under way.
     */
    async close(): Promise<void> {
      stopped = true;
      enabled = false;
      unsubscribe();
      await listener?.shutdown();
    },
  };
}
