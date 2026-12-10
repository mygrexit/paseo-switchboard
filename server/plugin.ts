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
  threadsRpc,
  tokenStatusRpc,
  type Lists,
  type PairNoteKind,
  type PairNotes,
} from "../shared/rpc";
import { settingsDefinition, stage3Rules, type PairRule } from "../shared/settings";
import { everyAgentSchedule, scheduleRow, type CliDeps } from "./agent-schedules";
import { sha256 } from "./badge";
import { DEFAULT_LIMITS, type Limits } from "./limits";
import { createReads, type Reads, type ReadTime } from "./reads";
import { SCHEDULE_LABEL } from "./run-decision";
import { createStage1 } from "./stage1";
import { createStage2 } from "./stage2";
import { openPrivateStore, privateDir, type PrivateStore } from "./store";
import { readThreads } from "./threads";
import { carriesScreenText, listenerStatusText, log, pairNoteText, rpcError, rpcText, stage2Text, type ScreenText } from "./texts";
import { deleteOwnerSchedule } from "./writes";

type PaseoApi = PluginHookContext["paseo"];

/** An RPC's answer as `server.handle` takes it (the plugin package's `PluginWireInput`, which it does not export). */
type Wire<Value> = Value extends Uint8Array ? Uint8Array : Value;

/**
 * What an RPC's handler gets of its one time limit: its reads, each with what is left of it (a Paseo
 * call no more than the limit for one), and the CLI's settings for a write started now.
 */
interface RpcTime {
  reads: Reads;
  /** The CLI's settings for a call started now, with what is left as its limit. */
  cli(): CliDeps;
}

export interface PluginDeps {
  /** The clock; replaceable for tests. */
  now?: () => Date;
  /** The environment PASEO_HOME is read from; replaceable for tests. */
  env?: NodeJS.ProcessEnv;
  /** The user the private folder must belong to; replaceable for tests. */
  uid?: number;
  /** Any of the plugin's limits (`server/limits.ts`); replaceable for tests. */
  limits?: Partial<Limits>;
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
  const limits: Limits = { ...DEFAULT_LIMITS, ...deps.limits };
  const env = deps.env ?? process.env;
  const reads = createReads({ settings, env, limits });
  // Stage 1 reads Paseo's schedule list under the time limit for one Paseo call, as its other reads.
  const runTime: ReadTime = { paseoMs: () => limits.paseoCallMs, cliMs: () => limits.paseoCallMs };
  const stage1 = createStage1({
    reads: (paseo) => reads.on(paseo, runTime),
    secret: store?.secret ?? null,
    notifications: server.notifications,
    now,
    paseoCallMs: limits.paseoCallMs,
  });
  /**
   * The one time limit of an RPC, started when the RPC begins: each call it makes gets what is left
   * of it (a Paseo call no more than its own limit), so the calls together never exceed it.
   */
  const rpcTime = (paseo: PaseoApi): RpcTime => {
    const end = Date.now() + limits.rpcMs;
    // At least 1 ms: a CLI time limit of 0 would mean none.
    const left = () => Math.max(1, end - Date.now());
    return {
      reads: reads.on(paseo, { paseoMs: () => Math.min(limits.paseoCallMs, left()), cliMs: left }),
      cli: () => ({ env, limits: { cliMs: left(), cliMaxBufferBytes: limits.cliMaxBufferBytes } }),
    };
  };
  const stage2 = createStage2({ store, settings, reads, now, limits, notifications: server.notifications, env });

