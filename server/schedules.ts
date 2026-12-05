// The schedule broker (spec #1 "Stage 3: schedules created by agents"): checks every guard rail,
// creates the schedule through Paseo's CLI in the sender's own project, records it as an agent
// schedule, and tells the owner. Nothing in the request chooses the project or the working
// directory, and the prompt reaches the CLI only as the last argument, after `--`.
import type { PluginHookContext, PluginNotifications } from "@getpaseo/plugin/server";
import { pairApproved, type AgentScheduleRules, type Settings } from "../shared/settings";
import { deleteInPaseo, readCurrent, stillCounts } from "./agent-schedules";
import { asArgument, runPaseo, type CliLimits } from "./cli";
import { parseCron, spacing, validTimeZone } from "./cron";
import type { EffectGate } from "./gate";
import { firstLook, forgetPending, keepPending, pendingCount, type Marked } from "./left-behind";
import type { Sender } from "./requests";
import { SCHEDULE_ID, type AgentScheduleEntry, type PrivateStore } from "./store";
import {
  RESPONSES,
  SCHEDULE_NAME_LIMIT,
  detailText,
  schedulePushText,
  type DecisionReason,
  type PushResult,
  type Response,
} from "./texts";

type PaseoApi = PluginHookContext["paseo"];

/** The longest prompt: 4096 UTF-8 bytes, as a message's text. */
export const PROMPT_CAP = 4096;

const SECOND = 1000;
const DAY = 24 * 60 * 60 * SECOND;

export interface ScheduleDeps {
  paseo: PaseoApi;
  store: PrivateStore;
  settings: Settings;
  /** Decides the project's stage-3 rules again on the settings as saved right before the CLI create. */
  gate: EffectGate;
  notifications: PluginNotifications;
  now: Date;
  /** The clock, for when a create's pending clean-up becomes due. */
  clock(): Date;
  /** The plugin's environment; the CLI gets it without `PASEO_AGENT_ID`. */
  env: NodeJS.ProcessEnv;
  cliLimits: CliLimits;
  /** Runs a Paseo call under the time limit for lookups. */
  within<T>(promise: Promise<T>): Promise<T>;
}

export interface ScheduleOutcome {
  response: Response;
  /** The created schedule's ID; null when none was created and kept. */
  schedule: string | null;
  /** The prompt's length in UTF-8 bytes; null when there is no prompt. */
  promptBytes: number | null;
  reason: DecisionReason | null;
  detail: string | null;
}

/**
 * Paseo's duration grammar (`CLI/utils/duration.ts`): whole seconds, or units `s`, `m`, `h`, `d` in
 * any sequence. Read here so the plugin checks the expiry itself and hands Paseo seconds; null when
 * the value is not one, or zero.
 */
function durationMs(value: unknown): number | null {
  if (typeof value !== "string" || value.length > 40) return null;
  let seconds = 0;
  if (/^\d{1,10}$/.test(value)) {
    seconds = Number(value);
  } else {
    if (!/^(?:\d{1,7}[smhd])+$/.test(value)) return null;
    const unit = { s: 1, m: 60, h: 3600, d: 86400 } as const;
    for (const [, amount, u] of value.matchAll(/(\d+)([smhd])/g)) seconds += Number(amount) * unit[u as keyof typeof unit];
  }
  return seconds > 0 ? seconds * SECOND : null;
}

/** An optional string field: absent and null mean none; anything but a string is refused. */
function optionalText(value: unknown): string | null | undefined {
  if (value === undefined || value === null) return null;
  return typeof value === "string" ? value : undefined;
}

