import type { PluginRpcContract } from "@getpaseo/plugin";
import type { PluginHookContext, PluginServerContext } from "@getpaseo/plugin/server";
import type { ZodType, z } from "zod";
import {
  agentSchedulesRpc,
  deleteAgentScheduleRpc,
  listenerStatusRpc,
  listsRpc,
  pairNotesRpc,
  scheduleNotesRpc,
  seenSchedulesRpc,
  setTokenRpc,
  tokenStatusRpc,
} from "../shared/rpc";
import { projectsWithSettings, settingsDefinition, stage3Rules } from "../shared/settings";
import { agentSchedulesOf, isAgentSchedule, readListed, scheduleRow, type CliDeps } from "./agent-schedules";
import { listOpenAgents } from "./agents";
import { sha256 } from "./badge";
import { readLists } from "./lists";
import { DEFAULT_LISTENER_LIMITS } from "./listener";
import { pairNotes } from "./pair-notes";
import { DEFAULT_REQUEST_LIMITS } from "./requests";
import { SCHEDULE_LABEL } from "./run-decision";
import { createStage1 } from "./stage1";
import { createStage2, type Stage2Limits } from "./stage2";
import { openPrivateStore, privateDir, type PrivateStore } from "./store";
import { carriesScreenText, listenerStatusText, log, rpcError, rpcText, stage2Text, type ScreenText } from "./texts";
import { within } from "./within";
import { deleteOwnerSchedule } from "./writes";

type PaseoApi = PluginHookContext["paseo"];

/** An RPC's answer as `server.handle` takes it (the plugin package's `PluginWireInput`, which it does not export). */
type Wire<Value> = Value extends Uint8Array ? Uint8Array : Value;

/** What an RPC's handler gets of its one time limit. */
interface RpcTime {
  /** What is left of it, at least 1 ms. */
  left(): number;
  /** The limit for a Paseo call started now: what is left, at most the limit for one Paseo call. */
  paseoMs(): number;
  /** The CLI's settings for a call started now, with what is left as its limit. */
  cli(): CliDeps;
}

export interface RpcLimits {
  /** Time limit for one RPC, all its calls together; below Paseo's 30 s limit for a plugin request. */
  rpcMs: number;
}

const DEFAULT_RPC_LIMITS: RpcLimits = { rpcMs: 20_000 };

export interface PluginDeps {
  /** The clock; replaceable for tests. */
  now?: () => Date;
  /** The environment PASEO_HOME is read from; replaceable for tests. */
  env?: NodeJS.ProcessEnv;
  /** The user the private folder must belong to; replaceable for tests. */
  uid?: number;
  /** Listener timeouts and the time limit for Paseo calls (stage 1, requests and the stage-2 settings read); replaceable for tests. */
  limits?: Partial<Stage2Limits & RpcLimits>;
}

/** The private store, or null when the folder was refused (stage 2 then stays off). */
function openStore(deps: PluginDeps): PrivateStore | null {
  try {
    return openPrivateStore(privateDir(deps.env ?? process.env), deps.uid ?? process.getuid?.());
  } catch (error) {
    log(stage2Text.storeUnusable(error));
    return null;
  }
}

