// Every write of the plugin: each call that changes Paseo or reaches the owner (GLOSSARY "Write").
// `npm run check:rules` keeps them out of every other module, and keeps Paseo's CLI here and in the
// schedule list's reader (`readListed` in `server/reads.ts`): each CLI command has one function that
// decides whether it succeeded. The reads the decisions make, the workspace protection's agent list
// included, go through `server/reads.ts`. Each write function calls its decision itself, immediately before its Paseo or CLI call,
// and nothing else is awaited between the decision's first read and the write; a caller hands in the
// request, never a decision. The decision is the one the flow's first decision used, called in full:
// stage 1's `decideRun`, and per route the decisions of `server/request-decision.ts`. When it refuses,
// the flow's existing behaviour holds: a run is kept, a request gets its refusal by rule, and the log
// line carries the reason word.
//
// The writes and what decides each:
//
// Stage 1 (`decideRun`, reads: the run, the settings, for an agent schedule Paseo's schedule list, the
// run's timeline):
// - the run record (`markRun`): `decideRun` before the run record;
// - the push for a report (`pushReport`): `decideRun` after the run record, which must still say
//   "report" for the same schedule; the push text is the one it builds;
// - the archive of a silent run (`archiveRun`): `decideRun` after the run record, "archive" for the same
//   schedule (the last check);
// - the archive of its workspace (`archiveRunWorkspace`): `decideRun` after the run's archive, again
//   "archive" for the same schedule, then the list of open agents (workspace protection). Exception:
//   it reads the run and the settings again but not the timeline, and keeps the last check's timeline
//   read. Premise: the run is still archived. A closed, archived run's timeline cannot change, and
//   reading it makes Paseo reload the archived agent and rebuild its timeline from the provider's
//   history (turn IDs may differ, the provider may not replay it), which would keep every such workspace.
//
// Stage 2 (`decideMessage`, `decideReply`; reads: the project list, the sender, the recipient, the
// settings last):
// - creating a message's agent (`createMessageAgent`): `decideMessage`;
// - its thread record (`writeThreadRecord`): `decideMessage` with the new agent as recipient, which
//   is the placement check; target and rule the same as at the create;
// - sending it the framed text (`sendMessage`): the same again;
// - counting a reply in its record (`countReply`): `decideReply`;
// - sending the reply (`sendReply`): `decideReply` on the record as counted;
// - archiving a message agent marked done whose turn completed, under its pair rule's archive when done
//   (`archiveDone`): `decideDone` (reads: the agent, the settings last), on the `agent.turn.after` hook.
//
// Stage 3 (`decideSchedule`, `decideDelete`, `decideOwnerDelete`; reads: Paseo's schedule list, and
// for an agent's request the project list, the sender and the settings last):
// - `paseo schedule create` (`createSchedule`): `decideSchedule`; the name's signed mark is built
//   between the decision and the create without anything awaited; it alone reads Paseo's answer;
// - `paseo schedule delete` of an agent's own schedule (`deleteOwnSchedule`): `decideDelete`;
// - `paseo schedule delete` from the settings screen (`deleteOwnerSchedule`): `decideOwnerDelete`,
//   the list only; the owner's own action needs no other rule.
//
// Writes that need no Paseo read, and why:
// - archiving an agent a message created and now discards, and removing its thread record first
//   (`discardMessageAgent`), also when its create or send completed after the time limit. Premise: it
//   only undoes what this request did, and only makes the agent unable to act;
// - the owner's push about a new agent schedule (`tellOwnerOfSchedule`). Premise: it reports a create
//   that happened (the owner may have deleted the schedule since); no rule the owner can change makes it
//   wrong to tell.
import type { PluginHookContext, PluginNotifications } from "@getpaseo/plugin/server";
import type { PushLanguage } from "../shared/settings";
import { SCHEDULE_ID, newMark, scheduleName, type CliDeps } from "./agent-schedules";
import { runPaseo, type CliFailure } from "./cli";
import {
  decideDelete,
  decideMessage,
  decideOwnerDelete,
  decideReply,
  decideSchedule,
  refuse,
  type MadeAgent,
  type Refusal,
  type RequestContext,
} from "./request-decision";
import type { AgentNow, Reads } from "./reads";
import { RUN_RECORD_KEY, decideRun, type KeptReason, type RunDecision, type RunDecisionDeps, type TurnAfter } from "./run-decision";
import { decideDone, type DoneDecision, type DoneDecisionDeps } from "./done-decision";
import { THREAD_KEY, sealThread, type ThreadRecord } from "./thread";
import {
  RESPONSES,
  detailText,
  log,
  messageText,
  nonceFor,
  paseoError,
  replyText,
  requestError,
  requestText,
  schedulePushText,
  type DecisionReason,
  type PushResult,
  type WorkspaceResult,
} from "./texts";
import { within } from "./within";

