// Every read the plugin makes of Paseo: an agent, the agent list, the project list, the providers, a
// run's first turn, the settings and Paseo's schedule list. Each read has its time limit inside;
// Paseo has no way to cancel a call, so a late result is ignored. `npm run check:rules` keeps these
// reads out of every other module. The module is created once with the plugin's limits; a caller
// whose reads share a shorter limit (an RPC) or another one (stage 1's schedule list) hands in a
// `ReadTime`, asked when each read begins.
import type { PluginHookContext, PluginSettings } from "@getpaseo/plugin/server";
import type { Lists } from "../shared/rpc";
import type { Settings, settingsDefinition } from "../shared/settings";
import { SCHEDULE_ID, type ListedSchedule } from "./agent-schedules";
import { runPaseo, type CliFailure } from "./cli";
import type { Limits } from "./limits";
import { agentListError } from "./texts";
import { within } from "./within";

type PaseoApi = PluginHookContext["paseo"];
type SettingsDocument = PluginSettings<typeof settingsDefinition.schema>;
type AgentEntry = Awaited<ReturnType<PaseoApi["agents"]["list"]>>["entries"][number];
type Found = NonNullable<Awaited<ReturnType<ReturnType<PaseoApi["agents"]["ref"]>["refresh"]>>>;
type TimelinePage = Awaited<ReturnType<ReturnType<PaseoApi["agents"]["ref"]>["timeline"]["refetch"]>>;
/** One project of Paseo's project list. */
export type PaseoProject = Awaited<ReturnType<PaseoApi["projects"]["list"]>>["projects"][number];

/** The time limits of reads, asked when each read begins. */
export interface ReadTime {
  /** For one Paseo call, a settings read included. */
  paseoMs(): number;
  /** For one CLI call. */
  cliMs(): number;
}

/** An agent as Paseo has it now, with the project of its placement (null without one) and its metadata. */
interface Placed {
  project: { id: string; name: string } | null;
  metadata: Readonly<Record<string, unknown>>;
  /** Paseo's snapshot of the agent. */
  agent: Found["agent"];
}

/** How Paseo has an agent now: not at all, archived, or open. */
export type AgentNow = { state: "unknown" } | ({ state: "archived" } & Placed) | ({ state: "open" } & Placed);

/** A read's answer: its value, or not read (failed or over the time limit) with the error. */
export type Read<T> = { ok: true; value: T } | { ok: false; error: unknown };

/** The settings as saved: valid with their values, invalid, or not read (failed or over the time limit). */
export type SettingsNow = { state: "ready"; values: Settings } | { state: "invalid" } | { state: "unread"; error: unknown };

/** What the timeline says about a run's first turn. */
export type FirstTurn =
  | { kind: "unreadable" }
  | { kind: "more-than-one-turn" }
  /**
   * `answer` is the text of the turn's last assistant message, whatever it holds (a blank one is a
   * report, not a reason to look further back), or null when the turn has no assistant message.
   */
  | { kind: "one-turn"; answer: string | null };

/** Paseo's schedule list by ID, or why it could not be read. */
export type Listed = { ok: true; rows: ReadonlyMap<string, ListedSchedule> } | { ok: false; why: CliFailure };

/** The reads, with one Paseo API and one `ReadTime`. None rejects for a Paseo call that fails or runs late. */
export interface Reads {
  /**
   * The one lookup of an agent: of a run in stage 1, of the sender when a request is identified and in
   * every decision before a write, of a send's recipient and of a reply's origin agent. Only the agent
   * with exactly `agentId` counts; the project ID is the placement's `projectKey`. Unread when it
   * cannot tell in time.
   */
  agent(agentId: string): Promise<AgentNow | { state: "unread"; error: unknown }>;
  /**
   * Every non-archived agent of the host that Paseo lists, page by page, each page under the limit for
   * one Paseo call. With `includeBackground`, background agents too. Paseo lists no agent without a
   * placement and none of its internal helper agents, which it creates without a workspace
   * (docs/agents/paseo-facts.md). Not read when the list cannot be read completely.
   */
  openAgents(includeBackground: boolean): Promise<Read<AgentEntry[]>>;
  /**
   * Every agent Paseo lists, archived ones included and background ones not, created at or after `since`,
   * newest first: the list sorted by creation time, read page by page until a page reaches back before
   * `since` (docs/agents/paseo-facts.md). Not read when the list cannot be read that far.
   */
  recentAgents(since: Date): Promise<Read<AgentEntry[]>>;
  /** Paseo's project list as it answers. */
  projects(): Promise<Read<PaseoProject[]>>;
  /**
   * The project ID of the workspace with exactly `workspaceId`, or null when Paseo does not know it; the
   * same ID an agent's placement names (docs/agents/paseo-facts.md).
   */
  workspaceProject(workspaceId: string): Promise<Read<string | null>>;
  /**
   * The project and provider lists for the settings screen, read at once, so that the screen offers
   * what the request path sees. Not read when either fails.
   */
  lists(): Promise<Read<Lists>>;
  /**
   * The latest whole turn of `agentId`, as the `agent.turn.after` hook documents, checked to be the
   * agent's only turn and the one the event is about (`turnId`). Anything unclear counts against
   * archiving; a read that fails or exceeds the time limit counts as unreadable. Never rejects.
   */
  firstTurn(agentId: string, turnId: string | null): Promise<FirstTurn>;
  /** The settings as saved, unread told apart from invalid. Never rejects. */
  settings(): Promise<SettingsNow>;
  /** Paseo's schedule list from one `paseo schedule ls --json` (`readListed`). Never rejects. */
  scheduleList(): Promise<Listed>;
}

