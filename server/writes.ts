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
// Stage 1 (`decideRun`, reads: the run, the settings, the run's timeline):
// - the marker (`markRun`): `decideRun` before the marker;
// - the push for a report (`pushReport`): `decideRun` after the marker, which must still say
//   "report" for the same schedule; the push text is the one it builds;
// - the archive of a silent run (`archiveRun`): `decideRun` after the marker, "archive" for the same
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
// Stage 3 (`decideSchedule`, `decideDelete`):
// - `paseo schedule create` (`createSchedule`): `decideSchedule`; the pending clean-up is written
//   between the decision and the create without anything awaited;
// - `paseo schedule delete` of an agent's own schedule (`deleteOwnSchedule`): `decideDelete`;
// - `paseo schedule delete` from the settings screen (`deleteOwnerSchedule`): the entry in the
//   plugin's list, read from memory right before it; the owner's own action needs no other rule.
//
// Writes that need no Paseo read, and why:
// - archiving an agent a message created and now discards, and removing its thread record first
//   (`discardMessageAgent`), also when its create or send completed after the time limit: it undoes
//   what this request did, and only makes the agent unable to act;
// - deleting a schedule this request created but could not record (`discardSchedule`): it undoes the
//   request's own create;
// - the owner's push about a new agent schedule (`tellOwnerOfSchedule`): it reports a schedule that
//   exists; no rule the owner can change makes it wrong to tell;
// - the clean-up's delete of a left-behind schedule (`deleteLeftBehind`): decided by the look's own
//   `inspect` right before it, in `server/left-behind.ts`, which #115 replaces.
import { isDeepStrictEqual } from "node:util";
import type { PluginHookContext, PluginNotifications } from "@getpaseo/plugin/server";
import type { PairRule, PushLanguage } from "../shared/settings";
import { listOpenAgents, type AgentNow } from "./agents";
import type { CliDeps } from "./agent-schedules";
import { runPaseo, type CliFailure, type CliLimits, type CliResult } from "./cli";
import {
  decideDelete,
  decideMessage,
  decideReply,
  decideSchedule,
  type DecisionContext,
  type MessageRequest,
  type Refusal,
} from "./request-decision";
import type { Sender } from "./requests";
import { MARKER_KEY, decideRun, type KeptReason, type RunDecision, type RunDecisionDeps, type TurnAfter } from "./run-decision";
import type { CheckedSchedule } from "./schedule-request";
import type { Making } from "./left-behind";
import { SCHEDULE_ID, type AgentScheduleEntry } from "./store";
import { THREAD_KEY, sealThread, type ThreadRecord } from "./thread";
import {
  RESPONSES,
  detailText,
  log,
  messageText,
  nonceFor,
  replyText,
  requestError,
  requestText,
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

/** What became of a run at its marker. */
export type Marked =
  /** Rows 1 to 3: not a run to handle. */
  | { kind: "nothing" }
  /** A read failed; nothing done. */
  | { kind: "unread"; error: unknown }
  | { kind: "not-marked"; scheduleId: string; error: unknown }
  /** The marker is written; `decision` says what follows. */
  | { kind: "marked"; decision: Extract<RunDecision, { scheduleId: string }> };

/** The run decided now, compared with the row a write after the marker needs: null when it holds. */
function changed(now: RunDecision, scheduleId: string, row: "archive" | "report"): KeptReason | null {
  if (now.row === "nothing" || now.row === "unread" || now.row === "skip") return now.reason;
  if (now.row !== row) return row === "archive" ? "not-silent" : "not-report";
  return now.scheduleId === scheduleId ? null : "schedule-changed";
}

/** Decides the run and writes its marker before any action. */
export async function markRun(deps: RunWriteDeps, event: TurnAfter, paseo: PaseoApi): Promise<Marked> {
  const decision = await decideRun(deps, event, paseo, "first");
  if (decision.row === "nothing") return { kind: "nothing" };
  if (decision.row === "unread") return { kind: "unread", error: decision.error };
  const outcome = decision.row === "skip" ? "skipped" : decision.row === "archive" ? "archived" : "reported";
  try {
    await within(paseo.agents.ref(event.agent.id).setMetadata({ [MARKER_KEY]: { outcome, at: deps.now().toISOString() } }), deps.paseoCallMs);
  } catch (error) {
    return { kind: "not-marked", scheduleId: decision.scheduleId, error };
  }
  return { kind: "marked", decision };
}

/** A marked report run's push, sent once when the run is still a report of `scheduleId` with push on; never retried, never throws. */
export async function pushReport(deps: RunWriteDeps, event: TurnAfter, paseo: PaseoApi, scheduleId: string): Promise<PushResult> {
  const now = await decideRun(deps, event, paseo, "marked");
  const reason = changed(now, scheduleId, "report");
  if (reason !== null || now.row !== "report") return { kind: "not-sent", reason: reason ?? "not-report" };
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
  const now = await decideRun(deps, event, paseo, "marked");
  const reason = changed(now, scheduleId, "archive");
  if (reason !== null || now.row !== "archive") return { kind: "kept", reason: reason ?? "not-silent" };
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
  const now = await decideRun(deps, event, paseo, { archived: archived.decided });
  const reason = changed(now, scheduleId, "archive");
  if (reason !== null || now.row !== "archive") return { kind: "kept-decided", reason: reason ?? "not-silent" };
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
    if (result.error) return { kind: "failed", workspaceId, error: new Error(result.error) };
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
  const parts = [refusal.detail ?? null, refusal.body ? null : detailText.refusedAt(write)].filter((part) => part !== null);
  return { ok: false, reason: refusal.reason, response: refusal.response, detail: parts.length === 0 ? null : parts.join("; ") };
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
    // Detached, so it must never reject: an unhandled rejection would end the daemon's plugin process.
    void creating
      .then(async (late) => {
        const lateId = idOf(late);
        try {
          await within(ctx.paseo.agents.ref(lateId).archive(), ctx.paseoCallMs);
          log(requestText.lateAgent(lateId, null));
        } catch (archiveError) {
          log(requestText.lateAgent(lateId, archiveError));
        }
      })
      .catch(() => undefined);
    return { ...failed("create-failed", detailText.error(error)), targetProject };
  }
}

