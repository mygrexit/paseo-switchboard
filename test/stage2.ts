// Helpers shared by the stage-2 tests: start the plugin on a fake host with its data under the
// host's temporary PASEO_HOME, talk to the listener over real HTTP on 127.0.0.1, and check that no
// secret reaches the log. Every test that starts the plugin through `start` ends with a sweep: no
// badge, secret, service token or message text in its console output or in any response body, and
// every 404 body equal to every other.
import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { createServer, type AddressInfo } from "node:net";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { createPlugin, type PluginDeps } from "../server/plugin";
import { createHost, type FakeAgent, type Host } from "./harness";

export const NOW = "2026-12-05T10:00:00.000Z";
export const TOKEN = "service-token-0123456789abcdef";
export const BADGE_VARIABLE = "SWITCHBOARD_BADGE";

/** The plugin's private folder for a host: `$PASEO_HOME/plugin-data/switchboard`. */
export const dataDir = (host: Host) => join(host.dir, "plugin-data", "switchboard");

export interface Started {
  host: Host;
  /** Stops the plugin as Paseo does on unload or reload; safe to call twice. */
  stop(): Promise<void>;
}

/** Starts the plugin; the host's temporary folder is PASEO_HOME. The plugin stops after the test. */
export function start(t: TestContext, settings: unknown = {}, deps: PluginDeps = {}, host: Host = createHost()): Started {
  const from = traffic.length;
  const tokens = recordTokens(host);
  void host.setSettings(settings);
  const cleanup = createPlugin(host.server, { now: () => new Date(NOW), env: { PASEO_HOME: host.dir }, ...deps });
  let stopped: Promise<void> | null = null;
  const stop = () => (stopped ??= Promise.resolve(cleanup()));
  // After hooks run in order: stop first, so its log lines are still captured, then the sweep
  // while the private folder still exists.
  t.after(stop);
  t.after(() => sweep(host, tokens, traffic.slice(from)));
  t.after(() => host.restoreConsole());
  t.after(() => rmSync(host.dir, { recursive: true, force: true }));
  return { host, stop };
}

/** A port that was free a moment ago. */
export async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

/**
 * Applies `settings` and returns them as applied, with `listenPort` moved to another free port while
 * the plugin's bind fails with EADDRINUSE. Another test process can take a port between `freePort()`
 * and the plugin's bind (two test runs at once got the same port from the system, #123); this test's
 * requests would then reach that process's listener and get its 404.
 */
export async function listenOnFreePort<S extends { listenPort: number }>(host: Host, settings: S): Promise<S> {
  for (let tries = 1; ; tries++) {
    await host.setSettings(settings);
    const status = (await host.rpc("switchboard.listener.status", {})) as { state: string; reason?: string; code?: string | null };
    if (status.state !== "not-listening" || status.reason !== "bind-failed" || status.code !== "EADDRINUSE") return settings;
    assert.ok(tries < 5, `port ${settings.listenPort} in use; no free port after ${tries} tries`);
    settings = { ...settings, listenPort: await freePort() };
  }
}

