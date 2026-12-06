// A new message (spec #1 "Stage 2: new message"): start a fresh, idle agent in the target project's
// root with the pair rule's provider, model and mode, write the thread record sealed for that agent
// once Paseo placed it in the target project, and only then send it the framed text. Each of the three
// writes decides the message again in full (`server/writes.ts`); an agent the request created and
// must not keep is archived. Nothing in the request affects the agent's configuration.
import type { DecisionContext } from "./request-decision";
import type { Sender } from "./requests";
import { RESPONSES, type DecisionReason, type Response } from "./texts";
import { createMessageAgent, discardMessageAgent, sendMessage, writeThreadRecord } from "./writes";

export interface MessageDeps {
  ctx: DecisionContext;
  secret: Buffer;
  /** The time limit for creating the agent. */
  paseoCreateMs: number;
}

export interface MessageOutcome {
  response: Response;
  targetProject: string | null;
  reason: DecisionReason | null;
  /** More for the log line: a Paseo error's code or class name, what became of a discarded agent. */
  detail: string | null;
}

export async function newMessage(deps: MessageDeps, sender: Sender, to: unknown, text: string): Promise<MessageOutcome> {
  const request = { sender, to };
  const created = await createMessageAgent(deps.ctx, request, deps.paseoCreateMs);
  if (!created.ok) return { response: created.response, targetProject: created.targetProject, reason: created.reason, detail: created.detail };
  const { made } = created;
  const refused = async (
    refusal: { reason: DecisionReason; response: Response; detail: string | null },
    recorded: boolean,
  ): Promise<MessageOutcome> => {
    const discarded = await discardMessageAgent(deps.ctx, made.agentId, recorded);
    return {
      response: refusal.response,
      targetProject: made.targetProject,
      reason: refusal.reason,
      detail: refusal.detail === null ? discarded : `${refusal.detail}; ${discarded}`,
    };
  };

  // Without its record the agent could never reply; an agent Paseo placed elsewhere never gets one.
  const unrecorded = await writeThreadRecord(deps.ctx, request, made, deps.secret);
  if (unrecorded !== null) return refused(unrecorded, false);
  // Only now does the text leave the plugin: into the agent that is placed in the target project,
  // holds its record and is still open, while the pair rule it was created under is still the one
  // saved.
  const unsent = await sendMessage(deps.ctx, request, made, text);
  if (unsent !== null) return refused(unsent, true);
  return { response: RESPONSES.accepted(made.agentId), targetProject: made.targetProject, reason: null, detail: null };
}
