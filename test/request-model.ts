// The event-sequence model for stages 2 and 3 (issue #46): the real plugin through its server entry,
// requests over HTTP to its real listener, the fake host and the fake `paseo`, here in the test
// process. fast-check's scheduler decides when each event starts and when each Paseo call, settings
// read and CLI call answers. Time moves only by `time` events: `setTimeout` is mocked, so a call runs
// over its time limit exactly when such an event passes while it is still waiting, and it completes
// whenever the scheduler releases it afterwards.
//
// After every step (one scheduler release, then everything outside the scheduler finished) the
// checks below run. The reference rules restate the spec and the glossary; nothing is taken from the
// plugin's code.
//
// I1  Every write of stages 2 and 3 (GLOSSARY "Write": an agent created or archived, a text sent,
//     metadata written or removed, a schedule created or deleted, a push) is decided immediately
//     before its call, on new reads of everything its flow's rules rest on: the sender (GLOSSARY
//     "Sender": it exists, is not archived and is placed in the project it was identified in), the
//     recipient of a send and of a message's thread record (the agent the message created, open and
//     placed in the target project; for a reply, the chat that sent the message, open and placed in
//     the sending project), for a reply also the chat that sent the message when its count is written
//     (open there or not open), and the settings (the route's rules allow the write; the owner's own
//     delete needs only the settings read). Each of these reads answered, the last of each kind
//     allows the write, and the flow made no other Paseo or CLI call between the first of them and
//     the write. Writes that need no read, as `server/writes.ts` says: archiving an agent the same
//     message request created, removing its thread record first, and the owner's push about a schedule
//     the same request created. A write of stage 2 or 3 outside a request or the owner's delete
//     violates I1; stage 1's writes are not part of the model.
// I2  A thread takes at most 5 replies, and only from its holder, into the chat that sent its message.
// I3  At every schedule create, the project's agent schedules in Paseo are fewer than the cap of the
//     settings read before it.
// I4  Every 404 has the identity refusal's body; 400 only for a malformed body, 413 only for a body
//     or text over its size, 429 only for a schedule at the cap or a project over the rate limit.
// I5  No send into a running turn, onto an open permission or into an archived agent.
// I6  No secret in any response or log line.
// I7  At the end of a run, every message agent the plugin created is archived, or placed in its target
//     project with a thread record that verifies for it.
//
// Assumptions of the model, as Paseo behaves: a call made after the plugin stopped fails ("Paseo API
// is disposed"), while calls already made complete; a `schedule create` the CLI gave up on is carried
// out, if at all, within one CLI time limit after the kill, inside the window in which the plugin
// counts it in memory (#115). A restart forgets that count (the README's remaining window), so the
// model checks the cap at each create (I3), not the number of schedules Paseo holds afterwards.
//
// Before the events, Alpha's first chat creates one agent schedule through a request like any other,
// so that deletes find one.
//
// Two narrowings of I7, for agents the plugin cannot archive and nothing looks for later: an agent of
// a message the plugin was handling when it stopped (with the Paseo API disposed, it can be left
// open without a record, or appear later), and an agent whose archive Paseo refused, when the log
// says so.
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, createHmac } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { join } from "node:path";
import { mock } from "node:test";
import { isDeepStrictEqual } from "node:util";
import type fc from "fast-check";
import { createPlugin } from "../server/plugin";
import { inProcessPaseo, type InProcessAnswer, type InProcessCall, type InProcessPaseo } from "./fake-paseo";
import { createHost, type FakeAgent, type Host, type PacedCall } from "./harness";
import { TOKEN, addAgent, badgeOf, dataDir, secretsOf, stored, type Exchange as SweptExchange } from "./stage2";

// ---- the world the events act on ----

export const NOW = "2026-12-05T10:00:00.000Z";
const DAY = 24 * 60 * 60 * 1000;
/** The rate limit's window: one hour (GLOSSARY "Rate limit"). */
const RATE_WINDOW_MS = 60 * 60 * 1000;
export const LIMITS = { paseoCallMs: 10_000, paseoCreateMs: 30_000, cliMs: 30_000 };

export type ProjectKey = "alpha" | "beta" | "gamma";
export const PROJECTS: Record<ProjectKey, { id: string; name: string; renamed: string; root: string }> = {
  alpha: { id: "prj_aaaaaaaaaaaaaaaa", name: "Alpha", renamed: "Alpha", root: "/projects/alpha" },
  beta: { id: "prj_bbbbbbbbbbbbbbbb", name: "Beta", renamed: "Beta Two", root: "/projects/beta" },
  gamma: { id: "prj_cccccccccccccccc", name: "Gamma", renamed: "Gamma Two", root: "/projects/gamma" },
};
const PROJECT_KEYS = Object.keys(PROJECTS) as ProjectKey[];
const projectById = (id: string | null | undefined) => PROJECT_KEYS.find((k) => PROJECTS[k].id === id) ?? null;
/** The names a message may be addressed to: every project's name before and after a rename. */
export const TARGET_NAMES = ["Alpha", "Beta", "Beta Two", "Gamma", "Gamma Two"];

/** The owner's chats: two in Alpha, one in Beta. */
export const CHATS: Array<{ id: string; project: ProjectKey }> = [
  { id: "chat-a1", project: "alpha" },
  { id: "chat-a2", project: "alpha" },
  { id: "chat-b1", project: "beta" },
];

const SCHEDULE_PAIR = { provider: "claude/sonnet", mode: "default" };
const OTHER_PAIR = { provider: "claude/opus", mode: "default" };
/** The cron expressions requests use, with the shortest gap between two runs in minutes. */
const CRONS = { daily: { cron: "0 9 * * *", minutes: 24 * 60 }, tight: { cron: "*/10 * * * *", minutes: 10 } };

interface Pair {
  fromProject: string;
  toProject: string;
  provider: string;
  model: string;
  mode: string;
}
interface ScheduleRules {
  enabled: boolean;
  cap: number;
  minIntervalMinutes: number;
  maxExpiryDays: number;
  allowed: Array<{ provider: string; mode: string }>;
}
/** The settings document as the model saves it; always complete and valid. */
export interface Doc {
  stage2Enabled: boolean;
  listenAddress: string;
  listenPort: number;
  rateLimitPerHour: number;
  pushLanguage: "en";
  pairs: Pair[];
  allowSameProject: Record<string, boolean>;
  agentSchedules: Record<string, ScheduleRules>;
}

const pair = (from: ProjectKey, to: ProjectKey, model = "sonnet"): Pair => ({
  fromProject: PROJECTS[from].id,
  toProject: PROJECTS[to].id,
  provider: "claude",
  model,
  mode: "plan",
});
const scheduleRules = (): ScheduleRules => ({ enabled: true, cap: 2, minIntervalMinutes: 30, maxExpiryDays: 30, allowed: [{ ...SCHEDULE_PAIR }] });

export function initialDoc(port: number): Doc {
  return {
    stage2Enabled: true,
    listenAddress: "127.0.0.1",
    listenPort: port,
    rateLimitPerHour: 1000,
    pushLanguage: "en",
    pairs: [pair("alpha", "beta"), pair("beta", "alpha"), pair("alpha", "gamma"), pair("alpha", "alpha")],
    allowSameProject: {},
    // Beta starts at the smallest cap, so that requests often meet it.
    agentSchedules: { [PROJECTS.alpha.id]: scheduleRules(), [PROJECTS.beta.id]: { ...scheduleRules(), cap: 1 } },
  };
}

// ---- reference rules (spec #1, GLOSSARY) ----