  const removers = [
    // Stage 1 handles scheduled runs, stage 2 archive when done for message agents; neither throws.
    server.addHook("agent.turn.after", async (event, { paseo }) => {
      stage2.keepPaseo(paseo);
      await Promise.all([stage1.turnAfter(event, paseo), stage2.turnAfter(event, paseo)]);
    }),
    // An agent's start waits on the plugin only for the agent instructions, at most `instructionsMs`.
    server.addHook("agent.open.before", async ({ request }, { paseo }) => {
      stage2.keepPaseo(paseo);
      return stage2.openBefore(request, paseo);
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
    handler: (input: z.output<I>, time: RpcTime) => Wire<z.input<O>> | Promise<Wire<z.input<O>>>,
  ): void {
    server.handle(contract, async (input, { paseo }) => {
      stage2.keepPaseo(paseo);
      try {
        return await handler(input, rpcTime(paseo));
      } catch (error) {
        if (carriesScreenText(error)) throw error;
        log(rpcText.failed(contract.name, error));
        throw rpcError[failure]();
      }
    });
  }

  rpc(seenSchedulesRpc, "agentsUnlisted", async (_input, { reads }) => {
    // One call per page, each with what is left of the RPC's limit, so it holds for all pages together.
    const agents = await reads.openAgents(false);
    if (!agents.ok) throw agents.error;
    const ids = new Set<string>();
    for (const { agent } of agents.value) {
      const id = agent.labels[SCHEDULE_LABEL];
      if (id !== undefined && id.trim() !== "" && agent.background !== true) ids.add(id);
    }
    return { scheduleIds: [...ids].sort() };
  });

  rpc(listsRpc, "listsUnread", async (_input, { reads }) => {
    const lists = await reads.lists();
    if (!lists.ok) throw lists.error;
    return lists.value;
  });

  rpc(pairNotesRpc, "rulesUnchecked", async (_input, { reads }) => {
    const [lists, settings] = await Promise.all([reads.lists(), reads.settings()]);
    if (!lists.ok) throw lists.error;
    if (settings.state === "unread") throw settings.error;
    // An invalid document has no rules the plugin can tell; the screen shows that the check failed.
    if (settings.state === "invalid") throw rpcError.rulesUnchecked();
    return { rules: pairNotes(settings.values.pairs, lists.value) };
  });

  rpc(threadsRpc, "agentsUnlisted", async (_input, { reads }) => {
    if (store === null) throw rpcError.storeUnusable();
    return { threads: await readThreads(reads, store.secret, now()) };
  });

  rpc(agentSchedulesRpc, "notAnswered", async (_input, { reads }) => {
    if (store === null) return { schedules: [], usable: false, listed: false };
    // Every agent schedule, whatever project its mark names; Paseo's project list is not read.
    const state = await reads.settings();
    if (state.state === "unread") log(rpcText.failed(agentSchedulesRpc.name, state.error));
    if (state.state !== "ready") throw rpcError.settingsUnread();
    const values = state.values;
    const read = await reads.scheduleList();
    if (!read.ok) {
      log(rpcText.cliFailed(agentSchedulesRpc.name, "ls", read.why));
      return { schedules: [], usable: true, listed: false };
    }
    const schedules = everyAgentSchedule(store.secret, read.rows).map((schedule) => ({
      ...scheduleRow(schedule),
      projectId: schedule.projectId,
      status: schedule.listed.status,
      stage3On: stage3Rules(values, schedule.projectId) !== null,
    }));
    return { schedules, usable: true, listed: true };
  });

  rpc(deleteAgentScheduleRpc, "scheduleNotDeleted", async ({ id }, { reads, cli }) => {
    if (store === null) throw rpcError.storeUnusable();
    // Only an agent schedule Paseo's list shows with a valid mark reaches the CLI.
    const outcome = await deleteOwnerSchedule(store.secret, reads, cli, id);
    if (!outcome.ok) {
      if (outcome.why === "unlisted") log(rpcText.cliFailed(deleteAgentScheduleRpc.name, "ls", outcome.failure));
      throw outcome.why === "unknown" ? rpcError.notAnAgentSchedule() : rpcError.scheduleNotDeleted();
    }
    if (!outcome.deleted.ok) {
      log(rpcText.cliFailed(deleteAgentScheduleRpc.name, "delete", outcome.deleted.why));
      throw rpcError.scheduleNotDeleted();
    }
    log(rpcText.scheduleDeleted(id));
    return { deleted: true as const };
  });

  rpc(scheduleNotesRpc, "settingsUnread", async (_input, { reads }) => {
    const settings = await reads.settings();
    if (settings.state === "unread") throw settings.error;
    if (settings.state === "invalid") throw rpcError.settingsUnread();
    const ids = settings.values.schedules.map((s) => s.scheduleId).filter((id) => id.trim() !== "");
    if (ids.length === 0) return { listed: true, unlisted: [] };
    // One `ls`, which needs no private folder.
    const read = await reads.scheduleList();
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

// Notes on pair rules that cannot work, for the settings screen. Checked against the lists the form
// offers (`Reads.lists`), so a rule the form could create gets no note. Information only: a note never
// changes which rules count; `pairRule` and the request path decide that.

/** Every reason `rule` cannot work under `lists`, in a fixed order. */
function noteKinds(rule: PairRule, lists: Lists): PairNoteKind[] {
  const kinds: PairNoteKind[] = [];
  const project = (id: string) => lists.projects.find((p) => p.projectId === id);
  if (project(rule.fromProject) === undefined) kinds.push("from-unlisted");
  const to = project(rule.toProject);
  if (to === undefined) kinds.push("to-unlisted");
  // As the request path: without a root path no message agent can be started there.
  else if (!to.rootPath) kinds.push("to-no-root");
  // The lists hold enabled providers only, so a disabled one counts as not offered.
  const provider = lists.providers.find((p) => p.provider === rule.provider);
  if (provider === undefined) kinds.push("provider-not-offered");
  else if (!provider.models.some((m) => m.id === rule.model)) kinds.push("model-not-offered");
  return kinds;
}

/** Each rule, in order, with a note for every reason it cannot work. */
function pairNotes(rules: readonly PairRule[], lists: Lists): PairNotes {
  return rules.map((rule) => ({
    rule: { ...rule },
    notes: noteKinds(rule, lists).map((kind) => ({ kind, text: pairNoteText[kind] })),
  }));
}
