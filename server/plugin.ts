import type { PluginHookContext, PluginServerContext } from "@getpaseo/plugin/server";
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
import { agentSchedulesOf, isAgentSchedule, readListed, scheduleRow } from "./agent-schedules";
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
import { listenerStatusText, log, rpcText, stage2Text } from "./texts";
import { within } from "./within";
import { deleteOwnerSchedule } from "./writes";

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
    log(stage2Text.storeRefused(error));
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
  const rpcTime = () => {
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

  server.handle(seenSchedulesRpc, async (_input, { paseo }) => {
    stage2.keepPaseo(paseo);
    const time = rpcTime();
    let agents;
    try {
      // One call per page, each with its own limit; the RPC's limit holds for all pages together.
      agents = await within(listOpenAgents(paseo, false, time.paseoMs()), time.left());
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

  server.handle(listsRpc, async (_input, { paseo }) => {
    stage2.keepPaseo(paseo);
    try {
      return await readLists(paseo, rpcTime().paseoMs());
    } catch (error) {
      log(rpcText.failed(listsRpc.name, error));
      throw new Error(rpcText.listsUnread);
    }
  });

  server.handle(pairNotesRpc, async (_input, { paseo }) => {
    stage2.keepPaseo(paseo);
    const time = rpcTime();
    let read;
    try {
      read = await Promise.all([readLists(paseo, time.paseoMs()), within(settings.read(), time.paseoMs())]);
    } catch (error) {
      log(rpcText.failed(pairNotesRpc.name, error));
      throw new Error(rpcText.rulesUnchecked);
    }
    const [lists, state] = read;
    // An invalid document has no rules the plugin can tell; the screen shows that the check failed.
    if (state.status !== "ready") throw new Error(rpcText.rulesUnchecked);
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
   * `rpc`, when either read fails or the settings are not valid.
   */
  const knownProjects = async (paseo: PluginHookContext["paseo"], rpc: string, ms: number) => {
    try {
      const [{ projects }, values] = await Promise.all([within(paseo.projects.list(), ms), settingsNow(ms)]);
      if (values === null) return null;
      return { values, projectIds: [...new Set([...projects.map((p) => p.projectId), ...projectsWithSettings(values)])] };
    } catch (error) {
      log(rpcText.failed(rpc, error));
      return null;
    }
  };

  server.handle(agentSchedulesRpc, async (_input, { paseo }) => {
    stage2.keepPaseo(paseo);
    if (store === null) return { schedules: [], usable: false, listed: false };
    const time = rpcTime();
    const known = await knownProjects(paseo, agentSchedulesRpc.name, time.paseoMs());
    if (known === null) throw new Error(rpcText.projectsUnread);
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

  server.handle(deleteAgentScheduleRpc, async ({ id }, { paseo }) => {
    stage2.keepPaseo(paseo);
    if (store === null) throw new Error(rpcText.storeUnusable);
    const time = rpcTime();
    // Only an agent schedule Paseo's list shows with a valid mark reaches the CLI.
    const projects = async () => (await knownProjects(paseo, deleteAgentScheduleRpc.name, time.paseoMs()))?.projectIds ?? null;
    const outcome = await deleteOwnerSchedule(store.secret, time.cli, projects, id);
    if (!outcome.ok) {
      if (outcome.why === "unlisted") log(rpcText.cliFailed(deleteAgentScheduleRpc.name, "ls", outcome.failure));
      if (outcome.why === "projects-unread") throw new Error(rpcText.projectsUnread);
      throw new Error(outcome.why === "unknown" ? rpcText.notAnAgentSchedule : rpcText.scheduleNotDeleted);
    }
    if (!outcome.deleted.ok) {
      log(rpcText.cliFailed(deleteAgentScheduleRpc.name, "delete", outcome.deleted.why));
      throw new Error(rpcText.scheduleNotDeleted);
    }
    log(rpcText.scheduleDeleted(id));
    return { deleted: true as const };
  });

  server.handle(scheduleNotesRpc, async (_input, { paseo }) => {
    stage2.keepPaseo(paseo);
    const time = rpcTime();
    let state;
    try {
      state = await within(settings.read(), time.paseoMs());
    } catch (error) {
      log(rpcText.failed(scheduleNotesRpc.name, error));
      throw new Error(rpcText.settingsUnread);
    }
    if (state.status !== "ready") throw new Error(rpcText.settingsUnread);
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

  server.handle(tokenStatusRpc, (_input, { paseo }) => {
    stage2.keepPaseo(paseo);
    return { set: store?.tokenHash() != null, usable: store !== null };
  });

  // From memory only: no Paseo call, no CLI call.
  server.handle(listenerStatusRpc, (_input, { paseo }) => {
    stage2.keepPaseo(paseo);
    const status = stage2.listenerStatus();
    return { ...status, text: listenerStatusText(status) };
  });

  server.handle(setTokenRpc, ({ token }, { paseo }) => {
    stage2.keepPaseo(paseo);
    if (store === null) throw new Error(rpcText.storeUnusable);
    try {
      store.setTokenHash(sha256(token));
    } catch (error) {
      log(rpcText.failed(setTokenRpc.name, error));
      throw new Error(rpcText.tokenNotStored);
    }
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