type PaseoApi = PluginHookContext["paseo"];

/**
 * What a write that completes after its time limit leaves to do: a clean-up run with what the call answered, or why
 * nothing is needed: it only keeps the plugin from acting (`holds-back`), the push arrives late and is never retried
 * (`late-push`), it was decided before the call (`decided-before`), the caller counts it as written
 * (`counts-as-written`), it only takes rights away (`takes-rights-away`), the reply stays counted (`stays-counted`).
 */
type LateHandling<T> =
  | ((completed: T) => Promise<void>)
  | ("holds-back" | "late-push" | "decided-before" | "counts-as-written" | "takes-rights-away" | "stays-counted");

/**
 * Every timed Paseo write: `call`, failed with the time-limit error after `ms`, and its late handling. Paseo
 * cannot cancel a call; a clean-up runs once a call that lost to the limit completes. Detached, so it never
 * rejects: an unhandled rejection would end the daemon's plugin process.
 */
function timedWrite<T>(call: Promise<T>, ms: number, late: LateHandling<T>): Promise<T> {
  const result = within(call, ms);
  if (typeof late === "function") result.catch(() => call.then(late).catch(() => undefined));
  return result;
}

// ---- stage 1 ----

export interface RunWriteDeps extends RunDecisionDeps {
  notifications: PluginNotifications;
  now: () => Date;
  /** Time limit for one Paseo call; a write over it counts as failed. */
  paseoCallMs: number;
}

/** What became of a run at its run record. */
export type Marked =
  /** Rows 1 to 3: not a run to handle. */
  | { kind: "nothing" }
  /** A read failed; nothing done. */
  | { kind: "unread"; error: unknown }
  | { kind: "not-marked"; scheduleId: string; error: unknown }
  /** The run record is written; `decision` says what follows. */
  | { kind: "marked"; decision: Extract<RunDecision, { scheduleId: string }> };

/**
 * The run decided now, compared with the row a write after the run record needs: the decision when it
 * is still that row for `scheduleId`, otherwise why not.
 */
function changed(now: RunDecision, scheduleId: string, row: "archive"): Extract<RunDecision, { row: "archive" }> | KeptReason;
function changed(now: RunDecision, scheduleId: string, row: "report"): Extract<RunDecision, { row: "report" }> | KeptReason;
function changed(now: RunDecision, scheduleId: string, row: "archive" | "report"): RunDecision | KeptReason {
  if (now.row === "nothing" || now.row === "unread" || now.row === "skip") return now.reason;
  if (now.row !== row) return row === "archive" ? "not-silent" : "not-report";
  return now.scheduleId === scheduleId ? now : "schedule-changed";
}

/** Decides the run and writes its run record before any action. */
export async function markRun(deps: RunWriteDeps, event: TurnAfter, paseo: PaseoApi): Promise<Marked> {
  const decision = await decideRun(deps, event, paseo, "first");
  if (decision.row === "nothing") return { kind: "nothing" };
  if (decision.row === "unread") return { kind: "unread", error: decision.error };
  const outcome = decision.row === "skip" ? "skipped" : decision.row === "archive" ? "archived" : "reported";
  try {
    const record = { [RUN_RECORD_KEY]: { outcome, at: deps.now().toISOString() } };
    await timedWrite(paseo.agents.ref(event.agent.id).setMetadata(record), deps.paseoCallMs, "holds-back");
  } catch (error) {
    return { kind: "not-marked", scheduleId: decision.scheduleId, error };
  }
  return { kind: "marked", decision };
}

