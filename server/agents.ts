import type { PluginHookContext } from "@getpaseo/plugin/server";
import { agentListText } from "./texts";
import { within } from "./within";

type PaseoApi = PluginHookContext["paseo"];
type AgentEntry = Awaited<ReturnType<PaseoApi["agents"]["list"]>>["entries"][number];

const PAGE_SIZE = 200;
/** The most pages read; a host with more agents than this counts as unknown. */
const MAX_PAGES = 50;

export class IncompleteListError extends Error {
  constructor() {
    super(agentListText.incomplete);
  }
}

/**
 * Every non-archived agent of the host that Paseo lists, page by page. With `includeBackground`,
 * background agents too. Paseo lists no agent without a placement and none of its internal helper
 * agents, which it creates without a workspace (docs/agents/paseo-facts.md). Each page has the time
 * limit for one Paseo call. Throws when the list cannot be read completely, so callers can fail closed.
 */
export async function listOpenAgents(paseo: PaseoApi, includeBackground: boolean, paseoCallMs: number): Promise<AgentEntry[]> {
  const entries: AgentEntry[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const result = await within(
      paseo.agents.list({
        includeBackground,
        // Paseo 0.18.2 ignores `includeInternal`; asked anyway, in case a later Paseo lists them.
        filter: { includeArchived: false, includeBackground, includeInternal: true },
        page: cursor ? { limit: PAGE_SIZE, cursor } : { limit: PAGE_SIZE },
      }),
      paseoCallMs,
    );
    entries.push(...result.entries.filter((e) => !e.agent.archivedAt));
    if (!result.pageInfo.hasMore) return entries;
    if (!result.pageInfo.nextCursor) throw new IncompleteListError();
    cursor = result.pageInfo.nextCursor;
  }
  throw new IncompleteListError();
}

/**
 * How Paseo has an agent now: not at all, archived, or open with the project of its placement (null
 * without one) and its metadata.
 */
export type AgentNow =
  | { state: "unknown" }
  | { state: "archived" }
  | { state: "open"; project: { id: string; name: string } | null; metadata: Readonly<Record<string, unknown>> };

/**
 * The one lookup of an agent, under the time limit for one Paseo call: of the sender when a request
 * is identified and in every decision before a write, of a send's recipient and of a reply's
 * original chat. Rejects when it cannot tell in time.
 */
export async function agentNow(paseo: PaseoApi, agentId: string, paseoCallMs: number): Promise<AgentNow> {
  const found = await within(paseo.agents.ref(agentId).refresh(), paseoCallMs);
  // Paseo also resolves ID prefixes; only the exact agent counts.
  if (!found || found.agent.id !== agentId) return { state: "unknown" };
  if (found.agent.archivedAt != null) return { state: "archived" };
  const metadata = found.agent.metadata ?? {};
  const projectId = found.project?.projectKey;
  if (!found.project || typeof projectId !== "string" || projectId === "") return { state: "open", project: null, metadata };
  return { state: "open", project: { id: projectId, name: found.project.projectName }, metadata };
}
