// The decisions of stages 2 and 3: one per route that writes, each the whole of the route's rules on
// reads made when it is called. A request's every write calls its route's decision in full,
// immediately before the Paseo or CLI call (`server/writes.ts`): what the owner saved, archived,
// moved or renamed while the request waited in its project's queue or on another call of its own
// counts. Each decision reads the settings last, so no other call lies between that read and the
// write. A refusal here is a refusal by rule. Paseo offers no compare-and-set, so a change made
// between a decision's reads and the write itself still slips through. Once the plugin stops, every
// decision refuses. Every rule about time is decided on the decision's own decision time (GLOSSARY
// "Write"): one read of the clock right after its last read, before anything else is awaited. Only
// the rate limit keeps the request's arrival (`counted`).
import { isDeepStrictEqual } from "node:util";
import type { PluginHookContext } from "@getpaseo/plugin/server";
import { pairRule, sameProjectAllowed, stage3Rules, type AgentScheduleRules, type PairRule, type PushLanguage, type Settings } from "../shared/settings";
import { agentScheduleOf, agentSchedulesOf, readListed, type AgentSchedule, type CliDeps, type Stage3Deps } from "./agent-schedules";
import { agentNow, type AgentNow } from "./agents";
import type { Counted } from "./rate";
import type { Sender } from "./requests";
import { checkRuns, checkSchedule, type CheckedSchedule } from "./schedule-request";
import type { CliFailure } from "./cli";
import { REPLY_LIMIT, THREAD_KEY, THREAD_LIFETIME_MS, verifyThread, type ThreadRecord } from "./thread";
import { RESPONSES, detailText, type DecisionReason, type Response } from "./texts";
import { within } from "./within";

type PaseoApi = PluginHookContext["paseo"];

/** What every decision of one request reads through. */
export interface DecisionContext {
  /** The Paseo API the request is decided with. */
  paseo: PaseoApi;
  /** The settings as saved, under the time limit for one Paseo call; null when not valid. May reject. */
  settings(): Promise<Settings | null>;
  /** Whether the plugin has begun to stop. */
  stopped(): boolean;
  /** Time limit for one Paseo call. */
  paseoCallMs: number;
  /** This request in its project's rate window, counted at its arrival. */
  counted: Counted;
  /** The plugin's clock: each decision reads it once, after its last read, for its decision time. */
  clock(): Date;
}

/** Why a decision refuses, for the answer and the log line. */
export interface Refusal {
  ok: false;
  reason: DecisionReason;
  response: Response;
  /** More for the log line: a failed read's error code, entries dropped on the way. */
  detail?: string | null;
  /** The request's own body is refused, whatever Paseo and the settings say: no write is named for it. */
  body?: true;
}

const refuse = (reason: DecisionReason, extra: Partial<Omit<Refusal, "ok" | "reason">> = {}): Refusal => ({
  ok: false,
  reason,
  response: RESPONSES.notFound,
  ...extra,
});

/** GLOSSARY "Sender": it must still exist, not be archived and be placed in the project it was identified in. */
async function senderNow(ctx: DecisionContext, sender: Sender): Promise<Extract<AgentNow, { state: "open" }> | Refusal> {
  let now: AgentNow;
  try {
    now = await agentNow(ctx.paseo, sender.agentId, ctx.paseoCallMs);
  } catch (error) {
    return refuse("lookup-failed", { detail: detailText.error(error) });
  }
  if (now.state === "unknown") return refuse("sender-unknown");
  if (now.state === "archived") return refuse("sender-archived");
  if (now.project?.id !== sender.projectId) return refuse("sender-moved");
  return now;
}

/** A send's recipient: open and placed in `project`. */
async function recipientNow(ctx: DecisionContext, agentId: string, project: string): Promise<Refusal | null> {
  let now: AgentNow;
  try {
    now = await agentNow(ctx.paseo, agentId, ctx.paseoCallMs);
  } catch (error) {
    return refuse("lookup-failed", { detail: detailText.error(error) });
  }
  if (now.state !== "open") return refuse("recipient-gone");
  if (now.project?.id !== project) return refuse("recipient-moved");
  return null;
}

const refused = (value: unknown): value is Refusal => typeof value === "object" && value !== null && (value as Refusal).ok === false;