/** A marked report run's push, sent once when the run is still a report of `scheduleId` with push on; never retried, never throws. */
export async function pushReport(deps: RunWriteDeps, event: TurnAfter, paseo: PaseoApi, scheduleId: string): Promise<PushResult> {
  const now = changed(await decideRun(deps, event, paseo, "marked"), scheduleId, "report");
  if (typeof now === "string") return { kind: "not-sent", reason: now };
  if (now.push === null) return { kind: "off" };
  const runId = event.agent.id;
  try {
    const result = await timedWrite(
      deps.notifications.send({ ...now.push, key: `switchboard:run:${runId}`, open: { type: "agent", agentId: runId } }),
      deps.paseoCallMs,
      "late-push",
    );
    return { kind: result.status };
  } catch (error) {
    return { kind: "failed", error };
  }
}

export type RunArchived =
  /** `decided` is the last check's decision the run was archived on. */
  | { kind: "archived"; decided: Extract<RunDecision, { row: "archive" }> }
  | { kind: "kept"; reason: KeptReason }
  | { kind: "failed"; error: unknown };

/**
 * The last check and the archive of a marked silent run. The decision is three reads in a row (agent,
 * settings, timeline), each up to the time limit for one Paseo call, and Paseo has no lock on an
 * agent: a change to what an earlier read saw, made during a later read or after the timeline read
 * answered, is not seen. The run's window is from the moment this check begins to read until the
 * archive call.
 */
export async function archiveRun(deps: RunWriteDeps, event: TurnAfter, paseo: PaseoApi, scheduleId: string): Promise<RunArchived> {
  const now = changed(await decideRun(deps, event, paseo, "marked"), scheduleId, "archive");
  if (typeof now === "string") return { kind: "kept", reason: now };
  try {
    await timedWrite(paseo.agents.ref(event.agent.id).archive(), deps.paseoCallMs, "decided-before");
  } catch (error) {
    return { kind: "failed", error };
  }
  return { kind: "archived", decided: now };
}

/**
 * The archive of an archived run's workspace: the run decided again on the agent and the settings as
 * they are now and the timeline as the last check read it, still "archive" for the same schedule, then
 * the workspace only when no other non-archived agent is in it.
 */
export async function archiveRunWorkspace(
  deps: RunWriteDeps,
  event: TurnAfter,
  paseo: PaseoApi,
  archived: Extract<RunArchived, { kind: "archived" }>,
): Promise<WorkspaceResult> {
  const { scheduleId } = archived.decided;
  const now = changed(await decideRun(deps, event, paseo, { archived: archived.decided }), scheduleId, "archive");
  if (typeof now === "string") return { kind: "kept-decided", reason: now };
  const { workspaceId } = now;
  if (workspaceId === null) return { kind: "none" };
  const runId = event.agent.id;
  const open = await deps.reads(paseo).openAgents(true);
  if (!open.ok) return { kind: "kept-unknown", workspaceId };
  if (open.value.some((e) => e.agent.workspaceId === workspaceId && e.agent.id !== runId)) return { kind: "kept-shared", workspaceId };
  try {
    const result = await timedWrite(paseo.workspaces.ref(workspaceId).archive(), deps.paseoCallMs, "decided-before");
    if (result.error) return { kind: "failed", workspaceId, error: paseoError.workspaceNotArchived() };
    return { kind: "archived", workspaceId };
  } catch (error) {
    return { kind: "failed", workspaceId, error };
  }
}

// ---- stage 2 ----

const failed = (reason: DecisionReason, detail: string | null): Refusal => refuse(reason, RESPONSES.notFound, detail);

/** The label on every agent a message started; its value is the sending project's ID. */
export const FROM_PROJECT_LABEL = "switchboard.from-project";

/** The fixed label on every agent a message started, for filtering by label: `switchboard=message`. */
const MESSAGE_LABEL = { switchboard: "message" } as const;

/** The ID of the agent `create` answered with; throws when the answer has none. */
function idOf(created: unknown): string {
  const id = (created as { id?: unknown } | null)?.id;
  if (typeof id !== "string" || id === "") throw requestError.noAgentId();
  return id;
}

/**
 * Creates the agent for a message to `to`: idle, without a prompt, in the target project's root with
 * the pair rule's provider, model and mode. Neither the record nor the text is part of the create
 * call: the record's MAC binds the new agent's ID, known only after, and the text goes only to an
 * agent placed in the target project. An agent that appears after the time limit is archived.
 */
