// Request decision for the stage-2 listener: first authenticate (spec #1 "Stage 2: endpoint",
// checks 1, 3, 4 and 5), then apply the rules of the route, then act. Every request is answered
// from `RESPONSES` and logged in one line from `requestText`; an exception anywhere is a 404.
import type { IncomingMessage, ServerResponse } from "node:http";
import type { PluginHookContext, PluginNotifications, PluginSettings } from "@getpaseo/plugin/server";
import type { settingsDefinition } from "../shared/settings";
import { SCHEDULE_ID, agentSchedulesOf, createUnclearCreates, readListed, scheduleRow, type Stage3Deps } from "./agent-schedules";
import { agentNow } from "./agents";
import { badgeMatches, tokenMatches } from "./badge";
import { readBody } from "./body";
import { DEFAULT_CLI_LIMITS, type CliLimits } from "./cli";
import { newMessage } from "./message";
import { createRateWindow, type Counted } from "./rate";
import { reply } from "./reply";
import { admitStage3, type DecisionContext } from "./request-decision";
import { newSchedule } from "./schedules";
import { createSerialQueue } from "./serial";
import type { PrivateStore } from "./store";
import { within } from "./within";
import { deleteOwnSchedule } from "./writes";
import {
  RESPONSES,
  detailText,
  log,
  requestError,
  requestText,
  type DecisionReason,
  type RefusalReason,
  type RequestSubject,
  type Response,
} from "./texts";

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

/** The longest message text: 4096 UTF-8 bytes. */
export const TEXT_CAP = 4096;

interface RequestDeps {
  store: PrivateStore;
  settings: PluginSettings<typeof settingsDefinition.schema>;
  /** The Paseo API a hook or RPC handed over, or null while there is none. */
  paseo(): PaseoApi | null;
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

type Decided = (response: Response, reason: DecisionReason | null, detail?: string | null) => Decision;

export interface RequestHandler {
  handle(req: IncomingMessage, res: ServerResponse): void;
  /** The plugin begins to stop: no request still under way reaches an effect. */
  stop(): void;
}

export function createRequestHandler(deps: RequestDeps): RequestHandler {
  const rate = createRateWindow();
  const queue = createSerialQueue();
  /** Stage 3's creates with an unclear outcome, in memory only. */
  const stage3: Stage3Deps = { secret: deps.store.secret, env: deps.env, limits: deps.limits, unclear: createUnclearCreates() };
  let stopped = false;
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
    const refuse = (response: Response, reason: RefusalReason): Decision => ({
      response,
      line: requestText.refused(time, response.status, reason),
    });
    // Check 1: without a Paseo API nothing can be decided.
    const paseo = deps.paseo();
    if (paseo === null) return refuse(RESPONSES.unavailable, "no-paseo-api");
    const routed = routeOf(req.method, req.url);
    if (routed === null) return refuse(RESPONSES.notFound, "no-route");
    // Check 2: the body cap, before anything else is looked at.
    const body = await readBody(req);
    if (body.kind === "too-large") return refuse(RESPONSES.tooLarge, "body-too-large");
    // Checks 3 to 5: the sender.
    const identified = await identify(req, paseo);
    if ("refused" in identified) return refuse(RESPONSES.notFound, identified.refused);
    const sender = identified.sender;
    // The rest, one request at a time per sending project: the rate limit depends on it.
    return queue.run(sender.projectId, () => decideFor(time, paseo, sender, routed.route, routed.schedule, body.bytes));
  }

  /** What every decision of a request reads through. */
  function contextFor(paseo: PaseoApi, counted: Counted): DecisionContext {
    return {
      paseo,
      settings: async () => {
        const state = await within(deps.settings.read(), deps.limits.paseoCallMs);
        return state.status === "ready" ? state.values : null;
      },
      stopped: () => stopped,
      paseoCallMs: deps.limits.paseoCallMs,
      counted,
      now: deps.now(),
    };
  }

