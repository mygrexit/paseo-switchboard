// The schedule list's read (GLOSSARY "Schedule list"): every schedule Paseo's list shows, with its project and its
// last run. It only reads: one `paseo schedule ls --json`, the agent list back to 35 days, and the project list. No
// prompt reaches the answer: the plugin reads none.
import type { ScheduleListRow, ScheduleRun } from "../shared/rpc";
import { agentScheduleOf, withoutMark } from "./agent-schedules";
import type { CliFailure } from "./cli";
import type { Reads } from "./reads";
import { RUN_RECORD_KEY, runScheduleOf } from "./run-decision";

/** How far back the newest run of a schedule is looked for. */
export const RUNS_BACK_MS = 35 * 24 * 60 * 60 * 1000;

type Entry = Extract<Awaited<ReturnType<Reads["recentAgents"]>>, { ok: true }>["value"][number];

/** A run's result: its run record's outcome, else what its agent does now; null when neither says. */
function resultOf(agent: Entry["agent"]): ScheduleRun["result"] {
  const record = agent.metadata?.[RUN_RECORD_KEY] as { outcome?: unknown } | undefined;
  if (record?.outcome === "reported") return "report";
  if (record?.outcome === "archived") return "nothing";
  if (agent.status === "running" || agent.status === "initializing") return "running";
  if (agent.status === "error") return "error";
  return null;
}

/**
 * Paseo's schedules at `now`, in its order. `secret` tells agent schedules by their marks (null: none can be told).
 * Not listed when `ls` fails; runs not read when the agent list cannot be read back far enough.
 */
export async function readScheduleList(
  reads: Reads,
  secret: Buffer | null,
  now: Date,
): Promise<{ listed: boolean; runsRead: boolean; schedules: ScheduleListRow[]; lsFailed: CliFailure | null; runsError: unknown }> {
  const [listed, agents, projects] = await Promise.all([
    reads.scheduleList(),
    reads.recentAgents(new Date(now.getTime() - RUNS_BACK_MS)),
    reads.projects(),
  ]);
  const nameOf = (id: string) => (projects.ok ? (projects.value.find((p) => p.projectId === id)?.projectDisplayName ?? null) : null);
  // The newest run of each schedule: the list comes newest first.
  const newest = new Map<string, Entry>();
  for (const entry of agents.ok ? agents.value : []) {
    const id = runScheduleOf(entry.agent);
    if (id !== null && !newest.has(id)) newest.set(id, entry);
  }
  const runsError = agents.ok ? null : agents.error;
  if (!listed.ok) return { listed: false, runsRead: agents.ok, schedules: [], lsFailed: listed.why, runsError };
  const schedules = [...listed.rows.values()].map((row): ScheduleListRow => {
    const marked = secret === null ? null : agentScheduleOf(secret, row);
    const run = newest.get(row.id);
    const projectId = marked?.projectId ?? run?.project?.projectKey ?? null;
    return {
      id: row.id,
      name: row.name === null ? null : marked === null ? row.name : withoutMark(row.name),
      agent: marked !== null,
      project: projectId === null ? null : { id: projectId, name: nameOf(projectId) },
      cron: row.cron,
      timezone: row.timezone,
      everyMs: row.everyMs,
      status: row.status,
      nextRunAt: row.nextRunAt,
      lastRun:
        run !== undefined
          ? { at: run.agent.createdAt, result: resultOf(run.agent) }
          : row.lastRunAt === null
            ? null
            : { at: row.lastRunAt, result: null },
    };
  });
  return { listed: true, runsRead: agents.ok, schedules, lsFailed: null, runsError };
}