export interface ReadsModule {
  /** The reads with `paseo`, under the plugin's limits unless `time` says otherwise. */
  on(paseo: PaseoApi, time?: ReadTime): Reads;
  /** The settings as saved, under the plugin's limit for one Paseo call; for a caller without a Paseo API. */
  settings(): Promise<SettingsNow>;
}

export interface ReadsDeps {
  settings: SettingsDocument;
  /** The plugin's environment, for Paseo's CLI. */
  env: NodeJS.ProcessEnv;
  limits: Pick<Limits, "paseoCallMs" | "cliMs" | "cliMaxBufferBytes">;
}

const PAGE_SIZE = 200;
/** The most pages read; a host with more agents than this counts as unknown. */
const MAX_PAGES = 50;

/** `work`'s value, or its error as not read. */
async function read<T>(work: () => Promise<T>): Promise<Read<T>> {
  try {
    return { ok: true, value: await work() };
  } catch (error) {
    return { ok: false, error };
  }
}

export function createReads(deps: ReadsDeps): ReadsModule {
  const plain: ReadTime = { paseoMs: () => deps.limits.paseoCallMs, cliMs: () => deps.limits.cliMs };

  async function settings(time: ReadTime): Promise<SettingsNow> {
    let state: Awaited<ReturnType<SettingsDocument["read"]>>;
    try {
      state = await within(deps.settings.read(), time.paseoMs());
    } catch (error) {
      return { state: "unread", error };
    }
    // Only the read counts as unread; an answer that cannot be looked at throws to the caller.
    return state.status === "ready" ? { state: "ready", values: state.values } : { state: "invalid" };
  }

  function on(paseo: PaseoApi, time: ReadTime = plain): Reads {
    return {
      async agent(agentId) {
        const got = await read(() => within(paseo.agents.ref(agentId).refresh(), time.paseoMs()));
        if (!got.ok) return { state: "unread", error: got.error };
        const found = got.value;
        // Paseo also resolves ID prefixes and titles; only the exact agent counts.
        if (!found || found.agent.id !== agentId) return { state: "unknown" };
        const projectId = found.project?.projectKey;
        const placed: Placed = {
          project: !found.project || typeof projectId !== "string" || projectId === "" ? null : { id: projectId, name: found.project.projectName },
          metadata: found.agent.metadata ?? {},
          agent: found.agent,
        };
        return found.agent.archivedAt != null ? { state: "archived", ...placed } : { state: "open", ...placed };
      },

      openAgents: (includeBackground) => read(async () => {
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
            time.paseoMs(),
          );
          entries.push(...result.entries.filter((e) => !e.agent.archivedAt));
          if (!result.pageInfo.hasMore) return entries;
          if (!result.pageInfo.nextCursor) throw agentListError.incomplete();
          cursor = result.pageInfo.nextCursor;
        }
        throw agentListError.incomplete();
      }),

      recentAgents: (since) => read(async () => {
        const entries: AgentEntry[] = [];
        const after = (e: AgentEntry) => Date.parse(e.agent.createdAt) >= since.getTime();
        let cursor: string | undefined;
        for (let page = 0; page < MAX_PAGES; page++) {
          const result = await within(
            paseo.agents.list({
              filter: { includeArchived: true },
              sort: [{ key: "created_at", direction: "desc" }],
              page: cursor ? { limit: PAGE_SIZE, cursor } : { limit: PAGE_SIZE },
            }),
            time.paseoMs(),
          );
          entries.push(...result.entries.filter(after));
          if (!result.pageInfo.hasMore || result.entries.some((e) => !after(e))) return entries;
          if (!result.pageInfo.nextCursor) throw agentListError.incomplete();
          cursor = result.pageInfo.nextCursor;
        }
        throw agentListError.incomplete();
      }),

      projects: () => read(async () => (await within(paseo.projects.list(), time.paseoMs())).projects),

      workspaceProject: (workspaceId) => read(async () => {
        const found = await within(paseo.workspaces.ref(workspaceId).refresh(), time.paseoMs());
        return found && found.id === workspaceId && typeof found.projectId === "string" && found.projectId !== "" ? found.projectId : null;
      }),

      lists: () => read(async () => {
        const [{ projects }, { entries }] = await Promise.all([
          within(paseo.projects.list(), time.paseoMs()),
          within(paseo.providers.snapshot(), time.paseoMs()),
        ]);
        return {
          projects: projects
            .map((p) => ({ projectId: p.projectId, name: p.projectDisplayName, rootPath: p.projectRootPath }))
            .sort((a, b) => a.name.localeCompare(b.name) || a.projectId.localeCompare(b.projectId)),
          providers: entries
            .filter((entry) => entry.enabled !== false)
            .map((entry) => ({
              provider: entry.provider,
              label: entry.label ?? entry.provider,
              models: (entry.models ?? []).map((m) => ({ id: m.id, label: m.label, isDefault: m.isDefault === true })),
              modes: (entry.modes ?? []).map((m) => ({ id: m.id, label: m.label })),
            })),
        };
      }),

      async firstTurn(agentId, turnId) {
        let page: TimelinePage;
        try {
          page = await within(
            paseo.agents.ref(agentId).timeline.refetch({ direction: "tail", limit: 1, wholeTurns: true, projection: "projected" }),
            time.paseoMs(),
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
          if (entry.item.type === "assistant_message") answer = entry.item.text;
        }
        return { kind: "one-turn", answer };
      },

      settings: () => settings(time),

      scheduleList: () => readListed({ env: deps.env, limits: { cliMs: time.cliMs(), cliMaxBufferBytes: deps.limits.cliMaxBufferBytes } }),
    };
  }

  return { on, settings: () => settings(plain) };
}

