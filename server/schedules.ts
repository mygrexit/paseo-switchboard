// The schedule broker (spec #1 "Stage 3: schedules created by agents"): checks every guard rail,
// creates the schedule through Paseo's CLI in the sender's own project, records it as an agent
// schedule, and tells the owner. Nothing in the request chooses the project or the working
// directory, and the prompt reaches the CLI only as the last argument, after `--`.
import type { PluginHookContext, PluginNotifications } from "@getpaseo/plugin/server";
import { pairApproved, type AgentScheduleRules, type Settings } from "../shared/settings";
import { cronCadence, readCurrent, type CliDeps } from "./agent-schedules";
import { runPaseo, type CliLimits } from "./cli";
import { parseCron, spacing, validTimeZone } from "./cron";
import type { EffectGate } from "./gate";
import type { Sender } from "./requests";
import { SCHEDULE_ID, type AgentScheduleEntry, type PrivateStore } from "./store";
import {
  RESPONSES,
  SCHEDULE_NAME_LIMIT,
  detailText,
  scheduleName,
  schedulePushText,
  type DecisionReason,
  type LeftBehind,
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

/** Whether a recorded agent schedule still counts toward its project's cap: until it expired, with a minute's grace for Paseo's later clock. */
function counts(expiresAt: string, now: Date): boolean {
  return Date.parse(expiresAt) + 60 * SECOND > now.getTime();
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

  // The prompt: a string is check 6, its length the spec's guard rail.
  const prompt = fields.prompt;
  if (typeof prompt !== "string") return refused("bad-body", null, RESPONSES.badRequest);
  promptBytes = Buffer.byteLength(prompt, "utf8");
  if (promptBytes > PROMPT_CAP) return refused("prompt-too-large");
  // Paseo refuses an empty prompt; no argument can carry a NUL byte.
  if (prompt.trim() === "" || prompt.includes("\0")) return refused("bad-prompt");

  const name = optionalText(fields.name);
  if (name === undefined || (name !== null && ([...name].length > SCHEDULE_NAME_LIMIT || name.includes("\0")))) return refused("bad-name");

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
  // The CLI sets the expiry on its own clock, up to one CLI time limit later; the scan covers that too.
  const until = from + expiryMs + deps.cliLimits.cliMs;
  const runs = spacing(cron, timeZone ?? undefined, from, until, rules.minIntervalMinutes * 60 * SECOND);
  if (runs === "too-close") return refused("interval-too-short");
  if (runs === "never") return refused("never-runs");

  // The cap: agent schedules of this project that have not expired and that Paseo still lists and has
  // not completed. Paseo's list is read only at the cap; if it cannot be read, the recorded count
  // stands. Runs in the project's queue, so two requests cannot both take the last place.
  const counted = (entries: readonly AgentScheduleEntry[]) =>
    entries.filter((s) => s.projectId === sender.projectId && counts(s.expiresAt, deps.now)).length;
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

  const expiresIn = `${Math.round(expiryMs / SECOND)}s`;
  const fullName = scheduleName(name, cron.expression);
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
    fullName,
    "--json",
    "--",
    prompt,
  ];
  const gated = await deps.gate({ effect: "create-schedule", project: sender.projectId, rules });
  if (gated !== null) return refused(gated.reason, gated.detail);
  const created = await runPaseo(args, deps.env, deps.cliLimits);
  // Paseo may have made the schedule even though the call failed; one it made is found and deleted.
  const made: Made = { name: fullName, cron: cron.expression, timeZone, provider, mode, root, prompt, from };
  if (!created.ok) {
    const failed = detailText.cli("create", created.why);
    if (created.why.kind === "not-started") return refused("cli-failed", failed);
    return refused("cli-failed", `${failed}; ${detailText.leftBehind(await cleanUp(cli, made))}`);
  }
  const id = (created.output as { id?: unknown } | null)?.id;
  if (typeof id !== "string" || !SCHEDULE_ID.test(id)) {
    return refused("cli-failed", `${detailText.noScheduleId}; ${detailText.leftBehind(await cleanUp(cli, made))}`);
  }

  try {
    deps.store.addAgentSchedule({
      id,
      projectId: sender.projectId,
      createdBy: sender.agentId,
      created: deps.now.toISOString(),
      expiresAt: new Date(from + expiryMs).toISOString(),
    });
  } catch (error) {
    // A schedule the plugin cannot record is one it could never list, delete or tidy up.
    const deleted = await runPaseo(["schedule", "delete", id, "--json"], deps.env, deps.cliLimits);
    return refused("record-failed", detailText.unrecorded(id, error, deleted.ok ? null : deleted.why));
  }

  const push = await tellOwner(deps, sender, id);
  const detail = [dropped, detailText.push(push)].filter((part) => part !== null).join("; ");
  return { response: RESPONSES.scheduled(id), schedule: id, promptBytes, reason: null, detail };
}

