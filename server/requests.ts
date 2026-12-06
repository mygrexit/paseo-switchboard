// The stage-2 listener's requests: first authenticate (spec #1 "Stage 2: endpoint", checks 1, 3, 4
// and 5), then, in the sending project's queue, the rate count and the route. The five routes live
// here; each sequences its writes (`server/writes.ts`), and every write decides the request again
// (`server/request-decision.ts`). Every request is answered from `RESPONSES` and logged in one line
// from `requestText`; a route sets the fields of the line's subject. An exception anywhere is a 404.
import type { IncomingMessage, ServerResponse } from "node:http";
import type { PluginHookContext, PluginNotifications, PluginSettings } from "@getpaseo/plugin/server";
import type { settingsDefinition } from "../shared/settings";
import { SCHEDULE_ID, agentSchedulesOf, createUnclearCreates, readListed, scheduleRow } from "./agent-schedules";
import { agentNow } from "./agents";
import { badgeMatches, tokenMatches } from "./badge";
import { TEXT_CAP, readBody } from "./body";
import { DEFAULT_CLI_LIMITS, type CliLimits } from "./cli";
import { createRateWindow, type Counted } from "./rate";
import { admitStage3, isRefusal, refuse, type Refusal, type RequestContext } from "./request-decision";
import { createSerialQueue } from "./serial";
import type { PrivateStore } from "./store";
import { within } from "./within";
import {
  countReply,
  createMessageAgent,
  createSchedule,
  deleteOwnSchedule,
  discardMessageAgent,
  sendMessage,
  sendReply,
  tellOwnerOfSchedule,
  writeThreadRecord,
} from "./writes";
import { RESPONSES, detailText, log, requestText, type RefusalReason, type RequestSubject, type Response } from "./texts";

type PaseoApi = PluginHookContext["paseo"];

/** The agent a request comes from, as the plugin established it. Nothing in the body counts. */
export interface Sender {
  agentId: string;
  /** Paseo's project ID (`prj_…`), read from the placement's `projectKey`. */
  projectId: string;
  projectName: string;
}

export interface RequestLimits extends CliLimits {
  /**
   * Time limit for one Paseo call while a request is decided, and for each of stage 1's reads and calls;
   * a call over it fails closed.
   */
  paseoCallMs: number;
  /** Time limit for creating an agent; an agent that appears later is archived. */
  paseoCreateMs: number;
}

export const DEFAULT_REQUEST_LIMITS: RequestLimits = { paseoCallMs: 10_000, paseoCreateMs: 30_000, ...DEFAULT_CLI_LIMITS };

interface RequestDeps {
  store: PrivateStore;
  settings: PluginSettings<typeof settingsDefinition.schema>;
  /** The Paseo API a hook or RPC handed over, or null while there is none. */
  paseo(): PaseoApi | null;
  /** Stage 2's stop flag: once the plugin begins to stop, no request still under way makes a write. */
  stopped(): boolean;
  now(): Date;
  limits: RequestLimits;
  notifications: PluginNotifications;
  /** The plugin's environment, for Paseo's CLI. */
  env: NodeJS.ProcessEnv;
}

type Route = RequestSubject["route"];

