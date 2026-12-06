// The decisions of stages 2 and 3: one per route that writes, each the whole of the route's rules on
// reads made when it is called. A request's every write calls its route's decision in full,
// immediately before the Paseo or CLI call (`server/writes.ts`): what the owner saved, archived,
// moved or renamed while the request waited in its project's queue or on another call of its own
// counts. Each decision reads the settings last, so no other call lies between that read and the
// write. A refusal here is a refusal by rule. Paseo offers no compare-and-set, so a change made
// between a decision's reads and the write itself still slips through. Once the plugin stops, every
// decision refuses. Every rule about time is decided on the decision's own decision time (GLOSSARY
// "Write"): one read of the clock right after its last read, before anything else is awaited. Only
// the rate limit keeps the request's arrival (`counted`). A decision's refusal names in its detail the
// write it did not reach, except for the request's own body and, for a delete, a list that cannot be
// read or an ID that is no agent schedule of the project.
import { isDeepStrictEqual } from "node:util";
import type { PluginHookContext, PluginNotifications } from "@getpaseo/plugin/server";
import { pairRule, sameProjectAllowed, stage3Rules, type AgentScheduleRules, type PairRule, type PushLanguage, type Settings } from "../shared/settings";
import {
  agentScheduleOf,
  agentSchedulesOf,
  canMark,
  everyAgentSchedule,
  readListed,
  type AgentSchedule,
  type CliDeps,
  type UnclearCreates,
} from "./agent-schedules";
import { agentNow, type AgentNow } from "./agents";
import type { Counted } from "./rate";
import type { RequestLimits, Sender } from "./requests";
import { checkRuns, checkSchedule, type CheckedSchedule } from "./schedule-request";
import type { CliFailure } from "./cli";
import { REPLY_LIMIT, THREAD_KEY, THREAD_LIFETIME_MS, verifyThread, type ThreadRecord } from "./thread";
import { RESPONSES, detailText, type DecisionReason, type Response, type WriteKind } from "./texts";
import { within } from "./within";

type PaseoApi = PluginHookContext["paseo"];

/**
 * What every decision and write of one request needs, built once the sender is identified and the
 * request counted. It is what a read of Paseo's schedule list needs too (`readListed`).
 */
export interface RequestContext extends CliDeps {
  /** The agent the request comes from, as identified; every decision looks it up again. */
  sender: Sender;
  /** The Paseo API the request is decided with. */
  paseo: PaseoApi;
  /** The settings as saved, under the time limit for one Paseo call; null when not valid. May reject. */
  settings(): Promise<Settings | null>;
  /** Whether the plugin has begun to stop. */
  stopped(): boolean;
  /** This request in its project's rate window, counted at its arrival. */
  counted: Counted;
  /** The plugin's clock: each decision reads it once, after its last read, for its decision time. */
  clock(): Date;
  /** The secret thread records and marks are signed with. */
  secret: Buffer;
  /** The time limits of a Paseo call, an agent create and a CLI call. */
  limits: RequestLimits;
  /** Stage 3's creates with an unclear outcome, in memory only, shared by every request. */
  unclear: UnclearCreates;
  /** The owner's pushes. */
  notifications: PluginNotifications;
}

/** A request refused, by its route, a decision or a write: the reason and answer, and more for the log line. */
export interface Refusal {
  ok: false;
  reason: DecisionReason;
  response: Response;
  /** More for the log line: a failed read's error code, the write a decision did not reach; null when none. */
  detail: string | null;
}

export const refuse = (reason: DecisionReason, response: Response = RESPONSES.notFound, detail: string | null = null): Refusal => ({
  ok: false,
  reason,
  response,
  detail,
});

export const isRefusal = (value: unknown): value is Refusal =>
  typeof value === "object" && value !== null && (value as Refusal).ok === false;

/** A decision's refusal before `write`: the log also says which write it did not reach (not for a refused body). */
const before =
  (write: WriteKind) =>
  (refusal: Refusal): Refusal => ({ ...refusal, detail: detailText.joined([refusal.detail, detailText.refusedAt(write)]) });

/** GLOSSARY "Sender": it must still exist, not be archived and be placed in the project it was identified in. */
async function senderNow(ctx: RequestContext): Promise<Extract<AgentNow, { state: "open" }> | Refusal> {
  const { sender } = ctx;
  let now: AgentNow;
  try {
    now = await agentNow(ctx.paseo, sender.agentId, ctx.limits.paseoCallMs);
  } catch (error) {
    return refuse("lookup-failed", RESPONSES.notFound, detailText.error(error));
  }
  if (now.state === "unknown") return refuse("sender-unknown");
  if (now.state === "archived") return refuse("sender-archived");
  if (now.project?.id !== sender.projectId) return refuse("sender-moved");
  return now;
}