const text = (value: unknown): string | null => (typeof value === "string" ? value : null);

const CRON_CADENCE = /^cron:(.+?)(?: \(([^()]+)\))?$/;
/** An interval cadence as Paseo's CLI prints it (`formatDurationMs`): hours, minutes and seconds, at least one. */
const EVERY_CADENCE = /^every:(?=\d)(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/;

/** The interval of `cadence` in milliseconds, or null when it is no interval cadence. */
function everyMsOf(cadence: string): number | null {
  const every = EVERY_CADENCE.exec(cadence);
  if (every === null) return null;
  const [hours, minutes, seconds] = [every[1], every[2], every[3]].map((n) => Number(n ?? 0)) as [number, number, number];
  return ((hours * 60 + minutes) * 60 + seconds) * 1000;
}

function listedRow(value: unknown): ListedSchedule | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (typeof row.id !== "string" || !SCHEDULE_ID.test(row.id)) return null;
  const cadence = text(row.cadence) ?? "";
  const cron = CRON_CADENCE.exec(cadence);
  return {
    id: row.id,
    name: text(row.name),
    cron: cron?.[1] ?? null,
    timezone: cron?.[2] ?? null,
    everyMs: everyMsOf(cadence),
    status: text(row.status),
    nextRunAt: text(row.nextRunAt),
    lastRunAt: text(row.lastRunAt),
  };
}

/**
 * Paseo's schedules from one `paseo schedule ls --json`, by ID; a row without a schedule ID is left
 * out. Output that is not a list fails. Paseo's list is not paged: one answer holds every schedule.
 * The one function that runs this CLI command and decides whether it succeeded.
 */
async function readListed(deps: { env: NodeJS.ProcessEnv; limits: Pick<Limits, "cliMs" | "cliMaxBufferBytes"> }): Promise<Listed> {
  const result = await runPaseo(["schedule", "ls", "--json"], deps.env, deps.limits);
  if (!result.ok) return { ok: false, why: result.why };
  if (!Array.isArray(result.output)) return { ok: false, why: { kind: "unexpected-output" } };
  const rows = new Map<string, ListedSchedule>();
  for (const value of result.output) {
    const row = listedRow(value);
    if (row !== null) rows.set(row.id, row);
  }
  return { ok: true, rows };
}