export async function newSchedule(
  deps: ScheduleDeps,
  sender: Sender,
  rules: AgentScheduleRules,
  fields: Record<string, unknown>,
): Promise<ScheduleOutcome> {
  let promptBytes: number | null = null;
  const refused = (reason: DecisionReason, detail: string | null = null, response: Response = RESPONSES.notFound): ScheduleOutcome => ({
    response,
    schedule: null,
    promptBytes,
    reason,
    detail,
  });

  const cli = { store: deps.store, env: deps.env, limits: deps.cliLimits };
  /** Entries dropped from the plugin's list on the way, for the log line. */
  let dropped: string | null = null;

  // The prompt: a string is check 6, its length the spec's guard rail. From here on the prompt and
  // the name are held as the CLI will receive them: the arguments, the pending clean-up and its MAC
  // are all built from these two values.
  if (typeof fields.prompt !== "string") return refused("bad-body", null, RESPONSES.badRequest);
  const prompt = asArgument(fields.prompt);
  promptBytes = Buffer.byteLength(prompt, "utf8");
  if (promptBytes > PROMPT_CAP) return refused("prompt-too-large");
  // Paseo refuses an empty prompt; no argument can carry a NUL byte.
  if (prompt.trim() === "" || prompt.includes("\0")) return refused("bad-prompt");

  const givenName = optionalText(fields.name);
  if (givenName === undefined) return refused("bad-name");
  const name = givenName === null ? null : asArgument(givenName);
  if (name !== null && ([...name].length > SCHEDULE_NAME_LIMIT || name.includes("\0"))) return refused("bad-name");

  // Provider and mode: exactly a pair the owner approved for this project. No default.
  const { provider, mode } = fields;
  if (typeof provider !== "string" || typeof mode !== "string" || !pairApproved(rules, provider, mode)) return refused("pair-not-approved");

  // The expiry: mandatory, at most the project's maximum.
  if (fields.expiresIn === undefined || fields.expiresIn === null) return refused("no-expiry");
  const expiryMs = durationMs(fields.expiresIn);
  if (expiryMs === null) return refused("no-expiry");
  if (expiryMs > rules.maxExpiryDays * DAY) return refused("expiry-too-long");

  // The cadence: Paseo's cron grammar, an optional time zone, and no two runs closer than the minimum.
  const timeZone = optionalText(fields.timezone);
  if (timeZone === undefined || (timeZone !== null && !validTimeZone(timeZone))) return refused("bad-time-zone");
  const cron = typeof fields.cron === "string" ? parseCron(fields.cron) : null;
  if (cron === null) return refused("bad-cron");
  const from = deps.now.getTime();
  // The CLI sets the expiry on its own clock, up to one CLI time limit later: the first run must come
  // before the earliest expiry, and the minimum interval holds up to the latest.
  const window = { from, expires: from + expiryMs, until: from + expiryMs + deps.cliLimits.cliMs };
  const runs = spacing(cron, timeZone ?? undefined, window, rules.minIntervalMinutes * 60 * SECOND);
  if (runs === "too-close") return refused("interval-too-short");
  if (runs === "never") return refused("never-runs");

  // The cap: agent schedules of this project that have not expired and that Paseo still lists and has
  // not completed, and the project's pending clean-ups, each of which may still stand for a schedule.
  // Paseo's list is read only at the cap; if it cannot be read, the recorded count stands. Runs in the
  // project's queue, so two requests cannot both take the last place.
  const counted = (entries: readonly AgentScheduleEntry[]) =>
    entries.filter((s) => s.projectId === sender.projectId && stillCounts(s.expiresAt, deps.now)).length +
    pendingCount(cli, sender.projectId, deps.now);
  if (counted(deps.store.agentSchedules()) >= rules.cap) {
    const read = await readCurrent(cli);
    if (!read.ok) return refused("over-cap", detailText.cli("ls", read.why), RESPONSES.tooMany);
    dropped = read.dropped;
    if (counted(read.current.map((c) => c.entry)) >= rules.cap) return refused("over-cap", dropped, RESPONSES.tooMany);
  }

  // The project and its root come from the sender's placement, never from the body.
  const { projects } = await deps.within(deps.paseo.projects.list());
  const project = projects.find((p) => p.projectId === sender.projectId);
  const root = project?.projectRootPath;
  if (typeof root !== "string" || !root.startsWith("/")) return refused("no-root-path");

  const gated = await deps.gate({ effect: "create-schedule", sender, project: sender.projectId, rules });
  if (gated !== null) return refused(gated.reason, gated.detail);

  // The pending clean-up first, with nothing awaited between the gate and the create: whatever
  // becomes of the create, also when this process ends during it, the schedule Paseo may make is
  // looked for and counts toward the cap. Without the entry there is no create.
  const expiresAt = new Date(from + expiryMs);
  let pending: Marked;
  try {
    const making = { projectId: sender.projectId, name, cron: cron.expression, timeZone, provider, mode, root, prompt, from, expiresAt };
    pending = keepPending(cli, making, deps.clock);
  } catch (error) {
    return refused("record-failed", detailText.pendingNotWritten(error));
  }

  const expiresIn = `${Math.round(expiryMs / SECOND)}s`;
  const args = [
    "schedule",
    "create",
    "--cwd",
    root,
    "--cron",
    cron.expression,
    ...(timeZone === null ? [] : ["--timezone", timeZone]),
    "--provider",
    provider,
    "--mode",
    mode,
    "--expires-in",
    expiresIn,
    "--no-archive-on-finish",
    "--name",
    pending.name,
    "--json",
    "--",
    prompt,
  ];
  const created = await runPaseo(args, deps.env, deps.cliLimits);
  // Paseo may have made the schedule even though the call failed, also later: it is looked for until
  // it is found and deleted or can no longer appear, and its entry counts toward the cap until then.
  const leftBehind = async () => {
    const looked = await firstLook(cli, pending, deps.clock);
    return [detailText.leftBehind(looked.result), detailText.later(looked.settled)].filter((part) => part !== null).join("; ");
  };
  if (!created.ok) {
    const failed = detailText.cli("create", created.why);
    if (created.why.kind === "not-started") {
      // No CLI ran, so there is no schedule the entry could stand for.
      forgetPending(cli, pending);
      return refused("cli-failed", failed);
    }
    return refused("cli-failed", `${failed}; ${await leftBehind()}`);
  }
  const id = (created.output as { id?: unknown } | null)?.id;
  if (typeof id !== "string" || !SCHEDULE_ID.test(id)) {
    return refused("cli-failed", `${detailText.noScheduleId}; ${await leftBehind()}`);
  }

  try {
    deps.store.addAgentSchedule({
      id,
      projectId: sender.projectId,
      createdBy: sender.agentId,
      created: deps.now.toISOString(),
      expiresAt: expiresAt.toISOString(),
    });
  } catch (error) {
    // A schedule the plugin cannot record is one it could never list, delete or tidy up. The store
    // keeps in memory what it could not write; it is taken out again, so the schedule is not recorded.
    try {
      deps.store.removeAgentSchedules(new Set([id]));
    } catch {
      // Removed in memory; the file never held it.
    }
    const deleted = await deleteInPaseo(cli, id);
    // While it could not be deleted, its pending clean-up stays: the schedule counts toward the cap
    // and is looked for again like any left-behind one, also after a restart.
    if (deleted.ok) forgetPending(cli, pending);
    return refused("record-failed", detailText.unrecorded(id, error, deleted.ok ? null : deleted.why));
  }
  // Recorded: the entry stands for nothing any more.
  const forgotten = forgetPending(cli, pending);

  const push = await tellOwner(deps, sender, id);
  const detail = [dropped, forgotten === null ? null : detailText.pendingNotRemoved(forgotten.error), detailText.push(push)]
    .filter((part) => part !== null)
    .join("; ");
  return { response: RESPONSES.scheduled(id), schedule: id, promptBytes, reason: null, detail };
}

/** One push to the owner about the new schedule; never retried, never throws. */
async function tellOwner(deps: ScheduleDeps, sender: Sender, id: string): Promise<PushResult> {
  try {
    const result = await deps.within(
      deps.notifications.send({
        ...schedulePushText(deps.settings.pushLanguage, sender.projectName),
        key: `switchboard:schedule:${id}`,
        data: { kind: "agent-schedule" },
      }),
    );
    return { kind: result.status };
  } catch (error) {
    return { kind: "failed", error };
  }
}