/** `DELETE /schedules/<id>`: one path segment, a schedule ID as Paseo makes them. */
const DELETE_PATH = /^\/schedules\/([^/?#]+)$/;

/**
 * The routes: exactly these method and path pairs, nothing else. Agents cannot update schedules, so
 * no other method reaches a schedule; a path ID that is not a plain schedule ID (encoded, empty,
 * with a slash or a query) is no route at all.
 */
function routeOf(method: string | undefined, url: string | undefined): { route: Route; schedule: string | null } | null {
  if (method === "POST") {
    if (url === "/message") return { route: "message", schedule: null };
    if (url === "/reply") return { route: "reply", schedule: null };
    if (url === "/schedules") return { route: "schedule", schedule: null };
    return null;
  }
  if (method === "GET") return url === "/schedules" ? { route: "list", schedule: null } : null;
  if (method === "DELETE") {
    const id = DELETE_PATH.exec(url ?? "")?.[1];
    return id !== undefined && SCHEDULE_ID.test(id) ? { route: "delete", schedule: id } : null;
  }
  return null;
}

/** A single header value; absent, repeated or empty headers count as missing. */
function header(req: IncomingMessage, name: string): string | null {
  const value = req.headers[name];
  return typeof value === "string" && value !== "" ? value : null;
}

/** The token of an `Authorization: Bearer <token>` header. */
function bearer(req: IncomingMessage): string | null {
  const match = /^Bearer +(\S+) *$/i.exec(header(req, "authorization") ?? "");
  return match?.[1] ?? null;
}

type Identified = { sender: Sender } | { refused: RefusalReason };

/** Check 6, first half: the body is a JSON object, or null. Its fields are left to the route. */
function parseObject(bytes: Buffer): Record<string, unknown> | null {
  let value: unknown;
  try {
    value = JSON.parse(bytes.toString("utf8"));
  } catch {
    return null;
  }
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

interface Decision {
  response: Response;
  line: string;
}

/** What a route answers: a refusal, or its response with more for the log line. */
type Answered = Refusal | { ok: true; response: Response; detail: string | null };

const answered = (response: Response, detail: string | null = null): Answered => ({ ok: true, response, detail });

export function createRequestHandler(deps: RequestDeps): (req: IncomingMessage, res: ServerResponse) => void {
  const rate = createRateWindow();
  const queue = createSerialQueue();
  /** Stage 3's creates with an unclear outcome, in memory only. */
  const unclear = createUnclearCreates();
  /** Checks 3 to 5: service token, badge, and an agent that exists, is not archived and has a project. */
  async function identify(req: IncomingMessage, paseo: PaseoApi): Promise<Identified> {
    const token = bearer(req);
    if (token === null || !tokenMatches(deps.store.tokenHash(), token)) return { refused: "service-token" };
    const agentId = header(req, "x-switchboard-agent");
    const badge = header(req, "x-switchboard-badge");
    if (agentId === null || badge === null || !badgeMatches(deps.store, agentId, badge)) return { refused: "badge" };
    // Only the exact agent the badge was made for counts.
    const now = await agentNow(paseo, agentId, deps.limits.paseoCallMs);
    if (now.state === "unknown") return { refused: "unknown-agent" };
    if (now.state === "archived") return { refused: "archived-agent" };
    if (now.project === null) return { refused: "no-project" };
    return { sender: { agentId, projectId: now.project.id, projectName: now.project.name } };
  }

  /** Decides one request: the response and its log line. */
  async function decide(req: IncomingMessage): Promise<Decision> {
    const time = deps.now().toISOString();
    const refuseEarly = (response: Response, reason: RefusalReason): Decision => ({
      response,
      line: requestText.refused(time, response.status, reason),
    });
    // Check 1: without a Paseo API nothing can be decided.
    const paseo = deps.paseo();
    if (paseo === null) return refuseEarly(RESPONSES.unavailable, "no-paseo-api");
    const routed = routeOf(req.method, req.url);
    if (routed === null) return refuseEarly(RESPONSES.notFound, "no-route");
    // Check 2: the body cap, before anything else is looked at.
    const body = await readBody(req);
    if (body.kind === "too-large") return refuseEarly(RESPONSES.tooLarge, "body-too-large");
    // Checks 3 to 5: the sender.
    const identified = await identify(req, paseo);
    if ("refused" in identified) return refuseEarly(RESPONSES.notFound, identified.refused);
    const sender = identified.sender;
    // The rest, one request at a time per sending project: the rate limit depends on it.
    return queue.run(sender.projectId, async () => {
      // Check 8 is decided by the route, but every request that passed checks 3 to 5 counts, refused or not.
      const counted = rate.count(sender.projectId, deps.now().getTime());
      const subject: RequestSubject = { route: routed.route, targetProject: null, thread: null, schedule: routed.schedule, textBytes: null, listed: null };
      const answer = await decideRoute(contextFor(paseo, sender, counted), subject, body.bytes);
      return {
        response: answer.response,
        line: requestText.identified(time, sender, subject, answer.response.status, answer.ok ? null : answer.reason, answer.detail),
      };
    });
  }

  /** What every decision and write of the request needs. */
  function contextFor(paseo: PaseoApi, sender: Sender, counted: Counted): RequestContext {
    return {
      sender,
      paseo,
      settings: async () => {
        const state = await within(deps.settings.read(), deps.limits.paseoCallMs);
        return state.status === "ready" ? state.values : null;
      },
      stopped: deps.stopped,
      counted,
      clock: deps.now,
      secret: deps.store.secret,
      env: deps.env,
      limits: deps.limits,
      unclear,
      notifications: deps.notifications,
    };
  }

  function answer(res: ServerResponse, response: Response): void {
    if (res.headersSent || res.destroyed) return;
    res.writeHead(response.status, {
      "content-type": "application/json",
      "cache-control": "no-store",
      connection: "close",
    });
    res.end(response.body);
  }

  return (req: IncomingMessage, res: ServerResponse): void => {
    void decide(req)
      .then(
        ({ response, line }) => {
          log(line);
          answer(res, response);
        },
        (error: unknown) => {
          log(requestText.failed(deps.now().toISOString(), error));
          answer(res, RESPONSES.notFound);
        },
      )
      .catch(() => res.destroy());
  };
}

/** Checks 6 to 9 and the route, for a request of an identified sender; runs in its project's queue. */
async function decideRoute(ctx: RequestContext, subject: RequestSubject, bytes: Buffer): Promise<Answered> {
  if (subject.route === "schedule" || subject.route === "list" || subject.route === "delete") return decideStage3(ctx, subject, bytes);
  // Checks 6 and 7: the body and the text.
  const fields = parseObject(bytes);
  if (fields === null || typeof fields.text !== "string") return refuse("bad-body", RESPONSES.badRequest);
  const text = fields.text;
  subject.textBytes = Buffer.byteLength(text, "utf8");
  if (subject.textBytes > TEXT_CAP) return refuse("text-too-large", RESPONSES.tooLarge);

  const settings = await ctx.settings();
  if (settings === null) return refuse("settings-unknown");
  // Check 8: the sending project's rate limit, before the target or the thread is looked up.
  if (ctx.counted.over(settings.rateLimitPerHour)) return refuse("rate-limited", RESPONSES.tooMany);
  if (subject.route === "reply") return reply(ctx, subject, text);
  return message(ctx, subject, fields.to, text);
}

/**
 * The stage-3 routes. With stage 2 or the sending project's stage-3 switch off, every stage-3 path
 * is a 404 whatever the body; then the rate limit, then the route. Listing and deleting read no body.
 */
async function decideStage3(ctx: RequestContext, subject: RequestSubject, bytes: Buffer): Promise<Answered> {
  const settings = await ctx.settings();
  if (settings === null) return refuse("settings-unknown");
  const admitted = admitStage3(settings, ctx.sender.projectId, ctx.counted);
  if (isRefusal(admitted)) return admitted;
  if (subject.route === "list") return listSchedules(ctx, subject);
  if (subject.route === "delete") return deleteSchedule(ctx, subject);
  const fields = parseObject(bytes);
  if (fields === null) return refuse("bad-body", RESPONSES.badRequest);
  return newSchedule(ctx, subject, fields);
}

/**
 * POST /message (spec #1 "Stage 2: new message"): start a fresh, idle agent in the target project's
 * root with the pair rule's provider, model and mode, write the thread record sealed for that agent
 * once Paseo placed it in the target project, and only then send it the framed text. An agent the
 * request created and must not keep is archived. Nothing in the request affects the agent's
 * configuration.
 */
async function message(ctx: RequestContext, subject: RequestSubject, to: unknown, text: string): Promise<Answered> {
  const created = await createMessageAgent(ctx, to);
  subject.targetProject = created.targetProject;
  if (!created.ok) return created;
  const { made } = created;
  const discarded = async (refusal: Refusal, recorded: boolean): Promise<Refusal> => {
    const discard = await discardMessageAgent(ctx, made.agentId, recorded);
    return { ...refusal, detail: detailText.joined([refusal.detail, discard]) };
  };
  // Without its record the agent could never reply; an agent Paseo placed elsewhere never gets one.
  const unrecorded = await writeThreadRecord(ctx, to, made);
  if (unrecorded !== null) return discarded(unrecorded, false);
  // Only now does the text leave the plugin: into the agent that is placed in the target project,
  // holds its record and is still open, while the pair rule it was created under is still the one
  // saved.
  const unsent = await sendMessage(ctx, to, made, text);
  if (unsent !== null) return discarded(unsent, true);
  return answered(RESPONSES.accepted(made.agentId));
}

/**
 * POST /reply (spec #1 "Stage 2: reply" and "Thread record"): the thread comes from the replying
 * agent's own metadata, never from the body, so only the agent a message started can reply on its
 * thread. The reply is counted in the record before anything is sent, then goes into the thread's
 * origin agent. Runs inside the sending project's queue: the record is read there, and only a holder
 * placed in the record's target project gets past its decision, so every reply on one thread runs in
 * that one project's queue, one after another.
 */
async function reply(ctx: RequestContext, subject: RequestSubject, text: string): Promise<Answered> {
  const counted = await countReply(ctx);
  subject.thread = counted.thread;
  if (!counted.ok) return counted;
  const record = counted.counted;
  // The origin agent was archived or is gone: the reply is counted and dropped.
  if (counted.origin.state !== "open") return answered(RESPONSES.replied, detailText.discarded(record.fromAgent, counted.origin.state));
  // Refused here, the reply stays counted, as after a failed send.
  const sent = await sendReply(ctx, record, text);
  if (!sent.ok) return sent;
  return answered(RESPONSES.replied, sent.dropped === null ? null : detailText.discarded(record.fromAgent, sent.dropped));
}

/**
 * POST /schedules (spec #1 "Stage 3: schedules created by agents", ticket #115): the create in the
 * sender's own project, then the owner's push. Nothing is recorded: Paseo's list, read for every
 * decision, shows the schedule by its signed mark. A create with an unclear outcome counts toward the
 * cap in memory for two CLI time limits; nothing is looked for or deleted after it.
 */
async function newSchedule(ctx: RequestContext, subject: RequestSubject, fields: Record<string, unknown>): Promise<Answered> {
  const created = await createSchedule(ctx, fields);
  subject.textBytes = created.promptBytes;
  if (!created.ok) return created;
  if (created.outcome === "not-started") return refuse("cli-failed", RESPONSES.notFound, created.failure);
  if (created.outcome === "unclear") {
    // Paseo may have made the schedule even though the call failed, also later: until its list can
    // show it, the create counts toward the cap in memory, for the create's own time limit and one more.
    const window = 2 * ctx.limits.cliMs;
    ctx.unclear.add(ctx.sender.projectId, created.random, ctx.clock().getTime() + window);
    return refuse("cli-failed", RESPONSES.notFound, detailText.joined([created.failure, detailText.unclear(window)]));
  }
  subject.schedule = created.id;
  const push = await tellOwnerOfSchedule(ctx, created.language, created.id);
  return answered(RESPONSES.scheduled(created.id), detailText.push(push));
}

/** GET /schedules: the sender project's agent schedules, as one `ls` shows them. */
async function listSchedules(ctx: RequestContext, subject: RequestSubject): Promise<Answered> {
  const listed = await readListed(ctx);
  // Fail closed: without Paseo's list the plugin cannot tell which schedules are the project's.
  if (!listed.ok) return refuse("cli-failed", RESPONSES.notFound, detailText.cli("ls", listed.why));
  const own = agentSchedulesOf(ctx.secret, listed.rows, ctx.sender.projectId);
  subject.listed = own.length;
  return answered(RESPONSES.listed(own.map(scheduleRow)));
}

/** DELETE /schedules/<id>: only an agent schedule of the sender's project reaches the CLI. */
async function deleteSchedule(ctx: RequestContext, subject: RequestSubject): Promise<Answered> {
  const outcome = await deleteOwnSchedule(ctx, subject.schedule ?? "");
  if (!outcome.ok) return outcome;
  if (!outcome.deleted.ok) return refuse("cli-failed", RESPONSES.notFound, detailText.cli("delete", outcome.deleted.why));
  return answered(RESPONSES.deleted);
}