/** The message decided again for the agent it created: placed in the target project, target and rule unchanged. */
async function decideForMade(ctx: DecisionContext, request: MessageRequest, made: MadeAgent, write: WriteKind): Promise<WriteRefused | null> {
  const decided = await decideMessage(ctx, request, made.agentId);
  if (!decided.ok) {
    // Before the record, the agent is checked for where Paseo placed it.
    if (write === "write-record" && decided.recipient !== undefined) return failed("wrong-placement", decided.detail ?? null);
    return refusedAt(decided, write);
  }
  if (decided.targetProject !== made.targetProject) return refusedAt({ ok: false, reason: "target-changed", response: RESPONSES.notFound }, write);
  if (!isDeepStrictEqual(decided.rule, made.rule)) return refusedAt({ ok: false, reason: "rule-changed", response: RESPONSES.notFound }, write);
  return null;
}

/** Writes the thread record, sealed for the agent the message created, into its metadata. */
export async function writeThreadRecord(ctx: DecisionContext, request: MessageRequest, made: MadeAgent, secret: Buffer): Promise<WriteRefused | null> {
  const refused = await decideForMade(ctx, request, made, "write-record");
  if (refused !== null) return refused;
  const record = sealThread(secret, made.agentId, {
    v: 1,
    fromAgent: request.sender.agentId,
    fromProject: request.sender.projectId,
    toProject: made.targetProject,
    created: ctx.now.toISOString(),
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
  const refused = await decideForMade(ctx, request, made, "send-message");
  if (refused !== null) return refused;
  const { agentId } = made;
  let sending: Promise<unknown> | undefined;
  try {
    sending = ctx.paseo.agents.ref(agentId).send(messageText.prompt(request.sender.projectName, nonceFor(text), text), { activeTurnBehavior: "queue" });
    await within(sending, ctx.paseoCallMs);
    return null;
  } catch (error) {
    // Detached, so it must never reject.
    void sending
      ?.then(async () => {
        try {
          await within(ctx.paseo.agents.ref(agentId).archive(), ctx.paseoCallMs);
          log(requestText.lateSend(agentId, null));
        } catch (archiveError) {
          log(requestText.lateSend(agentId, archiveError));
        }
      })
      .catch(() => undefined);
    return failed("send-failed", detailText.error(error));
  }
}

/**
 * Archives an agent this message created but must not keep; the outcome for the log. Never throws.
 * An agent that holds its thread record loses it first: Paseo may open an archived agent again (a
 * send that completes after its time limit), and without the record it can never reply.
 */
export async function discardMessageAgent(ctx: DecisionContext, agentId: string, recorded: boolean): Promise<string> {
  let removal = "";
  if (recorded) {
    try {
      await within(ctx.paseo.agents.ref(agentId).setMetadata({ [THREAD_KEY]: null }), ctx.paseoCallMs);
    } catch (error) {
      // The archive below still runs.
      removal = `${detailText.recordNotRemoved(agentId, error)}; `;
    }
  }
  try {
    await within(ctx.paseo.agents.ref(agentId).archive(), ctx.paseoCallMs);
    return `${removal}${detailText.archived(agentId)}`;
  } catch (error) {
    return `${removal}${detailText.notArchived(agentId, error)}`;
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
): Promise<{ ok: true; counted: ThreadRecord; original: AgentNow } | (WriteRefused & { thread: string | null })> {
  const decided = await decideReply(ctx, sender, secret, null);
  if (!decided.ok) return { ...refusedAt(decided, "count-reply"), thread: decided.thread };
  const thread = sender.agentId;
  const counted = sealThread(secret, thread, { ...decided.record, replies: decided.record.replies + 1 });
  try {
    await within(ctx.paseo.agents.ref(thread).setMetadata({ [THREAD_KEY]: { ...counted } }), ctx.paseoCallMs);
  } catch (error) {
    return { ...failed("record-failed", detailText.error(error)), thread };
  }
  return { ok: true, counted, original: decided.original };
}

export type ReplySent = { kind: "sent" } | { kind: "discarded"; original: "archived" | "unknown" } | ({ kind: "refused" } & WriteRefused);

/**
 * Sends a counted reply into the chat that sent the message, through Paseo's queue for non-agent
 * senders, which waits for the running turn to end and never touches an open permission. A chat
 * archived or gone meanwhile gets nothing: the reply is dropped.
 */
export async function sendReply(ctx: DecisionContext, sender: Sender, secret: Buffer, counted: ThreadRecord, text: string): Promise<ReplySent> {
  const decided = await decideReply(ctx, sender, secret, counted);
  if (!decided.ok) return { kind: "refused", ...refusedAt(decided, "send-reply") };
  if (decided.original.state !== "open") return { kind: "discarded", original: decided.original.state };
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

export type ScheduleCreated<P> =
  | (WriteRefused & { promptBytes: number | null })
  | {
      ok: true;
      checked: CheckedSchedule;
      promptBytes: number;
      /** What the create's pending clean-up holds. */
      pending: P;
      result: CliResult;
      dropped: string | null;
      language: PushLanguage;
    };

/**
 * Runs `paseo schedule create` in the sender's own project root. `intend` writes the create's pending
 * clean-up, with nothing awaited between the decision and the create: whatever becomes of the create,
 * also when this process ends during it, the schedule Paseo may make is looked for and counts toward
 * the cap. It returns the name to pass, or throws, and then there is no create. The prompt reaches the
 * CLI only as the last argument, after `--`.
 */
export async function createSchedule<P extends { name: string }>(
  ctx: DecisionContext,
  cli: CliDeps,
  sender: Sender,
  fields: Record<string, unknown>,
  intend: (making: Making) => P,
): Promise<ScheduleCreated<P>> {
  const decided = await decideSchedule(ctx, cli, sender, fields);
  if (!decided.ok) return { ...refusedAt(decided, "create-schedule"), promptBytes: decided.promptBytes };
  const { checked, root } = decided;
  const from = ctx.now.getTime();
  let pending: P;
  try {
    pending = intend({ projectId: sender.projectId, ...checked, root, from, expiresAt: new Date(from + checked.expiryMs) });
  } catch (error) {
    return { ...failed("record-failed", detailText.pendingNotWritten(error)), promptBytes: decided.promptBytes };
  }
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
    pending.name,
    "--json",
    "--",
    checked.prompt,
  ];
  const result = await runPaseo(args, cli.env, cli.limits);
  return { ok: true, checked, promptBytes: decided.promptBytes, pending, result, dropped: decided.dropped, language: decided.language };
}

/**
 * The plugin's one `paseo schedule delete`: one answer counts as deleted for every delete, Paseo's
 * own `{ status: "deleted" }`. Any other answer, also exit 0 with other JSON, did not delete as far as
 * the plugin can tell (fail closed), and the caller keeps what stands for the schedule. Only a
 * schedule ID reaches the CLI.
 */
async function deleteInPaseo(cli: { env: NodeJS.ProcessEnv; limits: CliLimits }, id: string): Promise<{ ok: true } | { ok: false; why: CliFailure }> {
  if (!SCHEDULE_ID.test(id)) return { ok: false, why: { kind: "unexpected-output" } };
  const result = await runPaseo(["schedule", "delete", id, "--json"], cli.env, cli.limits);
  if (!result.ok) return { ok: false, why: result.why };
  if ((result.output as { status?: unknown } | null)?.status !== "deleted") return { ok: false, why: { kind: "unexpected-output" } };
  return { ok: true };
}

export type Deleted = { ok: true; removeFailed: unknown } | { ok: false; why: CliFailure };

/**
 * Deletes a recorded agent schedule in Paseo, then removes its entry. A schedule Paseo has deleted
 * counts as deleted even when its entry cannot be removed from the file: it is removed in memory, and
 * the next write leaves it out.
 */
async function deleteRecorded(cli: CliDeps, entry: AgentScheduleEntry): Promise<Deleted> {
  const deleted = await deleteInPaseo(cli, entry.id);
  if (!deleted.ok) return deleted;
  try {
    cli.store.removeAgentSchedules(new Set([entry.id]));
    return { ok: true, removeFailed: null };
  } catch (error) {
    return { ok: true, removeFailed: error };
  }
}

/** `DELETE /schedules/<id>`: only an agent schedule recorded for the sender's project reaches the CLI. */
export async function deleteOwnSchedule(
  ctx: DecisionContext,
  cli: CliDeps,
  sender: Sender,
  id: string,
): Promise<WriteRefused | { ok: true; entry: AgentScheduleEntry; deleted: Deleted }> {
  const decided = await decideDelete(ctx, cli.store, sender, id);
  if (!decided.ok) {
    // An ID the plugin never recorded for the project needs no word on which write it missed.
    if (decided.reason === "unknown-schedule") return failed("unknown-schedule", null);
    return refusedAt(decided, "delete-schedule");
  }
  return { ok: true, entry: decided.entry, deleted: await deleteRecorded(cli, decided.entry) };
}

/** The owner's delete on the settings screen: only an ID from the plugin's own list reaches the CLI. Null for any other ID. */
export async function deleteOwnerSchedule(cli: CliDeps, id: string): Promise<{ entry: AgentScheduleEntry; deleted: Deleted } | null> {
  const entry = cli.store.agentSchedules().find((e) => e.id === id);
  if (entry === undefined) return null;
  return { entry, deleted: await deleteRecorded(cli, entry) };
}

/** Deletes again a schedule this request created but could not record. */
export function discardSchedule(cli: { env: NodeJS.ProcessEnv; limits: CliLimits }, id: string) {
  return deleteInPaseo(cli, id);
}

/** The clean-up's delete of a left-behind schedule, decided by the look's `inspect` right before it. */
export function deleteLeftBehind(cli: { env: NodeJS.ProcessEnv; limits: CliLimits }, id: string) {
  return deleteInPaseo(cli, id);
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
