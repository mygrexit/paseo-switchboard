// A new message (spec #1 "Stage 2: new message"): look the target up by its exact Paseo project
// name, apply the owner's pair rule, start a fresh, idle agent in the target project's root with the
// rule's provider, model and mode, check where Paseo placed it, write the thread record sealed for
// that agent, and only then send it the framed text. Nothing in the request affects the agent's
// configuration.
import type { PluginHookContext } from "@getpaseo/plugin/server";
import { pairRule, sameProjectAllowed, type Settings } from "../shared/settings";
import type { EffectGate } from "./gate";
import type { Sender } from "./requests";
import { THREAD_KEY, sealThread } from "./thread";
import { RESPONSES, detailText, log, messageText, nonceFor, requestError, requestText, type DecisionReason, type Response } from "./texts";

type PaseoApi = PluginHookContext["paseo"];

/** The label on every agent a message started; its value is the sending project's ID. */
export const FROM_PROJECT_LABEL = "switchboard.from-project";

export interface MessageDeps {
  paseo: PaseoApi;
  secret: Buffer;
  settings: Settings;
  /** Decides the pair rule again on the settings as saved right before the create and the send. */
  gate: EffectGate;
  now: Date;
  /** Runs a Paseo call under the time limit for lookups. */
  within<T>(promise: Promise<T>): Promise<T>;
  /** Runs the agent creation under its own, longer time limit. */
  withinCreate<T>(promise: Promise<T>): Promise<T>;
}

export interface MessageOutcome {
  response: Response;
  targetProject: string | null;
  reason: DecisionReason | null;
  /** More for the log line: a Paseo error's code or class name, what became of a discarded agent. */
  detail: string | null;
}

const refused = (reason: DecisionReason, targetProject: string | null = null, detail: string | null = null): MessageOutcome => ({
  response: RESPONSES.notFound,
  targetProject,
  reason,
  detail,
});

/** The ID of the agent `create` answered with; throws when the answer has none. */
function idOf(created: unknown): string {
  const id = (created as { id?: unknown } | null)?.id;
  if (typeof id !== "string" || id === "") throw requestError.noAgentId();
  return id;
}

/**
 * Archives an agent this message created but must not keep; the outcome for the log. Never throws.
 * An agent that holds its thread record loses it first: Paseo may open an archived agent again (a
 * send that completes after its time limit), and without the record it can never reply.
 */
async function discard(deps: MessageDeps, agentId: string, recorded = false): Promise<string> {
  let removal = "";
  if (recorded) {
    try {
      await deps.within(deps.paseo.agents.ref(agentId).setMetadata({ [THREAD_KEY]: null }));
    } catch (error) {
      // The archive below still runs.
      removal = `${detailText.recordNotRemoved(agentId, error)}; `;
    }
  }
  try {
    await deps.within(deps.paseo.agents.ref(agentId).archive());
    return `${removal}${detailText.archived(agentId)}`;
  } catch (error) {
    return `${removal}${detailText.notArchived(agentId, error)}`;
  }
}