/** The one rule allowing `from` → `to` in `doc`, or null: exactly one rule, and within a project only with its switch. */
function ruleFor(doc: Doc, from: string, to: string): Pair | null {
  if (!doc.stage2Enabled) return null;
  if (from === to && doc.allowSameProject[from] !== true) return null;
  const rules = doc.pairs.filter((r) => r.fromProject === from && r.toProject === to);
  return rules.length === 1 ? rules[0]! : null;
}

/** A project's stage-3 rules while stage 2 and its switch are on, else null. */
function stage3(doc: Doc, project: string): ScheduleRules | null {
  const rules = doc.agentSchedules[project];
  return doc.stage2Enabled && rules?.enabled === true ? rules : null;
}

// ---- events ----

export type BodyKind = "ok" | "bad" | "big" | "huge";
export type Change =
  | { k: "pair"; from: ProjectKey; to: ProjectKey }
  | { k: "model"; from: ProjectKey; to: ProjectKey }
  | { k: "stage2" }
  | { k: "same"; project: ProjectKey }
  | { k: "stage3"; project: ProjectKey }
  | { k: "cap"; project: ProjectKey; cap: number }
  | { k: "approve"; project: ProjectKey }
  /** The owner sets the rate limit; a low one is soon reached. */
  | { k: "rate"; limit: number };

export type ModelEvent =
  /** `from` picks among the chats and the agents messages started so far. */
  | { t: "message"; from: number; to: string; body: BodyKind }
  /** `from` picks among the agents messages started, -1 the latest (a chat while there is none). */
  | { t: "reply"; from: number; body: BodyKind }
  | { t: "schedule"; from: number; pair: "approved" | "other"; cron: "daily" | "tight"; expiry: "7d" | "60d"; body: "ok" | "bad" | "huge" }
  | { t: "list"; from: number }
  /** `pick` picks among the schedules Paseo has, then an unknown ID. */
  | { t: "delete"; from: number; pick: number }
  | { t: "settings"; change: Change }
  | { t: "time"; ms: number }
  /** The owner deletes a schedule Paseo has on the settings screen; only an agent schedule is deleted. */
  | { t: "owner-delete"; pick: number }
  /** The owner opens the agent schedules on the settings screen. */
  | { t: "owner-list" }
  | { t: "rename"; project: "beta" | "gamma" }
  | { t: "remove"; project: "beta" | "gamma" }
  /** The owner archives a chat or an agent a message started. */
  | { t: "archive"; agent: number }
  /** A chat's turn starts or ends, with or without an open permission. */
  | { t: "turn"; agent: number; running: boolean; permission: boolean }
  | { t: "restart" };

export function describeEvent(e: ModelEvent): string {
  switch (e.t) {
    case "message":
      return `message from sender ${e.from} to "${e.to}" (${e.body} body)`;
    case "reply":
      return `reply from holder ${e.from} (${e.body} body)`;
    case "schedule":
      return `schedule from sender ${e.from}: ${e.pair} pair, ${e.cron} cron, expiry ${e.expiry}, ${e.body} body`;
    case "list":
      return `list schedules from sender ${e.from}`;
    case "delete":
      return `delete schedule pick ${e.pick} from sender ${e.from}`;
    case "settings":
      return `settings: ${JSON.stringify(e.change)}`;
    case "time":
      return `time passes: ${e.ms} ms`;
    case "owner-delete":
      return `owner deletes agent schedule pick ${e.pick} on the settings screen`;
    case "owner-list":
      return "owner lists agent schedules on the settings screen";
    case "rename":
      return `project ${e.project} renamed`;
    case "remove":
      return `project ${e.project} removed`;
    case "archive":
      return `owner archives agent pick ${e.agent}`;
    case "turn":
      return `chat ${e.agent}: running ${e.running}, permission ${e.permission}`;
    case "restart":
      return "the plugin restarts on the same data";
  }
}

/** Which Paseo calls fail and how CLI calls answer, in the order the calls begin; then all succeed. */
export interface Faults {
  paseo: boolean[];
  cli: InProcessAnswer[];
}

// ---- what the model records ----

export interface Violation {
  inv: "I1" | "I2" | "I3" | "I4" | "I5" | "I6" | "I7" | "model";
  message: string;
}

/** The async context the model follows a call back to. */
interface Who {
  /** The request, by number. */
  req?: number;
  /** The plugin instance (1 for the first start, 2 after one restart, …). */
  instance: number;
  /** Not a request: the plugin's own work or the owner's. */
  what?: string;
}

interface CallRec {
  k: number;
  op: string;
  id?: string;
  arg?: unknown;
  who: Who | undefined;
  fails: boolean;
  answered: boolean;
  /** When it answered, as a position in the story. */
  answeredAt: number;
  /** For a settings read: the version of the document it answered with. */
  version: number | null;
  /** For an agent read: the agent as Paseo had it when the read answered. */
  seen: AgentSeen | null;
}

/** An agent as a read shows it: open, archived or unknown to Paseo, and the project it is placed in. */
interface AgentSeen {
  state: "open" | "archived" | "unknown";
  project: string | null;
}

/** A write of stages 2 and 3 that the reference rules decide. */
type WriteKind = "create-agent" | "write-record" | "send" | "count-reply" | "create-schedule" | "delete-schedule" | "owner-delete";

/** A read a write's decision rests on: the sender, a recipient (by agent ID) or the settings. */
type Need = { what: "sender" | "recipient" | "original"; id: string } | { what: "settings" };

interface Exchange extends SweptExchange {
  n: number;
  route: "message" | "reply" | "schedule" | "list" | "delete" | "probe";
  bodyKind: BodyKind;
  sender: string;
  senderProject: string | null;
  sentVersion: number;
  /** The model's clock when the request was sent, and when the model first saw it settled. */
  sentAt: number;
  settledAt: number | null;
  arrived: boolean;
  ended: boolean;
  settled: boolean;
  error: string | null;
  checked: boolean;
  /** The plugin instance that received the request. */
  instance: number | null;
  /** The plugin stopped while the request was under way. */
  cut: boolean;
  /** The server that received the request; once it closes, the client is about to learn of it. */
  server: net.Server | null;
  closing: boolean;
}

/** A message agent the plugin created, as the model knows it from the create call. */
interface Thread {
  creator: number;
  fromAgent: string;
  fromProject: string;
  toProject: string;
  provider: string;
  modeId: string;
  replies: number;
}

const MODEL_HEADER = "x-model-request";
/** The thread record's metadata key (GLOSSARY "Thread record"). */
const THREAD_KEY = "switchboard/thread";
/** The fake calls that write (GLOSSARY "Write"); the workspace archive is stage 1's only. */
const WRITE_OPS = new Set(["agent.create", "agent.send", "agent.setMetadata", "agent.archive", "notifications.send", "cli create", "cli delete"]);

/** The port of the model's listener, the same for every run. */
let port: number | null = null;

/**
 * A free port below Linux's ephemeral range (32768 and up), found once. The other stage-2 test files,
 * running at the same time, take ephemeral ports and bind them a moment later; a port from that
 * range, probed a hundred times over, could be taken by one of them in between.
 */
async function modelPort(): Promise<number> {
  for (let candidate = port ?? 23_000; candidate < 24_000; candidate++) {
    const probe = net.createServer();
    const free = await new Promise<boolean>((resolve) => {
      probe.once("error", () => resolve(false));
      probe.listen({ host: "127.0.0.1", port: candidate, exclusive: true }, () => resolve(true));
    });
    if (free) await new Promise<void>((resolve) => probe.close(() => resolve()));
    if (free) return (port = candidate);
  }
  throw new Error("no free port for the request model");
}

