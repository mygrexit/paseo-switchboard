// Stage 2's decision for archive when done (GLOSSARY "Archive when done"), on the `agent.turn.after`
// hook: the one decision of the archive of a message agent whose turn completed. The write calls it in
// full, immediately before its Paseo call (`archiveDone` in `server/writes.ts`). It reads the agent
// again and the settings last; the event's snapshot only keeps agents without a thread record from
// being read at all.
import type { PluginHookContext } from "@getpaseo/plugin/server";
import { pairRule } from "../shared/settings";
import type { Reads } from "./reads";
import type { TurnAfter } from "./run-decision";
import { THREAD_KEY, verifyThread } from "./thread";

type PaseoApi = PluginHookContext["paseo"];

/**
 * Why an agent is not archived when done; fixed words for the log. `quiet` reasons are every agent's
 * normal case (no message agent, the switch off) and get no log line.
 */
export type DoneReason =
  | "outcome-not-completed"
  | "no-store"
  | "agent-gone"
  | "archived"
  | "busy"
  | "no-thread"
  | "not-done"
  | "switch-off"
  | "plugin-stopped"
  | "thread-elsewhere"
  | "settings-unknown"
  | "stage2-off"
  | "pair-not-allowed";

const QUIET: ReadonlySet<DoneReason> = new Set(["outcome-not-completed", "no-store", "agent-gone", "archived", "no-thread", "not-done", "switch-off"]);

export type DoneDecision =
  | { archive: true }
  | { archive: false; reason: DoneReason; quiet: boolean }
  /** The agent, whose snapshot holds a thread record, could not be read again: it is kept. */
  | { archive: false; reason: "agent-unreadable"; quiet: false; error: unknown };

export interface DoneDecisionDeps {
  /** Stage 2's reads with `paseo`, each under the time limit for one Paseo call. */
  reads(paseo: PaseoApi): Reads;
  /** The secret thread records are sealed with; null without the private store. */
  secret: Buffer | null;
  /** Whether the plugin has begun to stop. */
  stopped(): boolean;
}

const keep = (reason: DoneReason): DoneDecision => ({ archive: false, reason, quiet: QUIET.has(reason) });

/**
 * Archive when done, decided now: the turn completed; the agent, read again, open, idle and holding a thread
 * record that verifies for it and is marked done by a reply, placed in the record's target project; then the
 * settings: valid, stage 2 on, the record's pair allowed by its one rule, and that rule's switch on. An agent
 * whose snapshot in the event holds no verifying record (done or not) is left alone without a read. Premise: a
 * message agent's thread record is written before its message is sent, so before its first turn, and is only
 * ever removed after that; a snapshot taken at a turn's end has it. The snapshot only holds back, it never
 * decides an archive.
 */
export async function decideDone(deps: DoneDecisionDeps, event: TurnAfter, paseo: PaseoApi): Promise<DoneDecision> {
  if (event.outcome.kind !== "completed") return keep("outcome-not-completed");
  const { secret } = deps;
  if (secret === null) return keep("no-store");
  const agentId = event.agent.id;
  if (verifyThread(secret, agentId, event.agent.metadata?.[THREAD_KEY]) === null) return keep("no-thread");
  if (deps.stopped()) return keep("plugin-stopped");
  const reads = deps.reads(paseo);
  const now = await reads.agent(agentId);
  if (now.state === "unread") return { archive: false, reason: "agent-unreadable", quiet: false, error: now.error };
  if (now.state === "unknown") return keep("agent-gone");
  if (now.state === "archived") return keep("archived");
  // Paseo sets an agent idle before it reports the turn's end; anything else means a next turn (a message
  // queued behind this one) or an error, and archiving would end it. Premise of archiving after this read: no
  // next turn starts before the archive, one Paseo call later; accepted (GLOSSARY "Archive when done").
  if (now.agent.status !== "idle") return keep("busy");
  const record = verifyThread(secret, agentId, now.metadata[THREAD_KEY]);
  if (record === null) return keep("no-thread");
  if (record.done !== true) return keep("not-done");
  if (now.project?.id !== record.toProject) return keep("thread-elsewhere");
  const settings = await reads.settings();
  if (deps.stopped()) return keep("plugin-stopped");
  if (settings.state !== "ready") return keep("settings-unknown");
  if (!settings.values.stage2Enabled) return keep("stage2-off");
  const rule = pairRule(settings.values, record.fromProject, record.toProject);
  if (rule === null) return keep("pair-not-allowed");
  if (rule.archiveWhenDone !== true) return keep("switch-off");
  return { archive: true };
}
