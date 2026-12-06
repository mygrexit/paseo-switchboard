// A reply (spec #1 "Stage 2: reply" and "Thread record"): the thread comes from the replying agent's
// own metadata, never from the body, so only the agent a message started can reply on its thread.
// The reply is counted in the record before anything is sent, then goes into the chat that sent the
// message; each of the two writes decides the reply again in full (`server/writes.ts`).
import type { DecisionContext } from "./request-decision";
import type { Sender } from "./requests";
import { RESPONSES, detailText, type DecisionReason, type Response } from "./texts";
import { countReply, sendReply } from "./writes";

export interface ReplyOutcome {
  response: Response;
  /** The thread, once a valid record was found. */
  thread: string | null;
  reason: DecisionReason | null;
  /** More for the log line: a Paseo error's code or class name, a discarded reply. */
  detail: string | null;
}

/**
 * Must run inside the sending project's queue: the record is read there, and only a holder placed in
 * the record's target project gets past its decision, so every reply on one thread runs in that one
 * project's queue, one after another.
 */
export async function reply(ctx: DecisionContext, secret: Buffer, sender: Sender, text: string): Promise<ReplyOutcome> {
  const counted = await countReply(ctx, sender, secret);
  if (!counted.ok) return { response: counted.response, thread: counted.thread, reason: counted.reason, detail: counted.detail };
  const thread = sender.agentId;
  const record = counted.counted;
  const dropped = (state: "archived" | "unknown"): ReplyOutcome => ({
    response: RESPONSES.replied,
    thread,
    reason: null,
    detail: detailText.discarded(record.fromAgent, state),
  });
  // The chat was archived or is gone: the reply is counted and dropped.
  if (counted.original.state !== "open") return dropped(counted.original.state);
  // Refused here, the reply stays counted, as after a failed send.
  const sent = await sendReply(ctx, sender, secret, record, text);
  if (sent.kind === "sent") return { response: RESPONSES.replied, thread, reason: null, detail: null };
  if (sent.kind === "discarded") return dropped(sent.original);
  return { response: sent.response, thread, reason: sent.reason, detail: sent.detail };
}
