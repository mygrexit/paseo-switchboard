// Request decision for the stage-2 listener: first authenticate (spec #1 "Stage 2: endpoint",
// checks 1, 3, 4 and 5), then apply the rules of the route, then act. Every request is answered
// from `RESPONSES` and logged in one line from `requestText`; an exception anywhere is a 404.
import type { IncomingMessage, ServerResponse } from "node:http";
import type { PluginHookContext } from "@getpaseo/plugin/server";
import { badgeMatches, tokenMatches } from "./badge";
import type { PrivateStore } from "./store";
import { RESPONSES, log, requestText, type RefusalReason, type Response } from "./texts";

type PaseoApi = PluginHookContext["paseo"];

/** The agent a request comes from, as the plugin established it. Nothing in the body counts. */
export interface Sender {
  agentId: string;
  /** Paseo's project ID (`prj_…`), read from the placement's `projectKey`. */
  projectId: string;
  projectName: string;
}

export interface RequestLimits {
  /** Time limit for one Paseo call while a request is decided; a call over it fails closed. */
  paseoCallMs: number;
}

export const DEFAULT_REQUEST_LIMITS: RequestLimits = { paseoCallMs: 10_000 };

interface RequestDeps {
  store: PrivateStore;
  /** The Paseo API a hook or RPC handed over, or null while there is none. */
  paseo(): PaseoApi | null;
  now(): Date;
  limits: RequestLimits;
}

type Route = "message";

/** The routes: exactly these method and path pairs, nothing else. */
function routeOf(method: string | undefined, url: string | undefined): Route | null {
  if (method === "POST" && url === "/message") return "message";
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

export function createRequestHandler(deps: RequestDeps): (req: IncomingMessage, res: ServerResponse) => void {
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
  async function decide(req: IncomingMessage): Promise<{ response: Response; line: string }> {
    const time = deps.now().toISOString();
    // Check 1: without a Paseo API nothing can be decided.
    const paseo = deps.paseo();
    if (paseo === null) return { response: RESPONSES.unavailable, line: requestText.refused(time, RESPONSES.unavailable.status, "no-paseo-api") };
    const route = routeOf(req.method, req.url);
    if (route === null) return { response: RESPONSES.notFound, line: requestText.refused(time, RESPONSES.notFound.status, "no-route") };
    const identified = await identify(req, paseo);
    if ("refused" in identified) {
      return { response: RESPONSES.notFound, line: requestText.refused(time, RESPONSES.notFound.status, identified.refused) };
    }
    // No pair rules exist yet: every identified request is refused like any other.
    return { response: RESPONSES.notFound, line: requestText.identified(time, identified.sender, RESPONSES.notFound.status) };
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
