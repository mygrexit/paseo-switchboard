// Every write of the plugin: each call that changes Paseo or reaches the owner (GLOSSARY "Write").
// `npm run check:rules` keeps them out of every other module. Each write function calls its decision
// itself, immediately before its Paseo or CLI call, and nothing else is awaited between the
// decision's first read and the write; a caller hands in the request, never a decision. The decision
// is the one the flow's first decision used, called in full: stage 1's `decideRun`, and per route the
// decisions of `server/request-decision.ts`. When it refuses, the flow's existing behaviour holds: a
// run is kept, a request gets its refusal by rule, and the log line carries the reason word.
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
//   "archive" for the same schedule, then the list of open agents (workspace protection). Reasoned
//   exception: it reads the run and the settings again but not the timeline, and keeps the last
//   check's timeline read. A closed, archived run's timeline cannot change, and reading it makes
//   Paseo reload the archived agent and rebuild its timeline from the provider's history (turn IDs
//   may differ, the provider may not replay it), which would keep every such workspace.
//
// Stage 2 (`decideMessage`, `decideReply`; reads: the project list, the sender, the recipient, the
// settings last):
// - creating a message's agent (`createMessageAgent`): `decideMessage`;
// - its thread record (`writeThreadRecord`): `decideMessage` with the new agent as recipient, which
//   is the placement check; target and rule the same as at the create;
// - sending it the framed text (`sendMessage`): the same again;
// - counting a reply in its record (`countReply`): `decideReply`;
// - sending the reply (`sendReply`): `decideReply` on the record as counted.
//
// Stage 3 (`decideSchedule`, `decideDelete`, `decideOwnerDelete`; reads: Paseo's schedule list, and
// for an agent's request the project list, the sender and the settings last):
// - `paseo schedule create` (`createSchedule`): `decideSchedule`; the name's signed mark is built
//   between the decision and the create without anything awaited;
// - `paseo schedule delete` of an agent's own schedule (`deleteOwnSchedule`): `decideDelete`;
// - `paseo schedule delete` from the settings screen (`deleteOwnerSchedule`): `decideOwnerDelete`,
//   the list and the projects the page knows of; the owner's own action needs no other rule.
//
// Writes that need no Paseo read, and why:
// - archiving an agent a message created and now discards, and removing its thread record first
//   (`discardMessageAgent`), also when its create or send completed after the time limit: it undoes
//   what this request did, and only makes the agent unable to act;
// - the owner's push about a new agent schedule (`tellOwnerOfSchedule`): it reports a schedule that
//   exists; no rule the owner can change makes it wrong to tell.
import { isDeepStrictEqual } from "node:util";
import type { PluginHookContext, PluginNotifications } from "@getpaseo/plugin/server";
import type { PairRule, PushLanguage } from "../shared/settings";
import { listOpenAgents, type AgentNow } from "./agents";
import { SCHEDULE_ID, newMark, type CliDeps, type Stage3Deps } from "./agent-schedules";
import { runPaseo, type CliFailure, type CliResult } from "./cli";
import {
  decideDelete,
  decideMessage,
  decideOwnerDelete,
  decideReply,
  decideSchedule,
  type DecisionContext,
  type MessageRequest,
  type Refusal,
} from "./request-decision";
import type { Sender } from "./requests";
import { RUN_RECORD_KEY, decideRun, type KeptReason, type RunDecision, type RunDecisionDeps, type TurnAfter } from "./run-decision";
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
  scheduleName,
  schedulePushText,
  type DecisionReason,
  type PushResult,
  type Response,
  type WorkspaceResult,
  type WriteKind,
} from "./texts";
import { within } from "./within";

type PaseoApi = PluginHookContext["paseo"];

// ---- stage 1 ----

