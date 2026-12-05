// Helpers shared by the stage-2 tests: start the plugin on a fake host with its data under the
// host's temporary PASEO_HOME, talk to the listener over real HTTP on 127.0.0.1, and check that no
// secret reaches the log.
import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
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
  void host.setSettings(settings);
  const cleanup = createPlugin(host.server, { now: () => new Date(NOW), env: { PASEO_HOME: host.dir }, ...deps });
  let stopped: Promise<void> | null = null;
  const stop = () => (stopped ??= Promise.resolve(cleanup()));
  // After hooks run in order: stop first, so its log lines are still captured.
  t.after(stop);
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

/** Waits until `check` holds, or fails the test after `ms`. */
export async function waitFor(check: () => boolean | Promise<boolean>, what: string, ms = 3000): Promise<void> {
  const until = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > until) assert.fail(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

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
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { host: "127.0.0.1", port, method: options.method ?? "POST", path: options.path ?? "/message", headers: options.headers, agent: false },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8"), headers: res.headers }));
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

/** Adds a chat agent in a workspace of the given project. */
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

/** Fails when any log line or the given bodies contain one of the secrets. */
export function assertNoSecrets(host: Host, secrets: string[], bodies: string[] = []): void {
  const text = [...host.logs, ...bodies].join("\n");
  for (const secret of secrets) {
    if (secret.length > 0) assert.ok(!text.includes(secret), "a secret reached the log or a response body");
  }
}
