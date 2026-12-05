import type { PluginHookContext } from "@getpaseo/plugin/server";
import { isBlank } from "./answer";
import { within } from "./within";

type AgentHandle = ReturnType<PluginHookContext["paseo"]["agents"]["ref"]>;
type Page = Awaited<ReturnType<AgentHandle["timeline"]["refetch"]>>;

/** What the timeline says about a run's first turn. */
export type FirstTurn =
  | { kind: "unreadable" }
  | { kind: "more-than-one-turn" }
  /** `answer` is the last assistant text of the turn that is not blank, or null when the turn has none. */
  | { kind: "one-turn"; answer: string | null };

/**
 * Reads the latest whole turn, as the `agent.turn.after` hook documents, and checks that it is
 * the agent's only turn and the one the event is about. Anything unclear counts against archiving;
 * a read that fails or exceeds the time limit counts as unreadable.
 */
export async function readFirstTurn(agent: AgentHandle, turnId: string | null, paseoCallMs: number): Promise<FirstTurn> {
  let page: Page;
  try {
    page = await within(
      agent.timeline.refetch({ direction: "tail", limit: 1, wholeTurns: true, projection: "projected" }),
      paseoCallMs,
    );
  } catch {
    return { kind: "unreadable" };
  }
  if (page.error) return { kind: "unreadable" };
  // Anything before the latest turn means the run has more than one.
  if (page.hasOlder) return { kind: "more-than-one-turn" };
  // A turn other than the event's: the event's turn is gone or another one took its place.
  if (turnId !== null && page.entries.some((e) => e.turnId !== undefined && e.turnId !== turnId)) {
    return { kind: "more-than-one-turn" };
  }
  let answer: string | null = null;
  for (const entry of page.entries) {
    if (entry.item.type === "assistant_message" && !isBlank(entry.item.text)) answer = entry.item.text;
  }
  return { kind: "one-turn", answer };
}