export interface RunWriteDeps extends RunDecisionDeps {
  notifications: PluginNotifications;
  now: () => Date;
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
    await within(paseo.agents.ref(event.agent.id).setMetadata({ [RUN_RECORD_KEY]: { outcome, at: deps.now().toISOString() } }), deps.paseoCallMs);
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
    const result = await within(
      deps.notifications.send({ ...now.push, key: `switchboard:run:${runId}`, open: { type: "agent", agentId: runId } }),
      deps.paseoCallMs,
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
    await within(paseo.agents.ref(event.agent.id).archive(), deps.paseoCallMs);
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
  try {
    const open = await listOpenAgents(paseo, true, deps.paseoCallMs);
    if (open.some((e) => e.agent.workspaceId === workspaceId && e.agent.id !== runId)) return { kind: "kept-shared", workspaceId };
  } catch {
    return { kind: "kept-unknown", workspaceId };
  }
  try {
    const result = await within(paseo.workspaces.ref(workspaceId).archive(), deps.paseoCallMs);
    if (result.error) return { kind: "failed", workspaceId, error: paseoError.workspaceNotArchived() };
    return { kind: "archived", workspaceId };
  } catch (error) {
    return { kind: "failed", workspaceId, error };
  }
}

// ---- stage 2 ----

/** A request's write refused, for its answer and log line. */
export interface WriteRefused {
  ok: false;
  reason: DecisionReason;
  response: Response;
  detail: string | null;
}

/**
 * A decision's refusal at `write`: its reason and answer, and in the log what the decision found and
 * which write it did not reach (not for a refused body).
 */
function refusedAt(refusal: Refusal, write: WriteKind): WriteRefused {
  const detail = detailText.joined([refusal.detail ?? null, refusal.body ? null : detailText.refusedAt(write)]);
  return { ok: false, reason: refusal.reason, response: refusal.response, detail };
}

const failed = (reason: DecisionReason, detail: string | null): WriteRefused => ({ ok: false, reason, response: RESPONSES.notFound, detail });

/** The label on every agent a message started; its value is the sending project's ID. */
export const FROM_PROJECT_LABEL = "switchboard.from-project";

/** An agent a message created: its ID, and the target project and rule its create was decided on. */
export interface MadeAgent {
  agentId: string;
  targetProject: string;
  rule: PairRule;
}

/** The ID of the agent `create` answered with; throws when the answer has none. */
function idOf(created: unknown): string {
  const id = (created as { id?: unknown } | null)?.id;
  if (typeof id !== "string" || id === "") throw requestError.noAgentId();
  return id;
}

/**
 * Creates the agent for a message: idle, without a prompt, in the target project's root with the
 * pair rule's provider, model and mode. Neither the record nor the text is part of the create call:
 * the record's MAC binds the new agent's ID, known only after, and the text goes only to an agent
 * placed in the target project. An agent that appears after the time limit is archived.
 */
export async function createMessageAgent(
  ctx: DecisionContext,
  request: MessageRequest,
  paseoCreateMs: number,
): Promise<{ ok: true; made: MadeAgent } | (WriteRefused & { targetProject: string | null })> {
  const decided = await decideMessage(ctx, request, null);
  if (!decided.ok) return { ...refusedAt(decided, "create-agent"), targetProject: decided.targetProject };
  const { targetProject, rule } = decided;
  const creating = ctx.paseo.agents.create({
    cwd: decided.root,
    config: { provider: `${rule.provider}/${rule.model}`, modeId: rule.mode },
    title: messageText.title(request.sender.projectName),
    labels: { [FROM_PROJECT_LABEL]: request.sender.projectId },
  });
  try {
    return { ok: true, made: { agentId: idOf(await within(creating, paseoCreateMs)), targetProject, rule } };
  } catch (error) {
    archiveWhenLate(ctx, creating, idOf, requestText.lateAgent);
    return { ...failed("create-failed", detailText.error(error)), targetProject };
  }
}

/**
 * A call into a message's agent that completed after its time limit, when the request was already
 * refused: once `call` completes, archives the agent `agentOf` names and logs the outcome with `line`.
 * A call that fails, or an answer without an agent, ends it without a line. Detached, so it never
 * rejects: an unhandled rejection would end the daemon's plugin process.
 */
function archiveWhenLate<T>(
  ctx: DecisionContext,
  call: Promise<T>,
  agentOf: (completed: T) => string,
  line: (agentId: string, error: unknown | null) => string,
): void {
  void call
    .then(async (completed) => {
      const agentId = agentOf(completed);
      try {
        await within(ctx.paseo.agents.ref(agentId).archive(), ctx.paseoCallMs);
        log(line(agentId, null));
      } catch (archiveError) {
        log(line(agentId, archiveError));
      }
    })
    .catch(() => undefined);
}

/**
 * The message decided again for the agent it created: placed in the target project, target and rule
 * unchanged. Accepted, its decision time.
 */
async function decideForMade(
  ctx: DecisionContext,
  request: MessageRequest,
  made: MadeAgent,
  write: WriteKind,
): Promise<WriteRefused | { ok: true; decisionTime: Date }> {
  const decided = await decideMessage(ctx, request, made.agentId);
  if (!decided.ok) return refusedAt(decided, write);
  if (decided.targetProject !== made.targetProject) return refusedAt({ ok: false, reason: "target-changed", response: RESPONSES.notFound }, write);
  if (!isDeepStrictEqual(decided.rule, made.rule)) return refusedAt({ ok: false, reason: "rule-changed", response: RESPONSES.notFound }, write);
  return { ok: true, decisionTime: decided.decisionTime };
}

/** Writes the thread record, sealed for the agent the message created, into its metadata. */
export async function writeThreadRecord(ctx: DecisionContext, request: MessageRequest, made: MadeAgent, secret: Buffer): Promise<WriteRefused | null> {
  const decided = await decideForMade(ctx, request, made, "write-record");
  if (!decided.ok) return decided;
  const record = sealThread(secret, made.agentId, {
    v: 1,
    fromAgent: request.sender.agentId,
    fromProject: request.sender.projectId,
    toProject: made.targetProject,
    created: decided.decisionTime.toISOString(),
    replies: 0,
  });
  try {
    await within(ctx.paseo.agents.ref(made.agentId).setMetadata({ [THREAD_KEY]: { ...record } }), ctx.paseoCallMs);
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
export async function sendMessage(ctx: DecisionContext, request: MessageRequest, made: MadeAgent, text: string): Promise<WriteRefused | null> {
  const decided = await decideForMade(ctx, request, made, "send-message");
  if (!decided.ok) return decided;
  const { agentId } = made;
  let sending: Promise<unknown> | undefined;
  try {
    sending = ctx.paseo.agents.ref(agentId).send(messageText.prompt(request.sender.projectName, nonceFor(text), text), { activeTurnBehavior: "queue" });
    await within(sending, ctx.paseoCallMs);
    return null;
  } catch (error) {
    if (sending !== undefined) archiveWhenLate(ctx, sending, () => agentId, requestText.lateSend);
    return failed("send-failed", detailText.error(error));
  }
}

/**
 * Archives an agent this message created but must not keep; the outcome for the log. Never throws.
 * An agent that holds its thread record loses it first: Paseo may open an archived agent again (a
 * send that completes after its time limit), and without the record it can never reply.
 */
export async function discardMessageAgent(ctx: DecisionContext, agentId: string, recorded: boolean): Promise<string | null> {
  let removal: string | null = null;
  if (recorded) {
    try {
      await within(ctx.paseo.agents.ref(agentId).setMetadata({ [THREAD_KEY]: null }), ctx.paseoCallMs);
    } catch (error) {
      // The archive below still runs.
      removal = detailText.recordNotRemoved(agentId, error);
    }
  }
  try {
    await within(ctx.paseo.agents.ref(agentId).archive(), ctx.paseoCallMs);
    return detailText.joined([removal, detailText.archived(agentId)]);
  } catch (error) {
    return detailText.joined([removal, detailText.notArchived(agentId, error)]);
  }
}

/**
 * Counts a reply in the replying agent's thread record, sealed again for the same agent, before
 * anything is sent: a failure after the count costs a reply but can never let a sixth one through.
 */
export async function countReply(
  ctx: DecisionContext,
  sender: Sender,
  secret: Buffer,
): Promise<{ ok: true; counted: ThreadRecord; origin: AgentNow } | (WriteRefused & { thread: string | null })> {
  const decided = await decideReply(ctx, sender, secret, null);
  if (!decided.ok) return { ...refusedAt(decided, "count-reply"), thread: decided.thread };
  const thread = sender.agentId;
  const counted = sealThread(secret, thread, { ...decided.record, replies: decided.record.replies + 1 });
  try {
    await within(ctx.paseo.agents.ref(thread).setMetadata({ [THREAD_KEY]: { ...counted } }), ctx.paseoCallMs);
  } catch (error) {
    return { ...failed("record-failed", detailText.error(error)), thread };
  }
  return { ok: true, counted, origin: decided.origin };
}

export type ReplySent = { kind: "sent" } | { kind: "discarded"; origin: "archived" | "unknown" } | ({ kind: "refused" } & WriteRefused);

/**
 * Sends a counted reply into the thread's origin agent, through Paseo's queue for non-agent
 * senders, which waits for the running turn to end and never touches an open permission. An origin
 * agent archived or gone meanwhile gets nothing: the reply is dropped.
 */
export async function sendReply(ctx: DecisionContext, sender: Sender, secret: Buffer, counted: ThreadRecord, text: string): Promise<ReplySent> {
  const decided = await decideReply(ctx, sender, secret, counted);
  if (!decided.ok) return { kind: "refused", ...refusedAt(decided, "send-reply") };
  if (decided.origin.state !== "open") return { kind: "discarded", origin: decided.origin.state };
  try {
    await within(
      ctx.paseo.agents
        .ref(counted.fromAgent)
        .send(replyText.prompt(sender.projectName, sender.agentId, nonceFor(text), text), { activeTurnBehavior: "queue" }),
      ctx.paseoCallMs,
    );
    return { kind: "sent" };
  } catch (error) {
    // The reply stays counted: it may have reached Paseo's queue before the error.
    return { kind: "refused", ...failed("send-failed", detailText.error(error)) };
  }
}

// ---- stage 3 ----

export type ScheduleCreated =
  | (WriteRefused & { promptBytes: number | null })
  | {
      ok: true;
      promptBytes: number;
      /** The random value of the create's mark, by which Paseo's list shows its schedule. */
      random: string;
      result: CliResult;
      language: PushLanguage;
    };

/**
 * Runs `paseo schedule create` in the sender's own project root. The name ends in a new mark, signed
 * for the sender's project with the requested expiry; it is built between the decision and the create
 * without anything awaited. The prompt reaches the CLI only as the last argument, after `--`.
 */
export async function createSchedule(ctx: DecisionContext, deps: Stage3Deps, sender: Sender, fields: Record<string, unknown>): Promise<ScheduleCreated> {
  const decided = await decideSchedule(ctx, deps, sender, fields);
  if (!decided.ok) return { ...refusedAt(decided, "create-schedule"), promptBytes: decided.promptBytes };
  const { checked, root, decisionTime } = decided;
  const { mark, random } = newMark(deps.secret, sender.projectId, new Date(decisionTime.getTime() + checked.expiryMs));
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
  const result = await runPaseo(args, deps.env, deps.limits);
  return { ok: true, promptBytes: decided.promptBytes, random, result, language: decided.language };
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
export async function deleteOwnSchedule(
  ctx: DecisionContext,
  deps: Stage3Deps,
  sender: Sender,
  id: string,
): Promise<WriteRefused | { ok: true; deleted: Deleted }> {
  const decided = await decideDelete(ctx, deps, sender, id);
  if (!decided.ok) {
    // An ID that is no agent schedule of the project needs no word on which write it missed.
    if (decided.reason === "unknown-schedule") return failed("unknown-schedule", null);
    if (decided.reason === "cli-failed") return failed("cli-failed", decided.detail ?? null);
    return refusedAt(decided, "delete-schedule");
  }
  return { ok: true, deleted: await deleteInPaseo(deps, decided.schedule.listed.id) };
}

/**
 * The owner's delete on the settings screen: only an agent schedule of a project the page knows of,
 * whether or not stage 3 is on for it, as Paseo's list shows it now, reaches the CLI. `projects` reads
 * them under a time limit; `cli` gives each CLI call what is left of the screen's one time limit when
 * it starts.
 */
export async function deleteOwnerSchedule(secret: Buffer, cli: () => CliDeps, projects: () => Promise<readonly string[] | null>, id: string) {
  const decided = await decideOwnerDelete(secret, cli, projects, id);
  if (!decided.ok) return decided;
  return { ok: true as const, deleted: await deleteInPaseo(cli(), decided.schedule.listed.id) };
}

/** One push to the owner about a new agent schedule; never retried, never throws. */
export async function tellOwnerOfSchedule(
  notifications: PluginNotifications,
  paseoCallMs: number,
  language: PushLanguage,
  sender: Sender,
  id: string,
): Promise<PushResult> {
  try {
    const result = await within(
      notifications.send({ ...schedulePushText(language, sender.projectName), key: `switchboard:schedule:${id}`, data: { kind: "agent-schedule" } }),
      paseoCallMs,
    );
    return { kind: result.status };
  } catch (error) {
    return { kind: "failed", error };
  }
}