export async function createMessageAgent(
  ctx: RequestContext,
  to: unknown,
  messageSubject: string | null,
): Promise<({ ok: true; made: MadeAgent } | Refusal) & { targetProject: string | null }> {
  const decided = await decideMessage(ctx, to, { write: "create-agent" });
  if (!decided.ok) return decided;
  const { targetProject, rule } = decided;
  const creating = ctx.paseo.agents.create({
    cwd: decided.root,
    config: { provider: `${rule.provider}/${rule.model}`, modeId: rule.mode },
    title: messageText.title(ctx.sender.projectName, messageSubject),
    labels: { [FROM_PROJECT_LABEL]: ctx.sender.projectId, ...MESSAGE_LABEL },
  });
  try {
    const late = (created: unknown) => archiveLate(ctx, idOf(created), requestText.lateAgent);
    return { ok: true, made: { agentId: idOf(await timedWrite(creating, ctx.limits.paseoCreateMs, late)), targetProject, rule }, targetProject };
  } catch (error) {
    return { ...failed("create-failed", detailText.error(error)), targetProject };
  }
}

/**
 * The clean-up of a message agent's create or send that completed after its time limit, when the request was
 * already refused: archives the agent and logs the outcome with `line`. Premise of archiving without a read: the
 * agent is one this request made and was refused.
 */
async function archiveLate(ctx: RequestContext, agentId: string, line: (agentId: string, error: unknown | null) => string): Promise<void> {
  try {
    await timedWrite(ctx.paseo.agents.ref(agentId).archive(), ctx.limits.paseoCallMs, "takes-rights-away");
    log(line(agentId, null));
  } catch (archiveError) {
    log(line(agentId, archiveError));
  }
}

/** Writes the thread record, sealed for the agent the message created, into its metadata. */
export async function writeThreadRecord(ctx: RequestContext, to: unknown, made: MadeAgent): Promise<Refusal | null> {
  const decided = await decideMessage(ctx, to, { write: "write-record", made });
  if (!decided.ok) return decided;
  const record = sealThread(ctx.secret, made.agentId, {
    v: 1,
    fromAgent: ctx.sender.agentId,
    fromProject: ctx.sender.projectId,
    toProject: made.targetProject,
    created: decided.decisionTime.toISOString(),
    replies: 0,
  });
  try {
    await timedWrite(ctx.paseo.agents.ref(made.agentId).setMetadata({ [THREAD_KEY]: { ...record } }), ctx.limits.paseoCallMs, "counts-as-written");
    return null;
  } catch (error) {
    // Without its record the agent could never reply; it is not kept.
    return failed("record-failed", detailText.error(error));
  }
}

/**
 * Sends the framed text into the agent the message created, through Paseo's queue without a sending
 * agent ID, which never touches a pending permission. A send that completes after its time limit may
 * have reached the agent the caller then discards: it is archived again.
 */
export async function sendMessage(ctx: RequestContext, to: unknown, made: MadeAgent, text: string): Promise<Refusal | null> {
  const decided = await decideMessage(ctx, to, { write: "send-message", made });
  if (!decided.ok) return decided;
  const { agentId } = made;
  try {
    const prompt = messageText.prompt(ctx.sender.projectName, nonceFor(text), text, decided.rule.archiveWhenDone === true);
    const late = () => archiveLate(ctx, agentId, requestText.lateSend);
    await timedWrite(ctx.paseo.agents.ref(agentId).send(prompt, { activeTurnBehavior: "queue" }), ctx.limits.paseoCallMs, late);
    return null;
  } catch (error) {
    return failed("send-failed", detailText.error(error));
  }
}

/**
 * Archives an agent this message created but must not keep; the outcome for the log. Never throws.
 * An agent that holds its thread record loses it first: Paseo may open an archived agent again (a
 * send that completes after its time limit), and without the record it can never reply.
 */
export async function discardMessageAgent(ctx: RequestContext, agentId: string, recorded: boolean): Promise<string | null> {
  let removal: string | null = null;
  if (recorded) {
    try {
      await timedWrite(ctx.paseo.agents.ref(agentId).setMetadata({ [THREAD_KEY]: null }), ctx.limits.paseoCallMs, "takes-rights-away");
    } catch (error) {
      // The archive below still runs.
      removal = detailText.recordNotRemoved(agentId, error);
    }
  }
  try {
    await timedWrite(ctx.paseo.agents.ref(agentId).archive(), ctx.limits.paseoCallMs, "takes-rights-away");
    return detailText.joined([removal, detailText.archived(agentId)]);
  } catch (error) {
    return detailText.joined([removal, detailText.notArchived(agentId, error)]);
  }
}