/** A send's recipient: open and placed in `project`. */
async function recipientNow(ctx: RequestContext, agentId: string, project: string): Promise<Refusal | null> {
  let now: AgentNow;
  try {
    now = await agentNow(ctx.paseo, agentId, ctx.limits.paseoCallMs);
  } catch (error) {
    return refuse("lookup-failed", RESPONSES.notFound, detailText.error(error));
  }
  if (now.state !== "open") return refuse("recipient-gone");
  if (now.project?.id !== project) return refuse("recipient-moved");
  return null;
}

/** The settings as saved; checked for the plugin's stop after the read, so a read that answers after the stop decides nothing. */
async function settingsRead(ctx: RequestContext): Promise<Settings | Refusal> {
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
async function settingsNow(ctx: RequestContext): Promise<Settings | Refusal> {
  const settings = await settingsRead(ctx);
  if (isRefusal(settings)) return settings;
  if (!settings.stage2Enabled) return refuse("stage2-off");
  if (ctx.counted.over(settings.rateLimitPerHour)) return refuse("rate-limited", RESPONSES.tooMany);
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
  if (counted.over(settings.rateLimitPerHour)) return refuse("rate-limited", RESPONSES.tooMany);
  return rules;
}

/** Paseo's project list; null when it cannot be read in time or is not a list. */
async function projectsNow(ctx: RequestContext) {
  try {
    const { projects } = await within(ctx.paseo.projects.list(), ctx.limits.paseoCallMs);
    if (!Array.isArray(projects)) return refuse("projects-unread");
    return projects;
  } catch (error) {
    return refuse("projects-unread", RESPONSES.notFound, detailText.error(error));
  }
}

/** An agent a message created: its ID, and the target project and rule its create was decided on. */
export interface MadeAgent {
  agentId: string;
  targetProject: string;
  rule: PairRule;
}

/** Which write of a message is decided: the create, or a write into the agent it created. */
export type MessageWrite = { write: "create-agent" } | { write: "write-record" | "send-message"; made: MadeAgent };

/** A message decided, with the target project once the decision found it, refused or not. */
export type MessageDecision = (
  | {
      ok: true;
      targetProject: string;
      root: string;
      rule: PairRule;
      /** The clock after the decision's last read: a thread record's `created`. */
      decisionTime: Date;
    }
  | Refusal
) & { targetProject: string | null };

/**
 * A new message (spec #1 "Stage 2: new message"): the target `to` (as the sender sent it) by its exact
 * Paseo project name, the sender, for a write into the agent the message created that agent open and
 * placed in the target project, then the settings: stage 2 on, the rate limit, the own-project switch,
 * the pair rule, the target's root path. For such a write, target and rule must still be the ones the
 * agent was created on.
 */
export async function decideMessage(ctx: RequestContext, to: unknown, at: MessageWrite): Promise<MessageDecision> {
  const no = before(at.write);
  if (ctx.stopped()) return { ...no(refuse("plugin-stopped")), targetProject: null };
  if (typeof to !== "string") return { ...refuse("unknown-target"), targetProject: null };
  const projects = await projectsNow(ctx);
  if (isRefusal(projects)) return { ...no(projects), targetProject: null };
  const matches = projects.filter((project) => project.projectDisplayName === to);
  if (matches.length === 0) return { ...no(refuse("unknown-target")), targetProject: null };
  if (matches.length > 1) return { ...no(refuse("ambiguous-target")), targetProject: null };
  const target = matches[0]!;
  const targetProject = target.projectId;
  const refusedIn = (refusal: Refusal): MessageDecision => ({ ...no(refusal), targetProject });

  const sender = await senderNow(ctx);
  if (isRefusal(sender)) return refusedIn(sender);
  if (at.write !== "create-agent") {
    const placed = await recipientNow(ctx, at.made.agentId, targetProject);
    if (placed !== null) return refusedIn(placed);
  }
  const settings = await settingsNow(ctx);
  const decisionTime = ctx.clock();
  if (isRefusal(settings)) return refusedIn(settings);
  const from = ctx.sender.projectId;
  // `pairRule` decides; this only tells the log that the own-project switch is what is missing.
  if (targetProject === from && !sameProjectAllowed(settings, targetProject)) return refusedIn(refuse("same-project"));
  const rule = pairRule(settings, from, targetProject);
  if (rule === null) return refusedIn(refuse("pair-not-allowed"));
  if (!target.projectRootPath) return refusedIn(refuse("no-root-path"));
  if (at.write !== "create-agent") {
    if (targetProject !== at.made.targetProject) return refusedIn(refuse("target-changed"));
    if (!isDeepStrictEqual(rule, at.made.rule)) return refusedIn(refuse("rule-changed"));
  }
  return { ok: true, targetProject, root: target.projectRootPath, rule, decisionTime };
}

/** A reply decided, with the thread once a valid thread record was found, refused or not. */
export type ReplyDecision = (
  | {
      ok: true;
      /** The replying agent's thread record as it is now. */
      record: ThreadRecord;
      /** The thread's origin agent, as Paseo has it now. */
      origin: AgentNow;
    }
  | Refusal
) & { thread: string | null };

/**
 * A reply (spec #1 "Stage 2: reply" and "Thread record"): the sender and the thread record it holds,
 * which must verify for it, be bound to its project and be below 5 replies, then the thread's origin
 * agent (when open, still placed in the sending project), then the settings: stage 2 on, the rate
 * limit; the thread younger than 7 days at the decision time, the pair still allowed. `counted` null:
 * the decision of the reply's count. Otherwise the decision of its send, after this request counted
 * the reply: `counted` is the record it wrote, the record must still be that one, and the limit holds
 * for the count before it.
 */
export async function decideReply(ctx: RequestContext, counted: ThreadRecord | null): Promise<ReplyDecision> {
  const no = before(counted === null ? "count-reply" : "send-reply");
  if (ctx.stopped()) return { ...no(refuse("plugin-stopped")), thread: null };
  const own = await senderNow(ctx);
  if (isRefusal(own)) return { ...no(own), thread: null };
  const record = verifyThread(ctx.secret, ctx.sender.agentId, own.metadata[THREAD_KEY]);
  if (record === null) return { ...no(refuse("no-thread")), thread: null };
  const thread = ctx.sender.agentId;
  const refusedOn = (refusal: Refusal): ReplyDecision => ({ ...no(refusal), thread });
  if (counted !== null && !isDeepStrictEqual(record, counted)) return refusedOn(refuse("thread-changed"));
  if (record.toProject !== ctx.sender.projectId) return refusedOn(refuse("thread-elsewhere"));
  if ((counted === null ? record.replies : record.replies - 1) >= REPLY_LIMIT) return refusedOn(refuse("thread-used-up"));

  let origin: AgentNow;
  try {
    origin = await agentNow(ctx.paseo, record.fromAgent, ctx.limits.paseoCallMs);
  } catch (error) {
    return refusedOn(refuse("lookup-failed", RESPONSES.notFound, detailText.error(error)));
  }
  // A reply is bound to the pair: an open origin agent placed outside the sending project, or nowhere, is
  // refused. An archived or unknown one is not: the reply is counted and dropped.
  if (origin.state === "open" && origin.project?.id !== record.fromProject) return refusedOn(refuse("recipient-moved"));

  const settings = await settingsNow(ctx);
  const decisionTime = ctx.clock();
  if (isRefusal(settings)) return refusedOn(settings);
  const age = decisionTime.getTime() - Date.parse(record.created);
  if (!(age < THREAD_LIFETIME_MS)) return refusedOn(refuse("thread-expired"));
  // A pair the owner no longer allows takes no more replies either.
  if (pairRule(settings, record.fromProject, record.toProject) === null) return refusedOn(refuse("pair-not-allowed"));
  return { ok: true, thread, record, origin };
}

/** A schedule create decided, with the prompt's length once the body was checked, refused or not. */
export type ScheduleDecision = (
  | {
      ok: true;
      checked: CheckedSchedule;
      /** The sender's project root: the schedule's working directory. */
      root: string;
      /** The language of the owner's push, as last read. */
      language: PushLanguage;
      /** The clock after the decision's last read: the expiry in the mark is this plus the requested duration. */
      decisionTime: Date;
    }
  | Refusal
) & { promptBytes: number | null };

/**
 * A schedule create (spec #1 "Stage 3", ticket #115): the settings, the project's stage-3 rules and
 * the rate limit; the body against those rules; one `ls` for the cap; the sender project's root path;
 * the sender; then the settings again, last, with the same rules. At the decision time after that
 * read: the body's runs (first run, minimum interval) and the cap.
 */
export async function decideSchedule(ctx: RequestContext, fields: Record<string, unknown>): Promise<ScheduleDecision> {
  const { projectId } = ctx.sender;
  let promptBytes: number | null = null;
  const no = before("create-schedule");
  const refused = (refusal: Refusal): ScheduleDecision => ({ ...no(refusal), promptBytes });
  /** The body refused: no write is named for it. */
  const badBody = (refusal: Refusal): ScheduleDecision => ({ ...refusal, promptBytes });
  if (ctx.stopped()) return refused(refuse("plugin-stopped"));
  const first = await settingsRead(ctx);
  if (isRefusal(first)) return refused(first);
  const rules = admitStage3(first, projectId, ctx.counted);
  if (isRefusal(rules)) return refused(rules);
  // A schedule whose mark could not name its project would be no agent schedule: never counted.
  if (!canMark(projectId)) return refused(refuse("project-not-markable"));
  const check = checkSchedule(fields, rules);
  promptBytes = check.promptBytes;
  if (!check.ok) return badBody(refuse(check.reason, check.response));

  // Paseo's list for the cap. A list that cannot be read refuses (fail closed).
  const listed = await readListed(ctx);
  if (!listed.ok) return refused(refuse("cli-failed", RESPONSES.notFound, detailText.cli("ls", listed.why)));

  // The project and its root come from the sender's placement, never from the body.
  const projects = await projectsNow(ctx);
  if (isRefusal(projects)) return refused(projects);
  const root = projects.find((p) => p.projectId === projectId)?.projectRootPath;
  if (typeof root !== "string" || !root.startsWith("/")) return refused(refuse("no-root-path"));

  const own = await senderNow(ctx);
  if (isRefusal(own)) return refused(own);
  const last = await settingsRead(ctx);
  const decisionTime = ctx.clock();
  if (isRefusal(last)) return refused(last);
  const rulesNow = admitStage3(last, projectId, ctx.counted);
  if (isRefusal(rulesNow)) return refused(rulesNow);
  if (!isDeepStrictEqual(rulesNow, rules)) return refused(refuse("rule-changed"));

  const runs = checkRuns(check, rules.minIntervalMinutes, decisionTime.getTime(), ctx.limits.cliMs);
  if (runs !== null) return badBody(refuse(runs));
  // The cap: the project's agent schedules in Paseo's list, and its creates with an unclear outcome
  // the list does not show yet. Runs in the project's queue, so two requests cannot both take the
  // last place.
  const shown = new Set<string>();
  for (const row of listed.rows.values()) {
    const marked = agentScheduleOf(ctx.secret, row);
    if (marked?.projectId === projectId) shown.add(marked.random);
  }
  const count = agentSchedulesOf(ctx.secret, listed.rows, projectId).length + ctx.unclear.count(projectId, decisionTime, shown);
  if (count >= rules.cap) return refused(refuse("over-cap", RESPONSES.tooMany));
  return { ok: true, checked: check.checked, promptBytes: check.promptBytes, root, language: last.pushLanguage, decisionTime };
}

export type DeleteDecision = { ok: true; schedule: AgentSchedule } | Refusal;

/**
 * `DELETE /schedules/<id>`: one `ls`, then the sender, then the settings (stage 3 on for its project,
 * the rate limit), then the schedule: only one whose mark names the sender's project and verifies,
 * and that Paseo has not completed. The list is read first, so the sender and the settings are read after it.
 * A list that cannot be read, and an ID that is no agent schedule of the project, need no word on
 * which write they missed.
 */
export async function decideDelete(ctx: RequestContext, id: string): Promise<DeleteDecision> {
  const no = before("delete-schedule");
  if (ctx.stopped()) return no(refuse("plugin-stopped"));
  const listed = await readListed(ctx);
  if (!listed.ok) return refuse("cli-failed", RESPONSES.notFound, detailText.cli("ls", listed.why));
  const own = await senderNow(ctx);
  if (isRefusal(own)) return no(own);
  const settings = await settingsRead(ctx);
  if (isRefusal(settings)) return no(settings);
  const rules = admitStage3(settings, ctx.sender.projectId, ctx.counted);
  if (isRefusal(rules)) return no(rules);
  const schedule = agentSchedulesOf(ctx.secret, listed.rows, ctx.sender.projectId).find((s) => s.listed.id === id);
  if (schedule === undefined) return refuse("unknown-schedule");
  return { ok: true, schedule };
}

/**
 * The owner's delete on the settings screen: one `ls`, then the schedule: only one whose mark, signed
 * with `secret`, verifies for the project it names, whichever that is, and that Paseo has not
 * completed. It reads neither Paseo's project list nor the settings: the owner's own action needs no
 * other rule. `cli` gives each CLI call its limits when it starts.
 */
export async function decideOwnerDelete(
  secret: Buffer,
  cli: () => CliDeps,
  id: string,
): Promise<{ ok: true; schedule: AgentSchedule } | { ok: false; why: "unlisted"; failure: CliFailure } | { ok: false; why: "unknown" }> {
  const listed = await readListed(cli());
  if (!listed.ok) return { ok: false, why: "unlisted", failure: listed.why };
  const schedule = everyAgentSchedule(secret, listed.rows).find((s) => s.listed.id === id);
  return schedule === undefined ? { ok: false, why: "unknown" } : { ok: true, schedule };
}