// The world of the run under way, for the hooks on Node's HTTP server below.
let current: World | null = null;
const als = new AsyncLocalStorage<Who>();

/**
 * Hooks on Node's HTTP and net servers for the model, for the whole test process: each request the
 * listener receives runs in its own async context, and the model sees when it arrives, when it is
 * answered and when a server opens or closes. Returns how to take them off.
 */
export function installModelHooks(): () => void {
  const emit = http.Server.prototype.emit;
  const end = http.ServerResponse.prototype.end;
  const listen = net.Server.prototype.listen;
  const close = net.Server.prototype.close;
  http.Server.prototype.emit = function (this: http.Server, event: string | symbol, ...args: unknown[]) {
    const world = current;
    const req = args[0] as http.IncomingMessage | undefined;
    const n = Number(req?.headers?.[MODEL_HEADER]);
    if (event !== "request" || world === null || !Number.isInteger(n)) return (emit as (...a: unknown[]) => boolean).call(this, event, ...args);
    world.arrived(n, this);
    return als.run({ req: n, instance: world.live }, () => (emit as (...a: unknown[]) => boolean).call(this, event, ...args));
  } as typeof emit;
  http.ServerResponse.prototype.end = function (this: http.ServerResponse, ...args: unknown[]) {
    const n = Number(this.req?.headers?.[MODEL_HEADER]);
    if (Number.isInteger(n)) current?.ended(n);
    return (end as (...a: unknown[]) => http.ServerResponse).apply(this, args);
  } as typeof end;
  net.Server.prototype.listen = function (this: net.Server, ...args: unknown[]) {
    const done = current?.busy();
    if (done) {
      this.once("listening", done);
      this.once("error", done);
    }
    return (listen as (...a: unknown[]) => net.Server).apply(this, args);
  } as typeof listen;
  net.Server.prototype.close = function (this: net.Server, ...args: unknown[]) {
    const done = current?.busy();
    if (done) this.once("close", done);
    current?.closes(this);
    return (close as (...a: unknown[]) => net.Server).apply(this, args);
  } as typeof close;
  return () => {
    http.Server.prototype.emit = emit;
    http.ServerResponse.prototype.end = end;
    net.Server.prototype.listen = listen;
    net.Server.prototype.close = close;
  };
}

export class World {
  readonly host: Host;
  readonly cli: InProcessPaseo;
  readonly violations: Violation[] = [];
  readonly story: string[] = [];
  readonly exchanges: Exchange[] = [];
  readonly calls: CallRec[] = [];
  readonly threads = new Map<string, Thread>();
  /** Every settings document saved, in order; a read answers with the last one. */
  readonly versions: Doc[] = [];
  /** Counts per response status, and other outcomes, for the diagnostics. */
  readonly outcomes = new Map<string, number>();
  /** The running plugin instance, 0 while it is stopped. */
  live = 0;
  private instance = 0;
  private stopPlugin: (() => Promise<void>) | null = null;
  private clock = Date.parse(NOW);
  private port = 0;
  private createdCount = 0;
  private requestCount = 0;
  private netBusy = 0;
  private faultAt = { paseo: 0, cli: 0 };
  private readonly pending = new Set<Promise<unknown>>();
  private readonly killedCreates: Array<{ call: InProcessCall; at: number }> = [];
  private seen = { logs: 0, violations: 0 };
  private notFoundBody: string | null = null;
  private renamed = new Set<ProjectKey>();
  /** Agents the owner archived (directly or with their project), and when, as a position in the story. */
  private readonly ownerArchived = new Map<string, number>();
  private removed = new Set<ProjectKey>();
  private uninstall: (() => void) | null = null;
  /** Faults apply only once the plugin is up. */
  private faulting = false;
  /** Answers that reached the client during the current step, for the story. */
  private readonly answers: Array<{ n: number; line: string }> = [];
  /** Once set, calls answer at once, so that a run cut short can still stop. */
  private draining = false;

  constructor(
    readonly s: fc.Scheduler,
    readonly faults: Faults,
  ) {
    this.host = createHost();
    this.host.paced.by = (call) => this.paced(call);
    this.cli = inProcessPaseo({ now: () => new Date(this.clock).toISOString(), begin: (call) => this.cliBegins(call) });
  }

  // ---- hooks the server patches call ----

  arrived(n: number, server: net.Server): void {
    const ex = this.exchanges.find((e) => e.n === n);
    if (ex) {
      ex.arrived = true;
      ex.instance = this.live;
      ex.server = server;
    }
  }

  /** A server closes: the requests it holds lose their connection. */
  closes(server: net.Server): void {
    for (const ex of this.exchanges) if (ex.server === server && !ex.settled) ex.closing = true;
  }

  ended(n: number): void {
    const ex = this.exchanges.find((e) => e.n === n);
    if (ex) ex.ended = true;
  }

  /** A server opens or closes; returns what marks it done. */
  busy(): () => void {
    this.netBusy++;
    let done = false;
    return () => {
      if (done) return;
      done = true;
      this.netBusy--;
    };
  }

  // ---- the run ----

  /** The plugin on the fake host with stage 2 and 3 on, everything settled. */
  async begin(): Promise<void> {
    current = this;
    this.uninstall = this.cli.install();
    mock.timers.enable({ apis: ["setTimeout"] });
    for (const key of PROJECT_KEYS) {
      const p = PROJECTS[key];
      this.host.projects.set(p.id, { projectId: p.id, name: p.name, rootPath: p.root });
    }
    for (const chat of CHATS) {
      const p = PROJECTS[chat.project];
      addAgent(this.host, chat.id, { id: p.id, name: p.name });
      this.host.workspaces.get(`ws-${chat.id}`)!.cwd = p.root;
    }
    this.port = await modelPort();
    this.save(initialDoc(this.port));
    this.startPlugin();
    await this.drive(() => true);
    // The body every refusal by rule must have: the identity refusal's.
    const probe = this.request("probe", "POST", "/message", "chat-a1", "{}", "ok", { authorization: "Bearer wrong-token-for-the-probe" });
    await this.drive(() => probe.settled);
    this.notFoundBody = probe.reply;
    if (probe.status !== 404) this.violate("model", `the identity refusal answered ${probe.status}`);
    // Alpha starts with one agent schedule, so that deletes find one: a create takes many calls, and
    // a schedule made during the run rarely exists yet when a delete picks its ID.
    this.schedule({ t: "schedule", from: 0, pair: "approved", cron: "daily", expiry: "7d", body: "ok" });
    const first = this.exchanges.at(-1)!;
    await this.drive(() => first.settled);
    if (first.status !== 202) this.violate("model", `the first agent schedule answered ${first.status}`);
    this.faulting = true;
  }

