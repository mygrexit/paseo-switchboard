// Request decision for the stage-2 listener: first authenticate (spec #1 "Stage 2: endpoint",
// checks 1, 3, 4 and 5), then apply the rules of the route, then act. Every request is answered
// from `RESPONSES` and logged in one line from `requestText`; an exception anywhere is a 404.
import type { IncomingMessage, ServerResponse } from "node:http";
import type { PluginHookContext, PluginNotifications, PluginSettings } from "@getpaseo/plugin/server";
import { agentScheduleRules, type settingsDefinition } from "../shared/settings";
import { badgeMatches, tokenMatches } from "./badge";
import { readBody } from "./body";
import { DEFAULT_CLI_LIMITS, type CliLimits } from "./cli";
import { newMessage } from "./message";
import { createRateWindow } from "./rate";
import { reply } from "./reply";
import { newSchedule } from "./schedules";
import { createSerialQueue } from "./serial";
import type { PrivateStore } from "./store";
import {
  RESPONSES,
  log,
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
  /** Time limit for one Paseo call while a request is decided; a call over it fails closed. */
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

type Route = "message" | "reply" | "schedule";

/** The routes: exactly these method and path pairs, nothing else. */
function routeOf(method: string | undefined, url: string | undefined): Route | null {
  if (method !== "POST") return null;
  if (url === "/message") return "message";
  if (url === "/reply") return "reply";
  if (url === "/schedules") return "schedule";
  return null;
}

class TimeLimit extends Error {}

function within<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TimeLimit(`no answer from Paseo within ${ms} ms`)), ms);
  });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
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

export function createRequestHandler(deps: RequestDeps): (req: IncomingMessage, res: ServerResponse) => void {
  const rate = createRateWindow();
  const queue = createSerialQueue();

  /** Checks 3 to 5: service token, badge, and an agent that exists, is not archived and has a project. */
  async function identify(req: IncomingMessage, paseo: PaseoApi): Promise<Identified> {
    const token = bearer(req);
    if (token === null || !tokenMatches(deps.store.tokenHash(), token)) return { refused: "service-token" };
    const agentId = header(req, "x-switchboard-agent");
    const badge = header(req, "x-switchboard-badge");
    if (agentId === null || badge === null || !badgeMatches(deps.store, agentId, badge)) return { refused: "badge" };
    const found = await within(paseo.agents.ref(agentId).refresh(), deps.limits.paseoCallMs);
    // Paseo also resolves ID prefixes; only the exact agent the badge was made for counts.
    if (!found || found.agent.id !== agentId) return { refused: "unknown-agent" };
    if (found.agent.archivedAt != null) return { refused: "archived-agent" };
    const projectId = found.project?.projectKey;
    if (!found.project || typeof projectId !== "string" || projectId === "") return { refused: "no-project" };
    return { sender: { agentId, projectId, projectName: found.project.projectName } };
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
    const route = routeOf(req.method, req.url);
    if (route === null) return refuse(RESPONSES.notFound, "no-route");
    // Check 2: the body cap, before anything else is looked at.
    const body = await readBody(req);
    if (body.kind === "too-large") return refuse(RESPONSES.tooLarge, "body-too-large");
    // Checks 3 to 5: the sender.
    const identified = await identify(req, paseo);
    if ("refused" in identified) return refuse(RESPONSES.notFound, identified.refused);
    const sender = identified.sender;
    // The rest, one request at a time per sending project: the rate limit depends on it.
    return queue.run(sender.projectId, () => decideFor(time, paseo, sender, route, body.bytes));
  }

  /** Checks 6 to 9 and the action, for a request of an identified sender; runs in its project's queue. */
  async function decideFor(time: string, paseo: PaseoApi, sender: Sender, route: Route, bytes: Buffer): Promise<Decision> {
    // Check 8 is decided below, but every request that passed checks 3 to 5 counts, refused or not.
    const counted = rate.count(sender.projectId, deps.now().getTime());

    const subject: RequestSubject = { route, targetProject: null, thread: null, schedule: null, textBytes: null };
    const decided = (response: Response, reason: DecisionReason | null, detail: string | null = null): Decision => ({
      response,
      line: requestText.identified(time, sender, subject, response.status, reason, detail),
    });
    if (route === "schedule") return decideSchedule(paseo, sender, bytes, counted, subject, decided);
    // Checks 6 and 7: the body and the text.
    const fields = parseObject(bytes);
    if (fields === null || typeof fields.text !== "string") return decided(RESPONSES.badRequest, "bad-body");
    const text = fields.text;
    subject.textBytes = Buffer.byteLength(text, "utf8");
    if (subject.textBytes > TEXT_CAP) return decided(RESPONSES.tooLarge, "text-too-large");

    const settings = await within(deps.settings.read(), deps.limits.paseoCallMs);
    if (settings.status !== "ready") return decided(RESPONSES.notFound, "settings-unknown");
    // Check 8: the sending project's rate limit.
    if (counted > settings.values.rateLimitPerHour) return decided(RESPONSES.tooMany, "rate-limited");
    if (route === "reply") {
      const outcome = await reply(
        {
          paseo,
          secret: deps.store.secret,
          settings: settings.values,
          now: deps.now(),
          within: (promise) => within(promise, deps.limits.paseoCallMs),
        },
        sender,
        text,
      );
      subject.thread = outcome.thread;
      return decided(outcome.response, outcome.reason, outcome.detail);
    }
    const outcome = await newMessage(
      {
        paseo,
        secret: deps.store.secret,
        settings: settings.values,
        now: deps.now(),
        within: (promise) => within(promise, deps.limits.paseoCallMs),
        withinCreate: (promise) => within(promise, deps.limits.paseoCreateMs),
      },
      sender,
      fields.to,
      text,
    );
    subject.targetProject = outcome.targetProject;
    return decided(outcome.response, outcome.reason, outcome.detail);
  }

  /**
   * POST /schedules (stage 3). With stage 2 or the sending project's stage-3 switch off, every
   * stage-3 path is a 404 whatever the body; then the rate limit, the body and the broker.
   */
  async function decideSchedule(
    paseo: PaseoApi,
    sender: Sender,
    bytes: Buffer,
    counted: number,
    subject: RequestSubject,
    decided: (response: Response, reason: DecisionReason | null, detail?: string | null) => Decision,
  ): Promise<Decision> {
    const settings = await within(deps.settings.read(), deps.limits.paseoCallMs);
    if (settings.status !== "ready") return decided(RESPONSES.notFound, "settings-unknown");
    const rules = settings.values.stage2Enabled ? agentScheduleRules(settings.values, sender.projectId) : null;
    if (rules === null) return decided(RESPONSES.notFound, "stage3-off");
    if (counted > settings.values.rateLimitPerHour) return decided(RESPONSES.tooMany, "rate-limited");
    const fields = parseObject(bytes);
    if (fields === null) return decided(RESPONSES.badRequest, "bad-body");
    const outcome = await newSchedule(
      {
        paseo,
        store: deps.store,
        settings: settings.values,
        notifications: deps.notifications,
        now: deps.now(),
        env: deps.env,
        cliLimits: deps.limits,
        within: (promise) => within(promise, deps.limits.paseoCallMs),
      },
      sender,
      rules,
      fields,
    );
    subject.schedule = outcome.schedule;
    subject.textBytes = outcome.promptBytes;
    return decided(outcome.response, outcome.reason, outcome.detail);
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

  return (req, res) => {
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
