// A reply (spec #1 "Stage 2: reply" and "Thread record"): the thread comes from the replying agent's
// own metadata, never from the body, so only the agent a message started can reply on its thread.
// The reply is counted in the record, sealed again for the same agent, before anything is sent: a
// failure after the count costs a reply but can never let a sixth one through. It goes into the
// chat that sent the message through Paseo's queue for non-agent senders, which waits for the
// running turn to end and never touches an open permission.
import type { PluginHookContext } from "@getpaseo/plugin/server";
import { pairRule, type Settings } from "../shared/settings";
import type { EffectGate } from "./gate";
import type { Sender } from "./requests";
import { REPLY_LIMIT, THREAD_KEY, THREAD_LIFETIME_MS, sealThread, verifyThread } from "./thread";
import { RESPONSES, detailText, nonceFor, replyText, type DecisionReason, type Response } from "./texts";

type PaseoApi = PluginHookContext["paseo"];

export interface ReplyDeps {
  paseo: PaseoApi;
  secret: Buffer;
  settings: Settings;
  /** Decides the pair again on the settings as saved right before the send. */
  gate: EffectGate;
  now: Date;
  /** Runs a Paseo call under the time limit. */
  within<T>(promise: Promise<T>): Promise<T>;
}

export interface ReplyOutcome {
  response: Response;
  /** The thread, once a valid record was found. */
  thread: string | null;
  reason: DecisionReason | null;
  /** More for the log line: a Paseo error's code or class name, a discarded reply. */
  detail: string | null;
}

const refused = (reason: DecisionReason, thread: string | null = null, detail: string | null = null): ReplyOutcome => ({
  response: RESPONSES.notFound,
  thread,
  reason,
  detail,
});

/**
 * Must run inside the sending project's queue: the record is read here, not taken from the sender
 * lookup before the queue, and only a holder placed in the record's target project gets past the
 * checks, so every reply on one thread runs in that one project's queue, one after another.
 */
export async function reply(deps: ReplyDeps, sender: Sender, text: string): Promise<ReplyOutcome> {
  const own = await deps.within(deps.paseo.agents.ref(sender.agentId).refresh());
  if (!own || own.agent.id !== sender.agentId) return refused("no-thread");
  const record = verifyThread(deps.secret, sender.agentId, own.agent.metadata?.[THREAD_KEY]);
  if (record === null) return refused("no-thread");
  const thread = sender.agentId;
  if (record.toProject !== sender.projectId) return refused("thread-elsewhere", thread);
  const age = deps.now.getTime() - Date.parse(record.created);
  if (!(age < THREAD_LIFETIME_MS)) return refused("thread-expired", thread);
  if (record.replies >= REPLY_LIMIT) return refused("thread-used-up", thread);
  // A pair the owner no longer allows takes no more replies either.
  if (pairRule(deps.settings, record.fromProject, record.toProject) === null) return refused("pair-not-allowed", thread);

  let original;
  try {
    original = await deps.within(deps.paseo.agents.ref(record.fromAgent).refresh());
  } catch (error) {
    return refused("lookup-failed", thread, detailText.error(error));
  }
  // Paseo also resolves ID prefixes: only the exact chat that sent the message counts.
  const gone = !original || original.agent.id !== record.fromAgent;
  // A reply is bound to the pair: an open chat placed outside the sending project, or nowhere, is
  // refused before the reply counts, as the gate refuses it right before the send.
  if (!gone && original!.agent.archivedAt == null && original!.project?.projectKey !== record.fromProject) {
    return refused("recipient-moved", thread);
  }

  const counted = sealThread(deps.secret, thread, { ...record, replies: record.replies + 1 });
  try {
    await deps.within(deps.paseo.agents.ref(thread).setMetadata({ [THREAD_KEY]: { ...counted } }));
  } catch (error) {
    return refused("record-failed", thread, detailText.error(error));
  }

  if (gone || original!.agent.archivedAt != null) {
    return { response: RESPONSES.replied, thread, reason: null, detail: detailText.discarded(record.fromAgent, gone ? "unknown" : "archived") };
  }
  // Refused here, the reply stays counted, as after a failed send.
  const gated = await deps.gate({
    effect: "send-reply",
    sender,
    fromProject: record.fromProject,
    toProject: record.toProject,
    recipient: record.fromAgent,
  });
  // The chat was archived (or went) since it was looked up: discarded, as above.
  if (gated?.recipient !== undefined) {
    return { response: RESPONSES.replied, thread, reason: null, detail: detailText.discarded(record.fromAgent, gated.recipient) };
  }
  if (gated !== null) return refused(gated.reason, thread, gated.detail);
  try {
    await deps.within(
      deps.paseo.agents
        .ref(record.fromAgent)
        .send(replyText.prompt(sender.projectName, thread, nonceFor(text), text), { activeTurnBehavior: "queue" }),
    );
  } catch (error) {
    // The reply stays counted: it may have reached Paseo's queue before the error.
    return refused("send-failed", thread, detailText.error(error));
  }
  return { response: RESPONSES.replied, thread, reason: null, detail: null };
}