  /** Starts an event; it goes on by itself, as the scheduler releases what it waits for. */
  run(e: ModelEvent, i: number): void {
    this.note(`== event ${i + 1}: ${describeEvent(e)}`);
    switch (e.t) {
      case "message":
        return void this.message(e);
      case "reply":
        return void this.reply(e);
      case "schedule":
        return void this.schedule(e);
      case "list":
        return void this.request("list", "GET", "/schedules", this.sender(e.from), undefined, "ok");
      case "delete": {
        const ids = [...this.cli.schedules.map((s) => s.id), "a00000ff"];
        return void this.request("delete", "DELETE", `/schedules/${ids[e.pick % ids.length]}`, this.sender(e.from), undefined, "ok");
      }
      case "settings":
        return this.change(e.change);
      case "time":
        return this.advance(e.ms);
      case "owner-delete": {
        const ids = this.cli.schedules.map((s) => s.id);
        if (ids.length === 0) return this.note("(no schedule in Paseo)");
        return this.owner("delete", () => this.host.rpc("switchboard.agent-schedules.delete", { id: ids[e.pick % ids.length] }));
      }
      case "owner-list":
        return this.owner("list", () => this.host.rpc("switchboard.agent-schedules", {}));
      case "rename":
        return this.rename(e.project);
      case "remove":
        return this.remove(e.project);
      case "archive": {
        const agent = this.host.agents.get(this.sender(e.agent));
        if (agent && !agent.archivedAt) {
          agent.archivedAt = "2026-12-05T11:00:00.000Z";
          this.ownerArchived.set(agent.id, this.story.length);
        }
        return;
      }
      case "turn": {
        const agent = this.host.agents.get(CHATS[e.agent % CHATS.length]!.id)!;
        agent.running = e.running;
        agent.pendingPermissions = e.permission ? [{ id: "perm-1" }] : [];
        // As Paseo: messages queued behind the turn go in once it ended and nothing waits for the owner.
        if (!e.running && !e.permission && agent.timeline !== "unreadable") {
          for (const text of agent.queued?.splice(0) ?? []) agent.timeline.push({ item: { type: "user_message", text } });
        }
        return;
      }
      case "restart":
        return void this.track(this.restart());
    }
  }

  /** Releases scheduled work one piece at a time, checking after each, until `done` and nothing is under way. */
  async drive(done: () => boolean): Promise<void> {
    const deadline = Date.now() + 60_000;
    for (;;) {
      await this.quiet();
      this.checkStep();
      if (this.violations.length > 0) return;
      if (this.s.count() > 0) {
        await this.s.waitNext(1);
        continue;
      }
      if (done() && this.pending.size === 0 && this.exchanges.every((e) => e.settled)) return;
      if (Date.now() > deadline) throw new Error(`the model did not settle:\n${this.story.join("\n")}`);
      await new Promise((resolve) => setImmediate(resolve));
    }
  }

  /** The end of a run: I7, then a stop of its own, then the checks once more. */
  async finish(): Promise<void> {
    if (this.violations.length > 0) return;
    this.checkThreads();
    if (this.violations.length > 0) return;
    if (this.live !== 0) {
      const stopping = this.track(this.stop());
      await this.drive(() => true);
      await stopping;
    }
    this.checkStep();
  }

  /** Ends the run whatever state it is in: everything answers at once, the plugin stops, files go. */
  async dispose(): Promise<void> {
    this.draining = true;
    try {
      mock.timers.reset();
      if (this.live !== 0) await this.stop();
    } finally {
      this.uninstall?.();
      this.host.restoreConsole();
      current = null;
      rmSync(this.host.dir, { recursive: true, force: true });
    }
  }

  /** Counts the reason words of the plugin's request log lines, to see what the runs reached. */
  countReasons(): void {
    for (const line of this.host.logs) {
      const reason = / (?:\d{3}) \(([a-z0-9-]+)\)/.exec(line)?.[1] ?? /request refused \(([a-z0-9-]+)\)/.exec(line)?.[1];
      if (reason !== undefined) this.count(`reason ${reason}`);
    }
  }

  /** The whole story of the run, without anything random, for comparing runs. */
  digest(): string {
    return createHash("sha256").update(this.story.join("\n")).digest("hex");
  }

  // ---- plugin lifecycle ----

  private startPlugin(): void {
    this.instance++;
    this.live = this.instance;
    const who: Who = { instance: this.live, what: "plugin" };
    this.note(`plugin start #${this.live}`);
    this.stopPlugin = als.run(who, () =>
      createPlugin(this.host.server, {
        now: () => new Date(this.clock),
        env: { PASEO_HOME: this.host.dir, PATH: "/nonexistent", PASEO_AGENT_ID: "agent-daemon" },
        limits: LIMITS,
      }),
    );
    // The owner's settings screen hands the plugin its Paseo API.
    als.run({ instance: this.live, what: "owner" }, () => void this.host.rpc("switchboard.token.set", { token: TOKEN }));
  }

  private async stop(): Promise<void> {
    const instance = this.live;
    const stop = this.stopPlugin;
    // As Paseo: the Paseo API is disposed first, then the plugin's cleanup runs.
    this.live = 0;
    this.stopPlugin = null;
    for (const ex of this.exchanges) if (ex.instance === instance && !ex.ended) ex.cut = true;
    this.note(`plugin stop #${instance}`);
    await als.run({ instance, what: "stop" }, () => stop?.());
    this.note(`plugin stopped #${instance}`);
  }

  private async restart(): Promise<void> {
    if (this.live === 0) return;
    await this.stop();
    this.startPlugin();
  }

  // ---- events ----

  private sender(pick: number): string {
    const all = [...CHATS.map((c) => c.id), ...this.threads.keys()];
    return all[pick % all.length]!;
  }

  private text(kind: BodyKind, n: number, field: "text" | "prompt", extra: Record<string, unknown> = {}): string {
    const words = field === "text" ? `Model message ${n}: please look at the build` : `Model prompt ${n}: check the build and report`;
    if (kind === "bad") return `not json ${n}`;
    if (kind === "huge") return JSON.stringify({ ...extra, [field]: `${words} ${"y".repeat(17_000)}` });
    if (kind === "big") return JSON.stringify({ ...extra, [field]: `${words} ${"z".repeat(4_097)}` });
    return JSON.stringify({ ...extra, [field]: words });
  }

  private message(e: Extract<ModelEvent, { t: "message" }>): void {
    const n = this.requestCount + 1;
    this.request("message", "POST", "/message", this.sender(e.from), this.text(e.body, n, "text", { to: e.to }), e.body);
  }

  private reply(e: Extract<ModelEvent, { t: "reply" }>): void {
    const holders = [...this.threads.keys()];
    const from = holders.length === 0 ? CHATS[0]!.id : e.from < 0 ? holders.at(-1)! : holders[e.from % holders.length]!;
    const n = this.requestCount + 1;
    this.request("reply", "POST", "/reply", from, this.text(e.body, n, "text"), e.body);
  }

  private schedule(e: Extract<ModelEvent, { t: "schedule" }>): void {
    const n = this.requestCount + 1;
    const fields = { ...(e.pair === "approved" ? SCHEDULE_PAIR : OTHER_PAIR), cron: CRONS[e.cron].cron, expiresIn: e.expiry, name: `Model ${n}` };
    this.request("schedule", "POST", "/schedules", this.sender(e.from), this.text(e.body, n, "prompt", fields), e.body);
  }