/** The settings as saved; checked for the plugin's stop after the read, so a read that answers after the stop decides nothing. */
async function settingsRead(ctx: DecisionContext): Promise<Settings | Refusal> {
  let settings: Settings | null;
  try {
    settings = await ctx.settings();
  } catch {
    settings = null;
  }
  if (ctx.stopped()) return refuse("plugin-stopped");
  if (settings === null) return refuse("settings-unknown");
  return settings;
}

/**
 * The settings read every decision of stage 2 ends with: valid, stage 2 on, the project within its
 * rate limit.
 */
async function settingsNow(ctx: DecisionContext): Promise<Settings | Refusal> {
  const settings = await settingsRead(ctx);
  if (refused(settings)) return settings;
  if (!settings.stage2Enabled) return refuse("stage2-off");
  if (ctx.counted.over(settings.rateLimitPerHour)) return refuse("rate-limited", { response: RESPONSES.tooMany });
  return settings;
}


/**
 * A stage-3 request on `settings`: the sending project's switch on and the project within its rate
 * limit. With stage 2 off, stage 3 is off too. The first check of every stage-3 route, and part of
 * the decision of each of its writes.
 */
export function admitStage3(settings: Settings, projectId: string, counted: Counted): AgentScheduleRules | Refusal {
  const rules = stage3Rules(settings, projectId);
  if (rules === null) return refuse("stage3-off");
  if (counted.over(settings.rateLimitPerHour)) return refuse("rate-limited", { response: RESPONSES.tooMany });
  return rules;
}

/** Paseo's project list; null when it cannot be read in time or is not a list. */
async function projectsNow(ctx: DecisionContext) {
  try {
    const { projects } = await within(ctx.paseo.projects.list(), ctx.paseoCallMs);
    if (!Array.isArray(projects)) return refuse("projects-unread");
    return projects;
  } catch (error) {
    return refuse("projects-unread", { detail: detailText.error(error) });
  }
}

/** A new message: the request as the sender sent it. */
export interface MessageRequest {
  sender: Sender;
  /** The target project's name as sent; anything but a string names no project. */
  to: unknown;
}

export type MessageDecision =
  | {
      ok: true;
      targetProject: string;
      root: string;
      rule: PairRule;
      /** The clock after the decision's last read: a thread record's `created`. */
      decisionTime: Date;
    }
  | (Refusal & { targetProject: string | null });

/**
 * A new message (spec #1 "Stage 2: new message"): the target by its exact Paseo project name, the
 * sender, with `recipient` that agent open and placed in the target project, then the settings: stage
 * 2 on, the rate limit, the own-project switch, the pair rule, the target's root path.
 */
export async function decideMessage(ctx: DecisionContext, request: MessageRequest, recipient: string | null): Promise<MessageDecision> {
  if (ctx.stopped()) return { ...refuse("plugin-stopped"), targetProject: null };
  if (typeof request.to !== "string") return { ...refuse("unknown-target", { body: true }), targetProject: null };
  const projects = await projectsNow(ctx);
  if (refused(projects)) return { ...projects, targetProject: null };
  const matches = projects.filter((project) => project.projectDisplayName === request.to);
  if (matches.length === 0) return { ...refuse("unknown-target"), targetProject: null };
  if (matches.length > 1) return { ...refuse("ambiguous-target"), targetProject: null };
  const target = matches[0]!;
  const targetProject = target.projectId;
  const no = (refusal: Refusal): MessageDecision => ({ ...refusal, targetProject });

  const sender = await senderNow(ctx, request.sender);
  if (refused(sender)) return no(sender);
  if (recipient !== null) {
    const placed = await recipientNow(ctx, recipient, targetProject);
    if (placed !== null) return no(placed);
  }
  const settings = await settingsNow(ctx);
  const decisionTime = ctx.clock();
  if (refused(settings)) return no(settings);
  // `pairRule` decides; this only tells the log that the own-project switch is what is missing.
  if (targetProject === request.sender.projectId && !sameProjectAllowed(settings, targetProject)) return no(refuse("same-project"));
  const rule = pairRule(settings, request.sender.projectId, targetProject);
  if (rule === null) return no(refuse("pair-not-allowed"));
  if (!target.projectRootPath) return no(refuse("no-root-path"));
  return { ok: true, targetProject, root: target.projectRootPath, rule, decisionTime };
}