/**
 * Counts a reply in the replying agent's thread record, sealed again for the same agent, before
 * anything is sent: a failure after the count costs a reply but can never let a sixth one through. A reply
 * that says `done` marks the record done (GLOSSARY "Archive when done"); a record once done stays done.
 */
export async function countReply(
  ctx: RequestContext,
  done: boolean,
): Promise<({ ok: true; counted: ThreadRecord; origin: AgentNow } | Refusal) & { thread: string | null }> {
  const decided = await decideReply(ctx, null);
  if (!decided.ok) return decided;
  const thread = ctx.sender.agentId;
  const marked = done ? { done: true as const } : {};
  const counted = sealThread(ctx.secret, thread, { ...decided.record, replies: decided.record.replies + 1, ...marked });
  try {
    await timedWrite(ctx.paseo.agents.ref(thread).setMetadata({ [THREAD_KEY]: { ...counted } }), ctx.limits.paseoCallMs, "stays-counted");
  } catch (error) {
    return { ...failed("record-failed", detailText.error(error)), thread };
  }
  return { ok: true, counted, origin: decided.origin, thread };
}

/**
 * Sends a counted reply into the thread's origin agent, through Paseo's queue for non-agent
 * senders, which waits for the running turn to end and never touches an open permission. An origin
 * agent archived or gone meanwhile gets nothing: the reply is dropped (`dropped` says why).
 */
export async function sendReply(
  ctx: RequestContext,
  counted: ThreadRecord,
  text: string,
): Promise<{ ok: true; dropped: "archived" | "unknown" | null } | Refusal> {
  const decided = await decideReply(ctx, counted);
  if (!decided.ok) return decided;
  if (decided.origin.state !== "open") return { ok: true, dropped: decided.origin.state };
  try {
    await timedWrite(
      ctx.paseo.agents
        .ref(counted.fromAgent)
        .send(replyText.prompt(ctx.sender.projectName, ctx.sender.agentId, nonceFor(text), text), { activeTurnBehavior: "queue" }),
      ctx.limits.paseoCallMs,
      "stays-counted",
    );
    return { ok: true, dropped: null };
  } catch (error) {
    // The reply stays counted: it may have reached Paseo's queue before the error.
    return failed("send-failed", detailText.error(error));
  }
}

export interface DoneWriteDeps extends DoneDecisionDeps {
  /** Time limit for one Paseo call; a write over it counts as failed. */
  paseoCallMs: number;
}

export type DoneResult =
  | { kind: "kept"; decided: Extract<DoneDecision, { archive: false }> }
  | { kind: "archived" }
  | { kind: "failed"; error: unknown };

/** Archive when done: the message agent of `event` archived when `decideDone` says so now. Never throws. */
export async function archiveDone(deps: DoneWriteDeps, event: TurnAfter, paseo: PaseoApi): Promise<DoneResult> {
  const decided = await decideDone(deps, event, paseo);
  if (!decided.archive) return { kind: "kept", decided };
  try {
    await timedWrite(paseo.agents.ref(event.agent.id).archive(), deps.paseoCallMs, "decided-before");
    return { kind: "archived" };
  } catch (error) {
    return { kind: "failed", error };
  }
}

// ---- stage 3 ----

/**
 * A schedule create: refused by its decision, or decided and run, with what Paseo's answer means. The
 * prompt's length once the body was checked, either way.
 */
export type ScheduleCreated = (
  | Refusal
  /** Paseo answered with the new schedule's ID. */
  | { ok: true; outcome: "created"; id: string; language: PushLanguage }
  /** Paseo may have made the schedule, also later: `random` is the value of the create's mark. */
  | { ok: true; outcome: "unclear"; random: string; failure: string }
  /** No CLI ran, so Paseo makes nothing. */
  | { ok: true; outcome: "not-started"; failure: string }
) & { promptBytes: number | null };

/**
 * Runs `paseo schedule create` in the sender's own project root, and decides from its answer whether
 * it created a schedule: only an answer with a schedule ID counts. The name ends in a new mark, signed
 * for the sender's project with the requested expiry. Premise of building it after the decision: nothing is
 * awaited between the decision and the create. The prompt reaches the CLI only as the last argument, after `--`.
 */