  private request(
    route: Exchange["route"],
    method: string,
    path: string,
    sender: string,
    body: string | undefined,
    bodyKind: BodyKind,
    over: Record<string, string> = {},
  ): Exchange {
    const n = ++this.requestCount;
    const headers: Record<string, string> = {
      "content-type": "application/json",
      authorization: `Bearer ${TOKEN}`,
      "x-switchboard-agent": sender,
      "x-switchboard-badge": badgeOf(this.host, sender),
      [MODEL_HEADER]: String(n),
      ...over,
    };
    if (body !== undefined) headers["content-length"] = String(Buffer.byteLength(body));
    const agent = this.host.agents.get(sender);
    const ws = agent?.workspaceId ? this.host.workspaces.get(agent.workspaceId) : undefined;
    const ex: Exchange = {
      n,
      route,
      bodyKind,
      sender,
      senderProject: ws?.projectId ?? null,
      sentVersion: this.versions.length - 1,
      sentAt: this.clock,
      settledAt: null,
      headers,
      body,
      status: null,
      reply: null,
      arrived: false,
      ended: false,
      settled: false,
      error: null,
      checked: false,
      instance: null,
      cut: false,
      server: null,
      closing: false,
    };
    this.exchanges.push(ex);
    this.note(`request #${n}: ${method} ${path} as ${sender}`);
    const req = http.request({ host: "127.0.0.1", port: this.port, method, path, headers, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => {
        ex.status = res.statusCode ?? 0;
        ex.reply = Buffer.concat(chunks).toString("utf8");
        ex.settled = true;
        this.answers.push({ n, line: `answer #${n}: ${ex.status} ${ex.reply.slice(0, 120)}` });
      });
      res.on("error", () => {
        ex.error ??= "response error";
        ex.settled = true;
      });
    });
    req.on("error", (error: NodeJS.ErrnoException) => {
      if (ex.settled) return;
      ex.error = error.code ?? "error";
      ex.settled = true;
      this.answers.push({ n, line: `answer #${n}: no answer (${ex.error})` });
    });
    req.end(body);
    return ex;
  }

  private save(doc: Doc): void {
    this.versions.push(structuredClone(doc));
    this.note(`settings v${this.versions.length - 1}`);
    void this.host.setSettings(structuredClone(doc));
  }

  private change(c: Change): void {
    const doc = structuredClone(this.versions.at(-1)!);
    switch (c.k) {
      case "pair": {
        const i = doc.pairs.findIndex((r) => r.fromProject === PROJECTS[c.from].id && r.toProject === PROJECTS[c.to].id);
        if (i >= 0) doc.pairs.splice(i, 1);
        else doc.pairs.push(pair(c.from, c.to));
        break;
      }
      case "model":
        for (const r of doc.pairs) {
          if (r.fromProject === PROJECTS[c.from].id && r.toProject === PROJECTS[c.to].id) r.model = r.model === "sonnet" ? "opus" : "sonnet";
        }
        break;
      case "stage2":
        doc.stage2Enabled = !doc.stage2Enabled;
        break;
      case "same": {
        const id = PROJECTS[c.project].id;
        doc.allowSameProject[id] = doc.allowSameProject[id] !== true;
        break;
      }
      case "stage3": {
        const id = PROJECTS[c.project].id;
        const rules = (doc.agentSchedules[id] ??= { ...scheduleRules(), enabled: false });
        rules.enabled = !rules.enabled;
        break;
      }
      case "cap": {
        const id = PROJECTS[c.project].id;
        (doc.agentSchedules[id] ??= { ...scheduleRules(), enabled: false }).cap = c.cap;
        break;
      }
      case "approve": {
        const id = PROJECTS[c.project].id;
        const rules = (doc.agentSchedules[id] ??= { ...scheduleRules(), enabled: false });
        const i = rules.allowed.findIndex((p) => p.provider === OTHER_PAIR.provider);
        if (i >= 0) rules.allowed.splice(i, 1);
        else rules.allowed.push({ ...OTHER_PAIR });
        break;
      }
      case "rate":
        doc.rateLimitPerHour = c.limit;
        break;
    }
    this.save(doc);
  }

  /** Time moves on: the plugin's clock and every time limit. */
  private advance(ms: number): void {
    const to = this.clock + ms;
    // A create the CLI gave up on is carried out within one CLI time limit, or not at all.
    for (const late of this.killedCreates.splice(0)) {
      if (late.call.done) continue;
      if (late.at + late.call.timeoutMs <= to) {
        this.cli.carryOut(late.call);
        this.note(`paseo carries out a create the CLI gave up on (${late.call.answer})`);
      } else this.killedCreates.push(late);
    }
    this.clock = to;
    this.cli.expire(new Date(to).toISOString());
    mock.timers.tick(ms);
    for (const call of this.cli.calls) {
      if (call.killed && !call.done && call.argv[1] === "create" && !this.killedCreates.some((k) => k.call === call)) {
        this.killedCreates.push({ call, at: this.clock });
      }
    }
  }

  private owner(what: string, call: () => Promise<unknown>): void {
    const done = als.run({ instance: this.live, what: `owner ${what}` }, () =>
      call().then(
        () => this.note(`owner ${what}: done`),
        () => this.note(`owner ${what}: failed`),
      ),
    );
    this.track(done);
  }

  private rename(key: "beta" | "gamma"): void {
    if (this.removed.has(key)) return;
    const p = PROJECTS[key];
    const name = this.renamed.has(key) ? p.name : p.renamed;
    if (this.renamed.has(key)) this.renamed.delete(key);
    else this.renamed.add(key);
    this.host.projects.get(p.id)!.name = name;
    for (const ws of this.host.workspaces.values()) if (ws.projectId === p.id) ws.projectName = name;
  }

  /** As Paseo when a project is removed: gone from the list, its workspaces and their agents archived away. */
  private remove(key: "beta" | "gamma"): void {
    if (this.removed.has(key)) return;
    this.removed.add(key);
    const id = PROJECTS[key].id;
    this.host.projects.delete(id);
    for (const [wsId, ws] of [...this.host.workspaces]) {
      if (ws.projectId !== id) continue;
      this.host.workspaces.delete(wsId);
      for (const agent of this.host.agents.values()) {
        if (agent.workspaceId !== wsId || agent.archivedAt) continue;
        agent.archivedAt = "2026-12-05T11:00:00.000Z";
        this.ownerArchived.set(agent.id, this.story.length);
      }
    }
  }

  private track<T>(work: Promise<T>): Promise<T> {
    const tracked = work.catch(() => undefined).finally(() => this.pending.delete(tracked));
    this.pending.add(tracked);
    return work;
  }

  // ---- the fake calls ----

  private label(op: string, id: string | undefined, who: Who | undefined): string {
    const by = who?.req !== undefined ? `request #${who.req}` : (who?.what ?? "settings change");
    return `${op}${id ? ` ${id}` : ""} for ${by}`;
  }

  private paced(call: PacedCall): Promise<void> {
    if (this.draining) return Promise.resolve();
    const who = als.getStore();
    const rec: CallRec = { k: this.calls.length, op: call.op, id: call.id, arg: call.arg, who, fails: false, answered: false, answeredAt: -1, version: null, seen: null };
    this.calls.push(rec);
    if (call.op === "agent.send") this.excuseLateArchive(rec);
    const label = this.label(call.op, call.id, who);
    // As Paseo: once the plugin stopped, its Paseo API is disposed.
    if (who !== undefined && who.instance !== this.live) {
      rec.fails = true;
      rec.answered = true;
      rec.answeredAt = this.story.length;
      this.note(`${label}: refused, the Paseo API is disposed`);
      return Promise.reject(new Error("Paseo API is disposed"));
    }
    rec.fails = this.faulting && (this.faults.paseo[this.faultAt.paseo++] ?? false);
    this.note(`${label}: begins${rec.fails ? " (will fail)" : ""}`);
    this.writeBegins(rec);
    return this.s.schedule(Promise.resolve(), label).then(() => {
      rec.answered = true;
      rec.answeredAt = this.story.length;
      if (call.op === "settings.read") rec.version = this.versions.length - 1;
      // The fake host reads the agent right after this, before any event can change it.
      if (call.op === "agent.refresh") rec.seen = this.agentSeen(call.id ?? "");
      this.note(`${label}: answers${rec.fails ? " with an error" : ""}`);
      if (rec.fails) throw new Error(`${call.op} failed`);
      if (call.op === "agent.create") this.created(rec);
    });
  }

  /**
   * The fake host judges an archived recipient when the send is made. Paseo offers no compare-and-set,
   * so as for every read I1 checks, an archive between the request's last look at the recipient and the
   * send is allowed when only the send's settings read lies between them; nothing wider.
   */
  private excuseLateArchive(rec: CallRec): void {
    const i = this.host.violations.findIndex((v, at) => at >= this.seen.violations && v.id === rec.id && v.why === "sent into an archived agent");
    const archived = this.ownerArchived.get(rec.id ?? "");
    if (i < 0 || archived === undefined) return;
    const mine = this.calls.filter((c) => c.k < rec.k && c.who?.req !== undefined && c.who.req === rec.who?.req);
    const look = mine.findLastIndex((c) => c.op === "agent.refresh" && c.id === rec.id && c.answered && !c.fails);
    if (look < 0 || archived < mine[look]!.answeredAt) return;
    if (!mine.slice(look + 1).every((c) => c.op === "settings.read")) return;
    this.host.violations.splice(i, 1);
    this.note(`(${rec.id} was archived after the request last looked at it, during the settings read before the send)`);
  }

  private cliBegins(call: InProcessCall): Promise<void> {
    if (this.draining) return Promise.resolve();
    const who = als.getStore();
    call.answer = (this.faulting && this.faults.cli[this.faultAt.cli++]) || "paseo";
    if (call.answer === "made-then-exit" && call.argv[1] !== "create") call.answer = "exit";
    const op = `cli ${call.argv[1]}`;
    const rec: CallRec = { k: this.calls.length, op, arg: call.argv, who, fails: call.answer !== "paseo", answered: false, answeredAt: -1, version: null, seen: null };
    this.calls.push(rec);
    const label = this.label(`${op}${call.argv[2] && call.argv[1] !== "create" ? ` ${call.argv[2]}` : ""}`, undefined, who);
    this.note(`${label}: begins (${call.answer})`);
    this.writeBegins(rec);
    return this.s.schedule(Promise.resolve(), label).then(() => {
      rec.answered = true;
      rec.answeredAt = this.story.length;
      this.note(`${label}: answers${call.killed ? " after the CLI gave up" : ""}`);
    });
  }

  /** An agent create answered: the model learns which message agent it made. */
  private created(rec: CallRec): void {
    this.createdCount++;
    const id = `created-${this.createdCount}`;
    const ex = this.exchanges.find((e) => e.n === rec.who?.req);
    const options = rec.arg as { cwd: string; config: { provider: string; modeId: string } };
    const target = PROJECT_KEYS.find((k) => PROJECTS[k].root === options.cwd);
    if (!ex || ex.senderProject === null || target === undefined) {
      this.violate("model", `agent ${id} created outside a message request`);
      return;
    }
    this.threads.set(id, {
      creator: ex.n,
      fromAgent: ex.sender,
      fromProject: ex.senderProject,
      toProject: PROJECTS[target].id,
      provider: options.config.provider,
      modeId: options.config.modeId,
      replies: 0,
    });
  }

  // ---- I1, I2, I3: checked as each write begins ----

  /** The agent as Paseo has it now: open, archived or unknown, and where it is placed. */
  private agentSeen(id: string): AgentSeen {
    const agent = this.host.agents.get(id);
    if (!agent) return { state: "unknown", project: null };
    const ws = agent.workspaceId ? this.host.workspaces.get(agent.workspaceId) : undefined;
    return { state: agent.archivedAt ? "archived" : "open", project: ws?.projectId ?? null };
  }

  /** I1 (and I2, I3 for what a write sends or creates): a write begins. Reads, and stage 1's writes, pass. */
  private writeBegins(rec: CallRec): void {
    const op = rec.op;
    if (!WRITE_OPS.has(op)) return;
    const ex = rec.who?.req === undefined ? undefined : this.exchanges.find((e) => e.n === rec.who!.req);
    const at = `${ex ? `request #${ex.n}` : (rec.who?.what ?? "no flow")}: ${op}${rec.id ? ` ${rec.id}` : ""} (call ${rec.k})`;
    if (ex === undefined) {
      if (op === "cli delete" && rec.who?.what === "owner delete") return this.decided(rec, at, "owner-delete", undefined);
      // Stage 1 writes markers, archives runs and pushes reports outside any request.
      if (op === "agent.setMetadata" || op === "agent.archive" || op === "notifications.send") return;
      return this.violate("I1", `${at}: a write of stage 2 or 3 outside any request`);
    }
    // Writes that need no read (`server/writes.ts`): a message request discards an agent it created.
    const own = rec.id !== undefined && this.threads.get(rec.id)?.creator === ex.n;
    const removal = op === "agent.setMetadata" && isDeepStrictEqual(rec.arg, { [THREAD_KEY]: null });
    if (op === "agent.archive" || removal) {
      if (ex.route === "message" && own) return this.count(`I1 needs no read: ${removal ? "record removal" : "archive"}`);
      return this.violate("I1", `${at}: a ${ex.route} request ${removal ? "removes the record of" : "archives"} an agent it did not create`);
    }
    // The owner's push about the schedule this request created.
    if (op === "notifications.send") {
      if (ex.route === "schedule" && this.calls.some((c) => c.k < rec.k && c.who?.req === ex.n && c.op === "cli create")) return this.count("I1 needs no read: schedule push");
      return this.violate("I1", `${at}: a push for a ${ex.route} request that created no schedule`);
    }
    const kind: WriteKind =
      op === "agent.create"
        ? "create-agent"
        : op === "agent.send"
          ? "send"
          : op === "cli create"
            ? "create-schedule"
            : op === "cli delete"
              ? "delete-schedule"
              : ex.route === "reply"
                ? "count-reply"
                : "write-record";
    this.decided(rec, at, kind, ex);
  }

  /** The reads `kind` rests on (GLOSSARY "Write", "Sender", the route's rules), by agent ID where it is an agent. */
  private needs(kind: WriteKind, rec: CallRec, ex: Exchange | undefined): Need[] {
    if (ex === undefined) return [{ what: "settings" }];
    const sender: Need = { what: "sender", id: ex.sender };
    switch (kind) {
      case "write-record":
      case "send":
        return [sender, { what: "recipient", id: rec.id ?? "" }, { what: "settings" }];
      case "count-reply": {
        const own = this.threads.get(ex.sender);
        return own === undefined ? [sender, { what: "settings" }] : [sender, { what: "original", id: own.fromAgent }, { what: "settings" }];
      }
      default:
        return [sender, { what: "settings" }];
    }
  }

  /**
   * I1 for a write that needs reads: the last read of each kind it needs answered and allows it, and
   * nothing but those reads lies between the first of them and the write.
   */
  private decided(rec: CallRec, at: string, kind: WriteKind, ex: Exchange | undefined): void {
    const needs = this.needs(kind, rec, ex);
    const matches = (c: CallRec, need: Need) => (need.what === "settings" ? c.op === "settings.read" : c.op === "agent.refresh" && c.id === need.id);
    const name = (need: Need) => (need.what === "settings" ? "settings" : `${need.what} ${need.id}`);
    const flow = this.calls.filter((c) => c.k < rec.k && (ex === undefined ? c.who === rec.who : c.who?.req === ex.n));
    const reads: Array<{ need: Need; read: CallRec }> = [];
    for (const need of needs) {
      const read = flow.findLast((c) => matches(c, need));
      if (!read || !read.answered || read.fails) {
        return this.violate("I1", `${at}: no answered read of the ${name(need)} before it in the same flow`);
      }
      reads.push({ need, read });
    }
    const first = reads.reduce((a, b) => (b.read.k < a.read.k ? b : a));
    const between = flow.find((c) => c.k > first.read.k && !needs.some((need) => matches(c, need)));
    if (between) {
      return this.violate("I1", `${at}: ${between.op}${between.id ? ` ${between.id}` : ""} lies between the read of the ${name(first.need)} and the write`);
    }
    for (const { need, read } of reads) {
      const why = need.what === "settings" ? this.settingsAllow(read, kind, rec, ex) : this.agentAllows(need, read.seen!, ex!);
      if (why !== null) return this.violate(why.inv, `${at}: ${why.message}`);
    }
    this.count(`I1 checked ${kind}`);
  }

  /** Null when the agent as `seen` allows the write, else why not. */
  private agentAllows(need: Exclude<Need, { what: "settings" }>, seen: AgentSeen, ex: Exchange): Violation | null {
    const shows = `the read of ${need.what} ${need.id} shows it ${seen.state}${seen.state === "open" ? ` in ${projectById(seen.project) ?? "no project"}` : ""}`;
    if (need.what === "sender") return seen.state === "open" && seen.project === ex.senderProject ? null : { inv: "I1", message: shows };
    // The project the recipient must be placed in: a message's target, or the project a reply's thread came from.
    const thread = ex.route === "message" ? this.threads.get(need.id) : this.threads.get(ex.sender);
    // Without a thread, the settings check names what is wrong (I2).
    if (thread === undefined) return null;
    const project = ex.route === "message" ? thread.toProject : thread.fromProject;
    if (seen.state === "open" && seen.project === project) return null;
    // A reply is counted while the chat that sent the message is archived or gone; only an open chat elsewhere refuses.
    if (need.what === "original" && seen.state !== "open") return null;
    return { inv: "I1", message: `${shows}, not open in ${projectById(project)}` };
  }

  /** Null when the settings read `read` allows the write, else why not. */
  private settingsAllow(read: CallRec, kind: WriteKind, rec: CallRec, ex: Exchange | undefined): Violation | null {
    if (read.version === null) return { inv: "I1", message: "the settings read answered with no document" };
    // The owner's own delete needs no rule.
    if (ex === undefined || kind === "owner-delete") return null;
    const why = this.allows(this.versions[read.version]!, kind, rec, ex);
    return why === null ? null : { inv: why.inv, message: `under settings v${read.version}: ${why.message}` };
  }

  /** Null when `doc` allows the write, else why not. */
  private allows(doc: Doc, kind: Exclude<WriteKind, "owner-delete">, rec: CallRec, ex: Exchange): Violation | null {
    const no = (message: string, inv: Violation["inv"] = "I1"): Violation => ({ inv, message });
    if (ex.senderProject === null) return no("the sender has no project");
    if (kind === "create-agent") {
      const options = rec.arg as { cwd: string; config: { provider: string; modeId: string } };
      const target = PROJECT_KEYS.find((k) => PROJECTS[k].root === options.cwd);
      if (ex.route !== "message" || target === undefined) return no(`an agent created for a ${ex.route} request in ${options.cwd}`);
      const rule = ruleFor(doc, ex.senderProject, PROJECTS[target].id);
      if (rule === null) return no(`no rule allows ${projectById(ex.senderProject)} → ${target}`);
      if (options.config.provider !== `${rule.provider}/${rule.model}` || options.config.modeId !== rule.mode) {
        return no(`created with ${options.config.provider} ${options.config.modeId}, the rule says ${rule.provider}/${rule.model} ${rule.mode}`);
      }
      return null;
    }
    if (kind === "write-record" || (kind === "send" && ex.route === "message")) {
      // The record, then the framing text, onto the agent this message request created.
      const target = rec.id ?? "";
      const thread = this.threads.get(target);
      if (thread === undefined || thread.creator !== ex.n) return no(`request #${ex.n} writes to ${target}, which it did not create`, "I2");
      const rule = ruleFor(doc, thread.fromProject, thread.toProject);
      if (rule === null) return no("the pair is no longer allowed");
      if (`${rule.provider}/${rule.model}` !== thread.provider || rule.mode !== thread.modeId) return no("the rule the agent was created under changed");
      return null;
    }
    if (kind === "send" || kind === "count-reply") {
      // A reply: only from a thread's holder, counted on its record, into the chat that sent the message, at most 5.
      const target = rec.id ?? "";
      const own = this.threads.get(ex.sender);
      if (ex.route !== "reply" || own === undefined) return no(`a write to ${target} for a ${ex.route} request from ${ex.sender}, which holds no thread`, "I2");
      if (kind === "count-reply" && target !== ex.sender) return no(`a reply's count is written on ${target}, not on its holder ${ex.sender}`, "I2");
      if (kind === "send") {
        if (own.fromAgent !== target) return no(`a reply on ${ex.sender}'s thread goes to ${target}, not to ${own.fromAgent}`, "I2");
        own.replies++;
        if (own.replies > 5) return no(`thread ${ex.sender} takes reply number ${own.replies}`, "I2");
      }
      if (ruleFor(doc, own.fromProject, own.toProject) === null) return no("the pair of the thread is no longer allowed");
      return null;
    }
    const project = projectById(ex.senderProject)!;
    if (kind === "delete-schedule") {
      if (ex.route !== "delete") return no(`a schedule deleted for a ${ex.route} request`);
      return stage3(doc, ex.senderProject) === null ? no(`stage 3 is off for ${project}`) : null;
    }
    const argv = rec.arg as string[];
    const value = (flag: string) => argv[argv.indexOf(flag) + 1];
    if (ex.route !== "schedule") return no(`a schedule created for a ${ex.route} request`);
    if (value("--cwd") !== PROJECTS[project].root) return no(`a schedule of ${project} created in ${value("--cwd")}`);
    const rules = stage3(doc, ex.senderProject);
    if (rules === null) return no(`stage 3 is off for ${project}`);
    if (!rules.allowed.some((p) => p.provider === value("--provider") && p.mode === value("--mode"))) return no(`${value("--provider")} is not approved`);
    const seconds = Number(/^(\d+)s$/.exec(value("--expires-in") ?? "")?.[1]);
    if (!(seconds * 1000 <= rules.maxExpiryDays * DAY)) return no(`expiry ${value("--expires-in")} is over ${rules.maxExpiryDays} days`);
    const cron = Object.values(CRONS).find((c) => c.cron === value("--cron"));
    if (cron === undefined || cron.minutes < rules.minIntervalMinutes) return no(`cron ${value("--cron")} runs closer than ${rules.minIntervalMinutes} minutes`);
    const live = this.cli.schedules.filter(
      (s) => s.cwd === PROJECTS[project].root && s.status === "active" && (s.expiresAt === null || Date.parse(s.expiresAt) > this.clock),
    ).length;
    if (live >= rules.cap) return no(`${project} has ${live} agent schedules in Paseo, the cap is ${rules.cap}`, "I3");
    return null;
  }

  // ---- I4, I5, I6: checked after every step ----

  private checkStep(): void {
    if (this.host.violations.length > this.seen.violations) {
      for (const v of this.host.violations.slice(this.seen.violations)) this.violate("I5", `${v.why}: ${v.id}`);
      this.seen.violations = this.host.violations.length;
    }
    for (const ex of this.exchanges) {
      if (!ex.settled || ex.checked) continue;
      ex.checked = true;
      ex.settledAt = this.clock;
      this.count(ex.status === null ? `no answer` : `${ex.route} ${ex.status}`);
      if (ex.status !== null && ex.route !== "probe") this.checkAnswer(ex);
    }
    this.checkSecrets();
  }

  private checkAnswer(ex: Exchange): void {
    const at = `request #${ex.n} (${ex.route}, ${ex.bodyKind} body)`;
    switch (ex.status) {
      case 200:
      case 202:
        return;
      case 404:
        if (ex.reply !== this.notFoundBody) this.violate("I4", `${at}: a 404 body differs from the identity refusal's`);
        return;
      case 400:
        if (ex.bodyKind !== "bad") this.violate("I4", `${at}: 400 for a well-formed body`);
        return;
      case 413:
        if (ex.bodyKind !== "huge" && !(ex.bodyKind === "big" && (ex.route === "message" || ex.route === "reply"))) {
          this.violate("I4", `${at}: 413 for a body within its size`);
        }
        return;
      case 429: {
        const rate = this.rateReach(ex);
        if (rate.reached) return;
        if (ex.route !== "schedule" || ex.senderProject === null) {
          this.violate("I4", `${at}: 429 with neither a cap nor the rate limit reached (${rate.sent} sent within the hour, limit ${rate.limit})`);
          return;
        }
        const project = ex.senderProject;
        const caps = this.versions.slice(ex.sentVersion).map((d) => d.agentSchedules[project]?.cap ?? 0);
        // GLOSSARY "Cap": the project's schedules Paseo lists and has not completed, and its creates
        // with an unclear outcome for two CLI time limits after they failed. Counted generously: every
        // create of the project that did not plainly succeed, for three time limits after it began.
        const root = PROJECTS[projectById(project)!].root;
        const counted = this.cli.schedules.filter((s) => s.cwd === root && s.status !== "completed").length;
        const unclear = this.cli.calls.filter(
          (c) =>
            c.argv[1] === "create" &&
            c.argv[c.argv.indexOf("--cwd") + 1] === root &&
            (c.answer !== "paseo" || c.killed || !c.done) &&
            Date.parse(c.startedAt) + 3 * c.timeoutMs > this.clock,
        ).length;
        if (counted + unclear < Math.min(...caps)) {
          this.violate(
            "I4",
            `${at}: 429 with ${counted} in Paseo and ${unclear} unclear, cap ${Math.min(...caps)}; ${rate.sent} sent within the hour, limit ${rate.limit}`,
          );
        }
        return;
      }
      default:
        this.violate("I4", `${at}: answered ${ex.status}`);
    }
  }

  /**
   * Whether the rate limit can have refused `ex` (GLOSSARY "Rate limit": more than `rateLimitPerHour`
   * requests of the sending project within an hour). Counted generously: every request of the project
   * sent so far that had not settled an hour before `ex` was sent, against the lowest limit of the
   * settings saved since `ex` was sent.
   */
  private rateReach(ex: Exchange): { reached: boolean; sent: number; limit: number } {
    const limit = Math.min(...this.versions.slice(ex.sentVersion).map((d) => d.rateLimitPerHour));
    if (ex.senderProject === null) return { reached: false, sent: 0, limit };
    const sent = this.exchanges.filter(
      (o) => o.route !== "probe" && o.senderProject === ex.senderProject && (o.settledAt ?? Infinity) > ex.sentAt - RATE_WINDOW_MS,
    ).length;
    return { reached: sent > limit, sent, limit };
  }

  private checkSecrets(): void {
    if (!existsSync(join(dataDir(this.host), "secret"))) return;
    const secrets = secretsOf(this.host, [TOKEN], this.exchanges);
    const logs = this.host.logs.slice(this.seen.logs);
    this.seen.logs = this.host.logs.length;
    const replies = this.exchanges.filter((e) => e.settled && e.reply !== null).map((e) => e.reply!);
    const text = [...logs, ...replies].join("\n");
    for (const { kind, value } of secrets) {
      if (text.includes(value)) this.violate("I6", `a ${kind} reached the log or a response body`);
    }
  }

  // ---- I7: at the end of a run ----

  private checkThreads(): void {
    const secret = Buffer.from(stored(this.host).secret, "hex");
    for (const [id, thread] of this.threads) {
      const agent: FakeAgent | undefined = this.host.agents.get(id);
      if (!agent) {
        this.violate("I7", `message agent ${id} is unknown to Paseo`);
        continue;
      }
      if (agent.archivedAt) continue;
      // Narrowed: the plugin stopped while the message was under way, and its Paseo API was disposed
      // before it could write the record or archive the agent.
      if (this.exchanges.find((e) => e.n === thread.creator)?.cut) {
        this.count("I7 excused: message cut by a stop");
        this.note(`(message agent ${id} is open: its message was cut by a stop)`);
        continue;
      }
      // Narrowed: Paseo refused the archive, and the log says so.
      if (this.host.logs.some((line) => line.includes(`agent ${id} `) && line.includes("could not be archived"))) {
        this.count("I7 excused: archive failed");
        this.note(`(message agent ${id} is open: Paseo refused its archive)`);
        continue;
      }
      const ws = agent.workspaceId ? this.host.workspaces.get(agent.workspaceId) : undefined;
      const record = agent.metadata["switchboard/thread"] as Record<string, unknown> | undefined;
      const placed = ws?.projectId === thread.toProject;
      const valid =
        record !== undefined &&
        record.fromAgent === thread.fromAgent &&
        record.fromProject === thread.fromProject &&
        record.toProject === thread.toProject &&
        record.mac ===
          createHmac("sha256", secret)
            .update(JSON.stringify([record.v, id, record.fromAgent, record.fromProject, record.toProject, record.created, record.replies]))
            .digest("hex");
      if (!placed || !valid) {
        this.violate("I7", `message agent ${id} is open, ${placed ? "placed in its target project" : "not placed in its target project"}, ${record === undefined ? "without a thread record" : valid ? "with a valid record" : "with a record that does not verify"}`);
      }
    }
  }

  // ---- helpers ----

  /** Resolves once nothing outside the scheduler is under way: no request on the wire, no server opening or closing. */
  private async quiet(): Promise<void> {
    let last = "";
    let stable = 0;
    for (let i = 0; i < 200_000; i++) {
      await new Promise((resolve) => setImmediate(resolve));
      const moving = this.netBusy > 0 || this.exchanges.some((e) => !e.settled && (!e.arrived || e.ended || e.closing));
      const now = `${this.calls.length}|${this.host.logs.length}|${this.s.count()}|${this.exchanges.filter((e) => e.settled).length}|${this.pending.size}`;
      if (moving || now !== last) {
        last = now;
        stable = 0;
        continue;
      }
      if (++stable < 3) continue;
      // Answers that reach the client in one step arrive in any order; the story has them by number.
      for (const { line } of this.answers.splice(0).sort((a, b) => a.n - b.n)) this.note(line);
      return;
    }
    throw new Error(`the model did not go quiet:\n${this.story.join("\n")}`);
  }

  private violate(inv: Violation["inv"], message: string): void {
    this.violations.push({ inv, message });
    this.note(`!! ${inv}: ${message}`);
  }

  private count(outcome: string): void {
    this.outcomes.set(outcome, (this.outcomes.get(outcome) ?? 0) + 1);
  }

  note(line: string): void {
    this.story.push(line);
  }
}

/**
 * Runs `events` against a fresh plugin, with every event start and every answer decided by the
 * scheduler, until everything has settled; then I7 and a stop.
 */
export async function runModel(s: fc.Scheduler, events: ModelEvent[], faults: Faults): Promise<World> {
  const world = new World(s, faults);
  try {
    await world.begin();
    if (world.violations.length === 0) {
      const sequence = s.scheduleSequence(
        events.map((e, i) => ({ label: `event ${i + 1}: ${describeEvent(e)}`, builder: async () => world.run(e, i) })),
      );
      await world.drive(() => sequence.done || sequence.faulty);
      await world.finish();
    }
  } finally {
    world.countReasons();
    await world.dispose();
  }
  return world;
}