export type ReplyDecision =
  | {
      ok: true;
      /** The replying agent's thread record as it is now. */
      record: ThreadRecord;
      /** The thread's origin agent, as Paseo has it now. */
      origin: AgentNow;
    }
  | (Refusal & { thread: string | null });

/**
 * A reply (spec #1 "Stage 2: reply" and "Thread record"): the sender and the thread record it holds,
 * which must verify for it, be bound to its project and be below 5 replies, then the thread's origin
 * agent (when open, still placed in the sending project), then the settings: stage 2 on, the rate
 * limit; the thread younger than 7 days at the decision time, the pair still allowed. After this
 * request counted the reply, `counted` is the record it wrote: the record must still be that one, and
 * the limit holds for the count before it.
 */
export async function decideReply(
  ctx: DecisionContext,
  sender: Sender,
  secret: Buffer,
  counted: ThreadRecord | null,
): Promise<ReplyDecision> {
  if (ctx.stopped()) return { ...refuse("plugin-stopped"), thread: null };
  const own = await senderNow(ctx, sender);
  if (refused(own)) return { ...own, thread: null };
  const record = verifyThread(secret, sender.agentId, own.metadata[THREAD_KEY]);
  if (record === null) return { ...refuse("no-thread"), thread: null };
  const thread = sender.agentId;
  const no = (refusal: Refusal): ReplyDecision => ({ ...refusal, thread });
  if (counted !== null && !isDeepStrictEqual(record, counted)) return no(refuse("thread-changed"));
  if (record.toProject !== sender.projectId) return no(refuse("thread-elsewhere"));
  if ((counted === null ? record.replies : record.replies - 1) >= REPLY_LIMIT) return no(refuse("thread-used-up"));

  let origin: AgentNow;
  try {
    origin = await agentNow(ctx.paseo, record.fromAgent, ctx.paseoCallMs);
  } catch (error) {
    return no(refuse("lookup-failed", { detail: detailText.error(error) }));
  }
  // A reply is bound to the pair: an open origin agent placed outside the sending project, or nowhere, is
  // refused. An archived or unknown one is not: the reply is counted and dropped.
  if (origin.state === "open" && origin.project?.id !== record.fromProject) return no(refuse("recipient-moved"));

  const settings = await settingsNow(ctx);
  const decisionTime = ctx.clock();
  if (refused(settings)) return no(settings);
  const age = decisionTime.getTime() - Date.parse(record.created);
  if (!(age < THREAD_LIFETIME_MS)) return no(refuse("thread-expired"));
  // A pair the owner no longer allows takes no more replies either.
  if (pairRule(settings, record.fromProject, record.toProject) === null) return no(refuse("pair-not-allowed"));
  return { ok: true, record, origin };
}

export type ScheduleDecision =
  | {
      ok: true;
      checked: CheckedSchedule;
      promptBytes: number;
      /** The sender's project root: the schedule's working directory. */
      root: string;
      /** The language of the owner's push, as last read. */
      language: PushLanguage;
      /** The clock after the decision's last read: the expiry in the mark is this plus the requested duration. */
      decisionTime: Date;
    }
  | (Refusal & { promptBytes: number | null });

/**
 * A schedule create (spec #1 "Stage 3", ticket #115): the settings, the project's stage-3 rules and
 * the rate limit; the body against those rules; one `ls` for the cap; the sender project's root path;
 * the sender; then the settings again, last, with the same rules. At the decision time after that
 * read: the body's runs (first run, minimum interval) and the cap.
 */