export async function newMessage(deps: MessageDeps, sender: Sender, to: unknown, text: string): Promise<MessageOutcome> {
  if (typeof to !== "string") return refused("unknown-target");
  const { projects } = await deps.within(deps.paseo.projects.list());
  const matches = projects.filter((project) => project.projectDisplayName === to);
  if (matches.length === 0) return refused("unknown-target");
  if (matches.length > 1) return refused("ambiguous-target");
  const target = matches[0]!;
  // `pairRule` decides; this only tells the log that the own-project switch is what is missing.
  if (target.projectId === sender.projectId && !sameProjectAllowed(deps.settings, target.projectId)) {
    return refused("same-project", target.projectId);
  }
  const rule = pairRule(deps.settings, sender.projectId, target.projectId);
  if (rule === null) return refused("pair-not-allowed", target.projectId);
  if (!target.projectRootPath) return refused("no-root-path", target.projectId);
  const pair = { sender, fromProject: sender.projectId, toProject: target.projectId, rule };
  const beforeCreate = await deps.gate({ effect: "create-agent", ...pair });
  if (beforeCreate !== null) return refused(beforeCreate.reason, target.projectId, beforeCreate.detail);

  // Neither the record nor the text is part of the create call: the record's MAC binds the new
  // agent's ID, known only after, and the text goes only to an agent placed in B. Without a prompt
  // the agent stays idle.
  const creating = deps.paseo.agents.create({
    cwd: target.projectRootPath,
    config: { provider: `${rule.provider}/${rule.model}`, modeId: rule.mode },
    title: messageText.title(sender.projectName),
    labels: { [FROM_PROJECT_LABEL]: sender.projectId },
  });
  let agentId: string;
  try {
    agentId = idOf(await deps.withinCreate(creating));
  } catch (error) {
    // An agent that appears after the time limit is not kept either. Detached, so it must never
    // reject: an unhandled rejection would end the daemon's plugin process.
    void creating
      .then(async (late) => {
        const lateId = idOf(late);
        try {
          await deps.within(deps.paseo.agents.ref(lateId).archive());
          log(requestText.lateAgent(lateId, null));
        } catch (archiveError) {
          log(requestText.lateAgent(lateId, archiveError));
        }
      })
      .catch(() => undefined);
    return refused("create-failed", target.projectId, detailText.error(error));
  }

  let placement: string | null = null;
  let placed = false;
  try {
    const found = await deps.within(deps.paseo.agents.ref(agentId).refresh());
    placed = found !== null && found.agent.id === agentId && found.project?.projectKey === target.projectId;
  } catch (error) {
    placement = detailText.error(error);
  }
  if (!placed) {
    const discarded = await discard(deps, agentId);
    return refused("wrong-placement", target.projectId, placement === null ? discarded : `${placement}; ${discarded}`);
  }

  const record = sealThread(deps.secret, agentId, {
    v: 1,
    fromAgent: sender.agentId,
    fromProject: sender.projectId,
    toProject: target.projectId,
    created: deps.now.toISOString(),
    replies: 0,
  });
  try {
    await deps.within(deps.paseo.agents.ref(agentId).setMetadata({ [THREAD_KEY]: { ...record } }));
  } catch (error) {
    // Without its record the agent could never reply; it is not kept.
    return refused("record-failed", target.projectId, `${detailText.error(error)}; ${await discard(deps, agentId)}`);
  }

  // Only now does the text leave the plugin: into the agent that is placed in B and holds its
  // record and is still open, while the pair rule it was created under is still the one saved.
  // Paseo's queue without a sending agent ID never touches a pending permission.
  const beforeSend = await deps.gate({ effect: "send-message", ...pair, recipient: agentId });
  if (beforeSend !== null) return refused(beforeSend.reason, target.projectId, `${beforeSend.detail}; ${await discard(deps, agentId, true)}`);
  let sending: Promise<unknown> | undefined;
  try {
    sending = deps.paseo.agents.ref(agentId).send(messageText.prompt(sender.projectName, nonceFor(text), text), { activeTurnBehavior: "queue" });
    await deps.within(sending);
  } catch (error) {
    // A send that completes after the time limit may have reached the discarded agent: it is archived
    // again. Detached, so it must never reject.
    void sending
      ?.then(async () => {
        try {
          await deps.within(deps.paseo.agents.ref(agentId).archive());
          log(requestText.lateSend(agentId, null));
        } catch (archiveError) {
          log(requestText.lateSend(agentId, archiveError));
        }
      })
      .catch(() => undefined);
    return refused("send-failed", target.projectId, `${detailText.error(error)}; ${await discard(deps, agentId, true)}`);
  }
  return { response: RESPONSES.accepted(agentId), targetProject: target.projectId, reason: null, detail: null };
}