  /** Checks 6 to 9 and the action, for a request of an identified sender; runs in its project's queue. */
  async function decideFor(
    time: string,
    paseo: PaseoApi,
    sender: Sender,
    route: Route,
    schedule: string | null,
    bytes: Buffer,
  ): Promise<Decision> {
    // Check 8 is decided below, but every request that passed checks 3 to 5 counts, refused or not.
    const counted = rate.count(sender.projectId, deps.now().getTime());

    const subject: RequestSubject = { route, targetProject: null, thread: null, schedule, textBytes: null, listed: null };
    const decided = (response: Response, reason: DecisionReason | null, detail: string | null = null): Decision => ({
      response,
      line: requestText.identified(time, sender, subject, response.status, reason, detail),
    });
    if (route === "schedule" || route === "list" || route === "delete") return decideStage3(paseo, sender, bytes, counted, subject, decided);
    // Checks 6 and 7: the body and the text.
    const fields = parseObject(bytes);
    if (fields === null || typeof fields.text !== "string") return decided(RESPONSES.badRequest, "bad-body");
    const text = fields.text;
    subject.textBytes = Buffer.byteLength(text, "utf8");
    if (subject.textBytes > TEXT_CAP) return decided(RESPONSES.tooLarge, "text-too-large");

    const settings = await within(deps.settings.read(), deps.limits.paseoCallMs);
    if (settings.status !== "ready") return decided(RESPONSES.notFound, "settings-unknown");
    // Check 8: the sending project's rate limit.
    if (counted.over(settings.values.rateLimitPerHour)) return decided(RESPONSES.tooMany, "rate-limited");
    const ctx = contextFor(paseo, counted);
    if (route === "reply") {
      const outcome = await reply(ctx, deps.store.secret, sender, text);
      subject.thread = outcome.thread;
      return decided(outcome.response, outcome.reason, outcome.detail);
    }
    const outcome = await newMessage({ ctx, secret: deps.store.secret, paseoCreateMs: deps.limits.paseoCreateMs }, sender, fields.to, text);
    subject.targetProject = outcome.targetProject;
    return decided(outcome.response, outcome.reason, outcome.detail);
  }

  /**
   * The stage-3 routes. With stage 2 or the sending project's stage-3 switch off, every stage-3 path
   * is a 404 whatever the body; then the rate limit, then the route. Listing and deleting read no body.
   */
  async function decideStage3(
    paseo: PaseoApi,
    sender: Sender,
    bytes: Buffer,
    counted: Counted,
    subject: RequestSubject,
    decided: Decided,
  ): Promise<Decision> {
    const settings = await within(deps.settings.read(), deps.limits.paseoCallMs);
    if (settings.status !== "ready") return decided(RESPONSES.notFound, "settings-unknown");
    const admitted = admitStage3(settings.values, sender.projectId, counted);
    if ("ok" in admitted) return decided(admitted.response, admitted.reason);
    if (subject.route === "list") return listSchedules(sender, subject, decided);
    const ctx = contextFor(paseo, counted);
    if (subject.route === "delete") return deleteSchedule(ctx, sender, subject, decided);
    const fields = parseObject(bytes);
    if (fields === null) return decided(RESPONSES.badRequest, "bad-body");
    const outcome = await newSchedule({ ctx, stage3, notifications: deps.notifications, clock: deps.now }, sender, fields);
    subject.schedule = outcome.schedule;
    subject.textBytes = outcome.promptBytes;
    return decided(outcome.response, outcome.reason, outcome.detail);
  }

  /** GET /schedules: the sender project's agent schedules, as one `ls` shows them. */
  async function listSchedules(sender: Sender, subject: RequestSubject, decided: Decided): Promise<Decision> {
    const listed = await readListed(stage3);
    // Fail closed: without Paseo's list the plugin cannot tell which schedules are the project's.
    if (!listed.ok) return decided(RESPONSES.notFound, "cli-failed", detailText.cli("ls", listed.why));
    const own = agentSchedulesOf(stage3.secret, listed.rows, sender.projectId);
    subject.listed = own.length;
    return decided(RESPONSES.listed(own.map(scheduleRow)), null);
  }

  /** DELETE /schedules/<id>: only an agent schedule of the sender's project reaches the CLI. */
  async function deleteSchedule(ctx: DecisionContext, sender: Sender, subject: RequestSubject, decided: Decided): Promise<Decision> {
    const outcome = await deleteOwnSchedule(ctx, stage3, sender, subject.schedule ?? "");
    if (!outcome.ok) return decided(outcome.response, outcome.reason, outcome.detail);
    if (!outcome.deleted.ok) return decided(RESPONSES.notFound, "cli-failed", detailText.cli("delete", outcome.deleted.why));
    return decided(RESPONSES.deleted, null);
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

  const handle = (req: IncomingMessage, res: ServerResponse): void => {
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

  return {
    handle,
    stop: () => {
      stopped = true;
    },
  };
}