export function createPlugin(server: PluginServerContext, deps: PluginDeps = {}): () => Promise<void> {
  const now = deps.now ?? (() => new Date());
  const store = openStore(deps);
  const settings = server.registerSettings(settingsDefinition);
  const limits = { ...DEFAULT_LISTENER_LIMITS, ...DEFAULT_REQUEST_LIMITS, ...DEFAULT_RPC_LIMITS, ...deps.limits };
  const env = deps.env ?? process.env;
  const stage1 = createStage1({
    settings,
    notifications: server.notifications,
    now,
    // The list is read under the time limit for one Paseo call, as stage 1's other reads.
    isAgentSchedule: (scheduleId, projectId) =>
      store === null
        ? Promise.resolve(false)
        : isAgentSchedule(
            { secret: store.secret, env, limits: { cliMs: limits.paseoCallMs, cliMaxBufferBytes: limits.cliMaxBufferBytes } },
            scheduleId,
            projectId,
          ),
    paseoCallMs: limits.paseoCallMs,
  });
  /**
   * The one time limit of an RPC, started when the RPC begins: each call it makes gets what is left
   * of it (a Paseo call no more than its own limit), so the calls together never exceed it.
   */
  const rpcTime = (): RpcTime => {
    const end = Date.now() + limits.rpcMs;
    // At least 1 ms: a CLI time limit of 0 would mean none.
    const left = () => Math.max(1, end - Date.now());
    return {
      left,
      paseoMs: () => Math.min(limits.paseoCallMs, left()),
      cli: () => ({ env, limits: { cliMs: left(), cliMaxBufferBytes: limits.cliMaxBufferBytes } }),
    };
  };
  const stage2 = createStage2({ store, settings, now, limits, notifications: server.notifications, env });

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

  /**
   * Registers an RPC. It keeps the Paseo API and gives `handler` the RPC's one time limit. An error
   * the handler raises with `rpcError` reaches the settings screen as it is; any other is logged in
   * one line and becomes the RPC's fixed screen text `failure`, so no error's own text reaches the
   * screen.
   */
  function rpc<I extends ZodType, O extends ZodType>(
    contract: PluginRpcContract<I, O>,
    failure: ScreenText,
    handler: (input: z.output<I>, paseo: PaseoApi, time: RpcTime) => Wire<z.input<O>> | Promise<Wire<z.input<O>>>,
  ): void {
    server.handle(contract, async (input, { paseo }) => {
      stage2.keepPaseo(paseo);
      try {
        return await handler(input, paseo, rpcTime());
      } catch (error) {
        if (carriesScreenText(error)) throw error;
        log(rpcText.failed(contract.name, error));
        throw rpcError[failure]();
      }
    });
  }

  rpc(seenSchedulesRpc, "agentsUnlisted", async (_input, paseo, time) => {
    // One call per page, each with its own limit; the RPC's limit holds for all pages together.
    const agents = await within(listOpenAgents(paseo, false, time.paseoMs()), time.left());
    const ids = new Set<string>();
    for (const { agent } of agents) {
      const id = agent.labels[SCHEDULE_LABEL];
      if (id !== undefined && id.trim() !== "" && agent.background !== true) ids.add(id);
    }
    return { scheduleIds: [...ids].sort() };
  });

  rpc(listsRpc, "listsUnread", (_input, paseo, time) => readLists(paseo, time.paseoMs()));

  rpc(pairNotesRpc, "rulesUnchecked", async (_input, paseo, time) => {
    const [lists, state] = await Promise.all([readLists(paseo, time.paseoMs()), within(settings.read(), time.paseoMs())]);
    // An invalid document has no rules the plugin can tell; the screen shows that the check failed.
    if (state.status !== "ready") throw rpcError.rulesUnchecked();
    return { rules: pairNotes(state.values.pairs, lists) };
  });

  /** The settings as saved under `ms`; null when they cannot be read or are not valid. */
  const settingsNow = async (ms: number) => {
    const state = await within(settings.read(), ms);
    return state.status === "ready" ? state.values : null;
  };

  /**
   * The projects an agent schedule can belong to, as the settings page knows them: those Paseo lists and
   * those the settings name, whether or not stage 3 is on for them; with the settings. Null, logged under
   * the RPC `name`, when either read fails or the settings are not valid.
   */
  const knownProjects = async (paseo: PaseoApi, name: string, ms: number) => {
    try {
      const [{ projects }, values] = await Promise.all([within(paseo.projects.list(), ms), settingsNow(ms)]);
      if (values === null) return null;
      return { values, projectIds: [...new Set([...projects.map((p) => p.projectId), ...projectsWithSettings(values)])] };
    } catch (error) {
      log(rpcText.failed(name, error));
      return null;
    }
  };

  rpc(agentSchedulesRpc, "notAnswered", async (_input, paseo, time) => {
    if (store === null) return { schedules: [], usable: false, listed: false };
    const known = await knownProjects(paseo, agentSchedulesRpc.name, time.paseoMs());
    if (known === null) throw rpcError.projectsUnread();
    const read = await readListed(time.cli());
    if (!read.ok) {
      log(rpcText.cliFailed(agentSchedulesRpc.name, "ls", read.why));
      return { schedules: [], usable: true, listed: false };
    }
    const schedules = known.projectIds.flatMap((projectId) =>
      agentSchedulesOf(store.secret, read.rows, projectId).map((schedule) => ({
        ...scheduleRow(schedule),
        projectId,
        status: schedule.listed.status,
        stage3On: stage3Rules(known.values, projectId) !== null,
      })),
    );
    return { schedules, usable: true, listed: true };
  });

  rpc(deleteAgentScheduleRpc, "scheduleNotDeleted", async ({ id }, paseo, time) => {
    if (store === null) throw rpcError.storeUnusable();
    // Only an agent schedule Paseo's list shows with a valid mark reaches the CLI.
    const projects = async () => (await knownProjects(paseo, deleteAgentScheduleRpc.name, time.paseoMs()))?.projectIds ?? null;
    const outcome = await deleteOwnerSchedule(store.secret, time.cli, projects, id);
    if (!outcome.ok) {
      if (outcome.why === "unlisted") log(rpcText.cliFailed(deleteAgentScheduleRpc.name, "ls", outcome.failure));
      if (outcome.why === "projects-unread") throw rpcError.projectsUnread();
      throw outcome.why === "unknown" ? rpcError.notAnAgentSchedule() : rpcError.scheduleNotDeleted();
    }
    if (!outcome.deleted.ok) {
      log(rpcText.cliFailed(deleteAgentScheduleRpc.name, "delete", outcome.deleted.why));
      throw rpcError.scheduleNotDeleted();
    }
    log(rpcText.scheduleDeleted(id));
    return { deleted: true as const };
  });

  rpc(scheduleNotesRpc, "settingsUnread", async (_input, _paseo, time) => {
    const state = await within(settings.read(), time.paseoMs());
    if (state.status !== "ready") throw rpcError.settingsUnread();
    const ids = state.values.schedules.map((s) => s.scheduleId).filter((id) => id.trim() !== "");
    if (ids.length === 0) return { listed: true, unlisted: [] };
    // One `ls`, which needs no private folder.
    const read = await readListed(time.cli());
    if (!read.ok) {
      log(rpcText.cliFailed(scheduleNotesRpc.name, "ls", read.why));
      return { listed: false, unlisted: [] };
    }
    return { listed: true, unlisted: [...new Set(ids.filter((id) => !read.rows.has(id)))] };
  });

  rpc(tokenStatusRpc, "notAnswered", () => ({ set: store?.tokenHash() != null, usable: store !== null }));

  // From memory only: no Paseo call, no CLI call.
  rpc(listenerStatusRpc, "notAnswered", () => {
    const status = stage2.listenerStatus();
    return { ...status, text: listenerStatusText(status) };
  });

  rpc(setTokenRpc, "tokenNotStored", ({ token }) => {
    if (store === null) throw rpcError.storeUnusable();
    store.setTokenHash(sha256(token));
    log(stage2Text.tokenSet);
    return { set: true as const };
  });

  return async () => {
    // The listener first: Paseo disposes the Paseo API before it runs this cleanup.
    const closing = stage2.close();
    for (const remove of removers) remove();
    await closing;
  };
}
