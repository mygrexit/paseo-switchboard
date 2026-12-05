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
 * Every non-archived agent of the host, page by page, Paseo's internal agents included. With
 * `includeBackground`, background agents too. Each page has the time limit for one Paseo call. Throws
 * when the list cannot be read completely, so callers can fail closed.
 */
export async function listOpenAgents(paseo: PaseoApi, includeBackground: boolean, paseoCallMs: number): Promise<AgentEntry[]> {
  const entries: AgentEntry[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const result = await within(
      paseo.agents.list({
        includeBackground,
        // Paseo hides its internal helper agents unless asked; archiving a workspace takes them along.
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