/** Waits until `check` holds, or fails the test after `ms`. */
export async function waitFor(check: () => boolean | Promise<boolean>, what: string, ms = 3000): Promise<void> {
  const until = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > until) assert.fail(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** One request `send` made and its reply's status and body; the sweep reads them. */
export interface Exchange {
  headers: Record<string, string>;
  body: string | undefined;
  status: number | null;
  reply: string | null;
}

/** Every exchange of this test process, in order. Tests in one file run one after another. */
const traffic: Exchange[] = [];

/**
 * Shorter values are not swept: they could match fixed words of the log (a presented token such as
 * "wrong"). Message texts are swept from 5 characters ("hello").
 */
const SWEEP_MIN = { text: 5, credential: 8 };

/** Remembers every service token the test hands to the plugin through the token RPC. */
function recordTokens(host: Host): string[] {
  const tokens: string[] = [];
  const rpc = host.rpc;
  host.rpc = (name, input) => {
    const token = (input as { token?: unknown } | null)?.token;
    if (typeof token === "string") tokens.push(token);
    return rpc(name, input);
  };
  return tokens;
}

/**
 * What must never leave the process: the secret, the badge of every agent the host knows or a
 * request named, every badge and bearer token a request presented, every service token set, and
 * the text of every message sent.
 */
export function secretsOf(host: Host, tokens: string[], exchanges: Exchange[]): Array<{ kind: string; value: string }> {
  const found: Array<{ kind: string; value: string }> = [];
  const credential = (kind: string, value: string | undefined) => {
    if (value !== undefined && value.trim().length >= SWEEP_MIN.credential) found.push({ kind, value });
  };
  for (const token of [TOKEN, ...tokens]) credential("service token", token);
  const agentIds = new Set(host.agents.keys());
  for (const { headers, body } of exchanges) {
    if (headers["x-switchboard-agent"] !== undefined) agentIds.add(headers["x-switchboard-agent"]);
    credential("presented badge", headers["x-switchboard-badge"]);
    const authorization = headers.authorization;
    credential("presented token", /^\S+ +(.*)$/.exec(authorization ?? "")?.[1] ?? authorization);
    for (const [kind, text] of textsOf(body)) {
      if (text.trim().length >= SWEEP_MIN.text) found.push({ kind, value: text });
    }
  }
  // Without a private folder there is no secret and no badge.
  if (existsSync(join(dataDir(host), "secret")) && existsSync(join(dataDir(host), "installation-id"))) {
    credential("secret", stored(host).secret);
    for (const id of agentIds) credential(`badge of ${id}`, badgeOf(host, id));
  }
  return found;
}

/** The message text and the schedule prompt of a JSON request body, where present. */
function textsOf(body: string | undefined): Array<[string, string]> {
  let fields: { text?: unknown; prompt?: unknown } | null;
  try {
    fields = JSON.parse(body ?? "") as { text?: unknown; prompt?: unknown } | null;
  } catch {
    return [];
  }
  const found: Array<[string, string]> = [];
  if (typeof fields?.text === "string") found.push(["message text", fields.text]);
  if (typeof fields?.prompt === "string") found.push(["schedule prompt", fields.prompt]);
  return found;
}

/** The end-of-test sweep over console output and response bodies. */
function sweep(host: Host, tokens: string[], exchanges: Exchange[]): void {
  const replies = exchanges.map((e) => e.reply ?? "");
  const text = [...host.logs, ...replies].join("\n");
  for (const { kind, value } of secretsOf(host, tokens, exchanges)) {
    assert.ok(!text.includes(value), `a ${kind} reached the log or a response body`);
  }
  // Paseo never got a send other than through its queue for non-agent senders.
  assert.deepEqual(host.violations, [], "a send could interrupt a turn, clear a permission or unarchive");
  // Every 404 of every test in this process has the same body, whatever its reason.
  for (const { status, reply } of exchanges) {
    if (status !== 404 || reply === null) continue;
    notFoundBody ??= reply;
    assert.equal(reply, notFoundBody, "two 404 answers differ");
  }
}

/** The body of the first 404 this process saw. */
let notFoundBody: string | null = null;

export interface Reply {
  status: number;
  body: string;
  headers: Record<string, string | string[] | undefined>;
}

/** One real HTTP request to 127.0.0.1:port. Rejects when the connection fails. */
export function send(
  port: number,
  options: { method?: string; path?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<Reply> {
  const exchange: Exchange = { headers: { ...options.headers }, body: options.body, status: null, reply: null };
  traffic.push(exchange);
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { host: "127.0.0.1", port, method: options.method ?? "POST", path: options.path ?? "/message", headers: options.headers, agent: false },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          exchange.status = res.statusCode ?? 0;
          exchange.reply = Buffer.concat(chunks).toString("utf8");
          resolve({ status: res.statusCode ?? 0, body: exchange.reply, headers: res.headers });
        });
        res.on("error", reject);
      },
    );
    req.on("error", reject);
    req.end(options.body);
  });
}

/** Whether something accepts connections on 127.0.0.1:port. */
export async function listening(port: number): Promise<boolean> {
  try {
    await send(port, { method: "GET", path: "/" });
    return true;
  } catch {
    return false;
  }
}

/** The secret and installation ID as stored in the private folder. */
export function stored(host: Host): { secret: string; installationId: string } {
  return {
    secret: readFileSync(join(dataDir(host), "secret"), "utf8"),
    installationId: readFileSync(join(dataDir(host), "installation-id"), "utf8"),
  };
}

/** The spec's badge: HMAC-SHA256(secret, installationId + ":" + agentId), hex. */
export function badgeOf(host: Host, agentId: string): string {
  const { secret, installationId } = stored(host);
  return createHmac("sha256", Buffer.from(secret, "hex")).update(`${installationId}:${agentId}`).digest("hex");
}

export const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

/** An `agent.open.before` request as Paseo 0.18.2 sends it. */
export function openRequest(agentId: string, over: Record<string, unknown> = {}): Record<string, any> {
  return {
    agentId,
    workspaceId: `ws-${agentId}`,
    provider: "claude",
    cwd: "/projects/alpha",
    reason: "create",
    purpose: "interactive",
    title: null,
    background: false,
    labels: {},
    metadata: {},
    tools: [],
    env: { PATH: "/usr/bin" },
    mcpServers: [],
    ...over,
  };
}

/** Adds an agent in a workspace of the given project. */
export function addAgent(
  host: Host,
  id: string,
  project: { id: string; name: string } | null = { id: "prj_aaaaaaaaaaaaaaaa", name: "Alpha" },
  over: Partial<FakeAgent> = {},
): FakeAgent {
  let workspaceId: string | undefined;
  if (project) {
    workspaceId = `ws-${id}`;
    host.workspaces.set(workspaceId, { id: workspaceId, projectId: project.id, projectName: project.name, cwd: `/projects/${project.name}`, archivedAt: null });
  }
  const agent: FakeAgent = {
    id,
    workspaceId,
    cwd: "/projects/alpha",
    provider: "claude",
    title: null,
    labels: {},
    metadata: {},
    archivedAt: null,
    pendingPermissions: [],
    background: false,
    timeline: [],
    ...over,
  };
  host.agents.set(id, agent);
  return agent;
}

/** Runs `change` once Paseo created an agent, before the create call answers. */
export function duringCreate(host: Host, change: () => void): void {
  const create = host.paseo.agents.create;
  host.paseo.agents.create = async (options: unknown) => {
    const made = await create(options);
    change();
    return made;
  };
}

/** Fails when any log line or the given bodies contain one of the secrets. */
export function assertNoSecrets(host: Host, secrets: string[], bodies: string[] = []): void {
  const text = [...host.logs, ...bodies].join("\n");
  for (const secret of secrets) {
    if (secret.length > 0) assert.ok(!text.includes(secret), "a secret reached the log or a response body");
  }
}