export async function createSchedule(ctx: RequestContext, fields: Record<string, unknown>): Promise<ScheduleCreated> {
  const decided = await decideSchedule(ctx, fields);
  if (!decided.ok) return decided;
  const { checked, root, decisionTime, promptBytes } = decided;
  const { mark, random } = newMark(ctx.secret, ctx.sender.projectId, new Date(decisionTime.getTime() + checked.expiryMs));
  const args = [
    "schedule",
    "create",
    "--cwd",
    root,
    "--cron",
    checked.cron,
    ...(checked.timeZone === null ? [] : ["--timezone", checked.timeZone]),
    "--provider",
    checked.provider,
    "--mode",
    checked.mode,
    "--expires-in",
    `${Math.round(checked.expiryMs / 1000)}s`,
    "--no-archive-on-finish",
    "--name",
    scheduleName(checked.name, checked.cron, mark),
    "--json",
    "--",
    checked.prompt,
  ];
  const result = await runPaseo(args, ctx.env, ctx.limits);
  if (!result.ok) {
    const failure = detailText.cli("create", result.why);
    if (result.why.kind === "not-started") return { ok: true, outcome: "not-started", failure, promptBytes };
    return { ok: true, outcome: "unclear", random, failure, promptBytes };
  }
  const id = (result.output as { id?: unknown } | null)?.id;
  if (typeof id !== "string" || !SCHEDULE_ID.test(id)) return { ok: true, outcome: "unclear", random, failure: detailText.noScheduleId, promptBytes };
  return { ok: true, outcome: "created", id, language: decided.language, promptBytes };
}

export type Deleted = { ok: true } | { ok: false; why: CliFailure };

/**
 * The plugin's one `paseo schedule delete`: one answer counts as deleted for every delete, Paseo's
 * own `{ status: "deleted" }`. Any other answer, also exit 0 with other JSON, did not delete as far as
 * the plugin can tell (fail closed). Only a schedule ID reaches the CLI.
 */
async function deleteInPaseo(cli: CliDeps, id: string): Promise<Deleted> {
  if (!SCHEDULE_ID.test(id)) return { ok: false, why: { kind: "unexpected-output" } };
  const result = await runPaseo(["schedule", "delete", id, "--json"], cli.env, cli.limits);
  if (!result.ok) return { ok: false, why: result.why };
  if ((result.output as { status?: unknown } | null)?.status !== "deleted") return { ok: false, why: { kind: "unexpected-output" } };
  return { ok: true };
}

/** `DELETE /schedules/<id>`: only an agent schedule of the sender's project, as Paseo's list shows it now, reaches the CLI. */
export async function deleteOwnSchedule(ctx: RequestContext, id: string): Promise<Refusal | { ok: true; deleted: Deleted }> {
  const decided = await decideDelete(ctx, id);
  if (!decided.ok) return decided;
  return { ok: true, deleted: await deleteInPaseo(ctx, decided.schedule.listed.id) };
}

/**
 * The owner's delete on the settings screen: only an agent schedule of any project, whether or not
 * stage 3 is on for it, as Paseo's list shows it now, reaches the CLI. Premise of leaving the settings out:
 * the owner's own action needs no rule. `reads` and `cli` give each read and the CLI call what is left of
 * the screen's one time limit when it starts.
 */
export async function deleteOwnerSchedule(secret: Buffer, reads: Reads, cli: () => CliDeps, id: string) {
  const decided = await decideOwnerDelete(secret, reads, id);
  if (!decided.ok) return decided;
  return { ok: true as const, deleted: await deleteInPaseo(cli(), decided.schedule.listed.id) };
}

/** The owner's push about the agent schedule `id`, without a decision (premise: the create happened); never retried, never throws. */
export async function tellOwnerOfSchedule(ctx: RequestContext, language: PushLanguage, id: string): Promise<PushResult> {
  try {
    const result = await timedWrite(
      ctx.notifications.send({ ...schedulePushText(language, ctx.sender.projectName), key: `switchboard:schedule:${id}`, data: { kind: "agent-schedule" } }),
      ctx.limits.paseoCallMs,
      "late-push",
    );
    return { kind: result.status };
  } catch (error) {
    return { kind: "failed", error };
  }
}