/** What a request asked Paseo to create, to recognise the schedule when the create call failed. */
interface Made {
  /** The name as passed, with the "Switchboard: " prefix. */
  name: string;
  cron: string;
  timeZone: string | null;
  provider: string;
  mode: string;
  root: string;
  prompt: string;
  /** When the request began, on the plugin's clock. */
  from: number;
}

/** The most schedules the clean-up inspects after one failed create. */
const CLEAN_UP_CANDIDATES = 5;

/** Whether `paseo schedule inspect --json` shows exactly the schedule `made` describes, created during the request. */
function isMade(value: unknown, id: string, made: Made): boolean {
  if (typeof value !== "object" || value === null) return false;
  const s = value as {
    id?: unknown;
    name?: unknown;
    prompt?: unknown;
    createdAt?: unknown;
    cadence?: { type?: unknown; expression?: unknown; timezone?: unknown } | null;
    target?: { type?: unknown; config?: { provider?: unknown; model?: unknown; cwd?: unknown; modeId?: unknown } | null } | null;
  };
  const config = s.target?.type === "new-agent" ? s.target.config : null;
  const provider = typeof config?.model === "string" ? `${String(config.provider)}/${config.model}` : config?.provider;
  return (
    s.id === id &&
    s.name === made.name &&
    s.prompt === made.prompt &&
    typeof s.createdAt === "string" &&
    Date.parse(s.createdAt) >= made.from &&
    s.cadence?.type === "cron" &&
    s.cadence.expression === made.cron &&
    (s.cadence.timezone ?? null) === made.timeZone &&
    config?.cwd === made.root &&
    provider === made.provider &&
    config?.modeId === made.mode
  );
}

/**
 * After a create call that failed in a way Paseo may still have made the schedule (no answer in
 * time, no usable ID, an error exit): finds that schedule and deletes it, so none escapes the list
 * and the cap. A candidate must be missing from the plugin's list, not completed, and match Paseo's
 * list in name, cadence and target; `inspect` must then show the same prompt, working directory, mode and a
 * creation time no earlier than the request. Never throws.
 */
async function cleanUp(cli: CliDeps, made: Made): Promise<LeftBehind> {
  const listed = await runPaseo(["schedule", "ls", "--json"], cli.env, cli.limits);
  if (!listed.ok) return { kind: "unread", command: "ls", why: listed.why };
  if (!Array.isArray(listed.output)) return { kind: "unread", command: "ls", why: { kind: "unexpected-output" } };
  const cadence = cronCadence(made.cron, made.timeZone);
  const recorded = new Set(cli.store.agentSchedules().map((entry) => entry.id));
  const candidates = listed.output
    .filter((row): row is { id: string } => {
      const r = row as { id?: unknown; name?: unknown; cadence?: unknown; target?: unknown; status?: unknown } | null;
      return (
        typeof r?.id === "string" &&
        SCHEDULE_ID.test(r.id) &&
        !recorded.has(r.id) &&
        r.status !== "completed" &&
        r.name === made.name &&
        r.cadence === cadence &&
        r.target === `new-agent:${made.provider}`
      );
    })
    .map((row) => row.id)
    .slice(0, CLEAN_UP_CANDIDATES);
  const result: LeftBehind = { kind: "checked", deleted: [], notDeleted: [], unchecked: [], failure: null };
  for (const id of candidates) {
    const inspected = await runPaseo(["schedule", "inspect", id, "--json"], cli.env, cli.limits);
    if (!inspected.ok) {
      result.unchecked.push(id);
      result.failure ??= { command: "inspect", why: inspected.why };
      continue;
    }
    // A schedule recorded meanwhile is the plugin's own; never deleted here.
    if (!isMade(inspected.output, id, made) || cli.store.agentSchedules().some((entry) => entry.id === id)) continue;
    const deleted = await runPaseo(["schedule", "delete", id, "--json"], cli.env, cli.limits);
    if (deleted.ok) result.deleted.push(id);
    else {
      result.notDeleted.push(id);
      result.failure ??= { command: "delete", why: deleted.why };
    }
  }
  return result;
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