export async function decideSchedule(
  ctx: DecisionContext,
  deps: Stage3Deps,
  sender: Sender,
  fields: Record<string, unknown>,
): Promise<ScheduleDecision> {
  let promptBytes: number | null = null;
  const no = (refusal: Refusal): ScheduleDecision => ({ ...refusal, promptBytes });
  if (ctx.stopped()) return no(refuse("plugin-stopped"));
  const first = await settingsRead(ctx);
  if (refused(first)) return no(first);
  const rules = admitStage3(first, sender.projectId, ctx.counted);
  if (refused(rules)) return no(rules);
  const check = checkSchedule(fields, rules);
  promptBytes = check.promptBytes;
  if (!check.ok) return no(refuse(check.reason, { response: check.response, body: true }));

  // Paseo's list for the cap. A list that cannot be read refuses (fail closed).
  const listed = await readListed(deps);
  if (!listed.ok) return no(refuse("cli-failed", { detail: detailText.cli("ls", listed.why) }));

  // The project and its root come from the sender's placement, never from the body.
  const projects = await projectsNow(ctx);
  if (refused(projects)) return no(projects);
  const root = projects.find((p) => p.projectId === sender.projectId)?.projectRootPath;
  if (typeof root !== "string" || !root.startsWith("/")) return no(refuse("no-root-path"));

  const own = await senderNow(ctx, sender);
  if (refused(own)) return no(own);
  const last = await settingsRead(ctx);
  const decisionTime = ctx.clock();
  if (refused(last)) return no(last);
  const rulesNow = admitStage3(last, sender.projectId, ctx.counted);
  if (refused(rulesNow)) return no(rulesNow);
  if (!isDeepStrictEqual(rulesNow, rules)) return no(refuse("rule-changed"));

  const runs = checkRuns(check, rules.minIntervalMinutes, decisionTime.getTime(), deps.limits.cliMs);
  if (runs !== null) return no(refuse(runs, { body: true }));
  // The cap: the project's agent schedules in Paseo's list, and its creates with an unclear outcome
  // the list does not show yet. Runs in the project's queue, so two requests cannot both take the
  // last place.
  const shown = new Set<string>();
  for (const row of listed.rows.values()) {
    const marked = agentScheduleOf(deps.secret, row, sender.projectId);
    if (marked !== null) shown.add(marked.random);
  }
  const count = agentSchedulesOf(deps.secret, listed.rows, sender.projectId).length + deps.unclear.count(sender.projectId, decisionTime, shown);
  if (count >= rules.cap) return no(refuse("over-cap", { response: RESPONSES.tooMany }));
  return { ok: true, checked: check.checked, promptBytes: check.promptBytes, root, language: last.pushLanguage, decisionTime };
}

export type DeleteDecision = { ok: true; schedule: AgentSchedule } | Refusal;

/**
 * `DELETE /schedules/<id>`: one `ls`, then the sender, then the settings (stage 3 on for its project,
 * the rate limit), then the schedule: only one whose mark verifies for the sender's project and that
 * Paseo has not completed. The list is read first, so the sender and the settings are read after it.
 */
export async function decideDelete(ctx: DecisionContext, deps: Stage3Deps, sender: Sender, id: string): Promise<DeleteDecision> {
  if (ctx.stopped()) return refuse("plugin-stopped");
  const listed = await readListed(deps);
  if (!listed.ok) return refuse("cli-failed", { detail: detailText.cli("ls", listed.why) });
  const own = await senderNow(ctx, sender);
  if (refused(own)) return own;
  const settings = await settingsRead(ctx);
  if (refused(settings)) return settings;
  const rules = admitStage3(settings, sender.projectId, ctx.counted);
  if (refused(rules)) return rules;
  const schedule = agentSchedulesOf(deps.secret, listed.rows, sender.projectId).find((s) => s.listed.id === id);
  if (schedule === undefined) return refuse("unknown-schedule");
  return { ok: true, schedule };
}

/**
 * The owner's delete on the settings screen: one `ls`, then the projects the page knows of (`projects`:
 * those Paseo lists and those the settings name, whether or not stage 3 is on for them; null when they
 * cannot be read), then the schedule: only one whose mark, signed with `secret`, verifies for one of
 * them and that Paseo has not completed. The owner's own action needs no other rule. `cli` gives each
 * CLI call its limits when it starts.
 */
export async function decideOwnerDelete(
  secret: Buffer,
  cli: () => CliDeps,
  projects: () => Promise<readonly string[] | null>,
  id: string,
): Promise<{ ok: true; schedule: AgentSchedule } | { ok: false; why: "unlisted"; failure: CliFailure } | { ok: false; why: "projects-unread" | "unknown" }> {
  const listed = await readListed(cli());
  if (!listed.ok) return { ok: false, why: "unlisted", failure: listed.why };
  const projectIds = await projects();
  if (projectIds === null) return { ok: false, why: "projects-unread" };
  for (const projectId of projectIds) {
    const schedule = agentSchedulesOf(secret, listed.rows, projectId).find((s) => s.listed.id === id);
    if (schedule !== undefined) return { ok: true, schedule };
  }
  return { ok: false, why: "unknown" };
}
