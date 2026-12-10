// The threads screen's read (GLOSSARY "Threads screen"): the threads of the last 7 days as the screen
// lists them. It only reads; a row carries no message or reply text, the plugin never reads one.
import type { ThreadRow } from "../shared/rpc";
import type { Reads } from "./reads";
import { REPLY_LIMIT } from "../shared/rpc";
import { THREAD_KEY, THREAD_LIFETIME_MS, verifyThread } from "./thread";

/** How much earlier than its thread record a message agent may have been created and still be read. */
const CREATE_MARGIN_MS = 60 * 60 * 1000;

type Snapshot = { status: string; archivedAt?: string | null };

/**
 * The message agent's state: archived, working while running or starting, error, done, else waiting. A closed
 * agent counts as idle: Paseo closes the runtime of an agent idle for an hour (docs/agents/paseo-facts.md).
 */
/** Whether an agent works: running, or starting. */
export const working = (agent: { status: string }): boolean => agent.status === "running" || agent.status === "initializing";

function stateOf(agent: Snapshot, done: boolean): ThreadRow["state"] {
  if (agent.archivedAt != null) return "archived";
  if (working(agent)) return "working";
  if (agent.status === "error") return "error";
  return done ? "done" : "waiting";
}

/**
 * The threads at `now`, newest first. Rejects with the list's error when Paseo's agent list or project list
 * cannot be read; an origin agent that cannot be read is `unknown`.
 */
export async function readThreads(reads: Reads, secret: Buffer, now: Date): Promise<ThreadRow[]> {
  const [agents, projects] = await Promise.all([
    reads.recentAgents(new Date(now.getTime() - THREAD_LIFETIME_MS - CREATE_MARGIN_MS)),
    reads.projects(),
  ]);
  if (!agents.ok) throw agents.error;
  if (!projects.ok) throw projects.error;
  const nameOf = (id: string) => projects.value.find((p) => p.projectId === id)?.projectDisplayName ?? null;
  const held = agents.value.flatMap(({ agent }) => {
    const record = verifyThread(secret, agent.id, agent.metadata?.[THREAD_KEY]);
    if (record === null) return [];
    const created = Date.parse(record.created);
    if (!(now.getTime() - created < THREAD_LIFETIME_MS)) return [];
    return [{ agent, record, created }];
  });
  const origins = new Map<string, Promise<ThreadRow["origin"]>>();
  const originOf = (agentId: string) => {
    if (!origins.has(agentId)) {
      origins.set(
        agentId,
        reads.agent(agentId).then((now) => (now.state === "unread" ? "unknown" : now.state === "unknown" ? "gone" : now.state)),
      );
    }
    return origins.get(agentId)!;
  };
  const rows = await Promise.all(
    held.map(async ({ agent, record, created }) => ({
      created,
      row: {
        agentId: agent.id,
        title: agent.title ?? null,
        fromProject: { id: record.fromProject, name: nameOf(record.fromProject) },
        toProject: { id: record.toProject, name: nameOf(record.toProject) },
        fromAgent: record.fromAgent,
        created: record.created,
        repliesLeft: REPLY_LIMIT - record.replies,
        done: record.done === true,
        state: stateOf(agent, record.done === true),
        origin: await originOf(record.fromAgent),
      } satisfies ThreadRow,
    })),
  );
  return rows.sort((a, b) => b.created - a.created || a.row.agentId.localeCompare(b.row.agentId)).map(({ row }) => row);
}
