// The effect gate. Every effect (GLOSSARY "Effect": creating an agent, sending a text into an agent,
// creating a schedule) passes through here immediately before its Paseo call: what must still hold
// when the effect happens is decided again. The sender is looked up again (GLOSSARY "Sender": it must
// still exist, not be archived and be placed in the project it was identified in), then a send's
// recipient (it must still be open and placed in the project the pair rule names for it), then the
// settings are read again and the route's rule is decided again on that read. A request may have
// waited in its project's queue or on a slow Paseo call since it was first decided; what the owner
// saved, archived or moved meanwhile counts. A refusal here is a refusal by rule. Paseo offers no
// compare-and-set, so a change made between the answer to a lookup or to the settings read and the
// Paseo call itself still slips through: a few milliseconds. Once the plugin stops, the gate refuses.
import { isDeepStrictEqual } from "node:util";
import { agentScheduleRules, pairRule, type AgentScheduleRules, type PairRule, type Settings } from "../shared/settings";
import type { Sender } from "./requests";
import { detailText, type DecisionReason } from "./texts";

/** The three effects: GLOSSARY "Effect". */
export type Effect = EffectCheck["effect"];

/**
 * What an effect asks the gate: the sender as the request was identified, to be looked up again, and
 * the rule the request was decided on, to be decided again. No effect can be asked for without its
 * sender.
 */
export type EffectCheck = { sender: Sender } & (
  /** Creating the agent for a message: the pair rule must be unchanged. */
  | { effect: "create-agent"; fromProject: string; toProject: string; rule: PairRule }
  /**
   * Sending the framed text into the message's agent: it must still be open and placed in the target
   * project, the pair rule unchanged.
   */
  | { effect: "send-message"; fromProject: string; toProject: string; rule: PairRule; recipient: string }
  /**
   * Sending a reply into the chat that sent the message: it must still be open and placed in the
   * sending project, the pair still allowed.
   */
  | { effect: "send-reply"; fromProject: string; toProject: string; recipient: string }
  /** Running `paseo schedule create`: the project's stage-3 rules must be unchanged. */
  | { effect: "create-schedule"; project: string; rules: AgentScheduleRules }
);

/** Why the gate refused: a reason word and the effect it was refused at, for the log line. */
export interface EffectRefusal {
  reason: DecisionReason;
  detail: string;
  /** For `recipient-gone`: whether Paseo has the recipient archived or does not know it. */
  recipient?: "archived" | "unknown";
}

/**
 * The project a send's recipient must be placed in: the message's agent in the target project, the
 * chat that sent the message in the sending project. A text goes into no project the pair rule does
 * not name.
 */
export function recipientProject(check: Extract<EffectCheck, { recipient: string }>): string {
  return check.effect === "send-message" ? check.toProject : check.fromProject;
}

/** Null when the effect may go ahead, else why not. Never rejects. */
export type EffectGate = (check: EffectCheck) => Promise<EffectRefusal | null>;

/** The settings as saved, or null when they cannot be read in time or are not valid. */
export type CurrentSettings = () => Promise<Settings | null>;

/**
 * How Paseo has an agent now: not at all, archived, or open with the project of its placement (null
 * without one).
 */
export type AgentNow = { state: "unknown" } | { state: "archived" } | { state: "open"; project: { id: string; name: string } | null };

/** Looks an agent up in Paseo; rejects when it cannot tell in time. */
export type AgentLookup = (agentId: string) => Promise<AgentNow>;

/**
 * `stopped` tells whether the plugin has begun to stop: from then on nothing it still has under way
 * reaches an effect, also when its settings read answers after the stop.
 */
export function createEffectGate(current: CurrentSettings, lookUp: AgentLookup, stopped: () => boolean): EffectGate {
  return async (check) => {
    const refuse = (reason: DecisionReason): EffectRefusal => ({ reason, detail: detailText.refusedAt(check.effect) });
    if (stopped()) return refuse("plugin-stopped");
    // The sender and a send's recipient first, so that the settings read stays the last call before
    // the effect.
    let sender: AgentNow;
    try {
      sender = await lookUp(check.sender.agentId);
    } catch {
      return refuse("lookup-failed");
    }
    if (sender.state === "unknown") return refuse("sender-unknown");
    if (sender.state === "archived") return refuse("sender-archived");
    if (sender.project?.id !== check.sender.projectId) return refuse("sender-moved");
    if (check.effect === "send-message" || check.effect === "send-reply") {
      let recipient: AgentNow;
      try {
        recipient = await lookUp(check.recipient);
      } catch {
        return refuse("lookup-failed");
      }
      if (recipient.state !== "open") return { ...refuse("recipient-gone"), recipient: recipient.state };
      if (recipient.project?.id !== recipientProject(check)) return refuse("recipient-moved");
    }
    let settings: Settings | null;
    try {
      settings = await current();
    } catch {
      settings = null;
    }
    if (stopped()) return refuse("plugin-stopped");
    if (settings === null) return refuse("settings-unknown");
    if (!settings.stage2Enabled) return refuse("stage2-off");
    if (check.effect === "create-schedule") {
      const rules = agentScheduleRules(settings, check.project);
      if (rules === null) return refuse("stage3-off");
      return isDeepStrictEqual(rules, check.rules) ? null : refuse("rule-changed");
    }
    const rule = pairRule(settings, check.fromProject, check.toProject);
    if (rule === null) return refuse("pair-not-allowed");
    if (check.effect === "send-reply") return null;
    return isDeepStrictEqual(rule, check.rule) ? null : refuse("rule-changed");
  };
}
