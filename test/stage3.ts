// Helpers shared by the stage-3 tests: stage 2 on and listening, two projects with one agent each,
// the fake `paseo` first on the plugin's PATH, and requests to the three schedule endpoints.
import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import type { PluginDeps } from "../server/plugin";
import { installFakePaseo, type CliCall, type FakePaseo } from "./fake-paseo";
import { createHost, type FakeProject, type Host } from "./harness";
import { addRun } from "./runs";
import { NOW, TOKEN, addAgent, badgeOf, freePort, listenOnFreePort, send, start } from "./stage2";

export const ALPHA: FakeProject = { projectId: "prj_aaaaaaaaaaaaaaaa", name: "Alpha", rootPath: "/projects/alpha" };
export const BETA: FakeProject = { projectId: "prj_bbbbbbbbbbbbbbbb", name: "Beta", rootPath: "/projects/beta" };

export const MINUTE = 60_000;
export const DAY = 24 * 60 * MINUTE;

export const PROMPT = "Check the build and report what changed.";
/** A request the default rules accept. */
export const VALID = {
  prompt: PROMPT,
  cron: "0 9 * * *",
  expiresIn: "7d",
  provider: "claude/sonnet",
  mode: "default",
  name: "Daily build check",
};
/** Stage 3 on for Alpha with the spec's defaults and one approved provider and mode. */
export const ALPHA_ON = { [ALPHA.projectId]: { enabled: true, allowed: [{ provider: "claude/sonnet", mode: "default" }] } };
/** Stage 3 on for Beta as for Alpha. */
export const BETA_ON = { [BETA.projectId]: { enabled: true, allowed: [{ provider: "claude/sonnet", mode: "default" }] } };

/** A clock the test moves by hand. */
export function clock(start = NOW) {
  let ms = Date.parse(start);
  return {
    now: () => new Date(ms),
    advance(by: number) {
      ms += by;
    },
  };
}

/**
 * Stage 2 on and listening, a token set, agent-1 in Alpha and agent-2 in Beta, the fake `paseo` first
 * on the plugin's PATH and an agent ID in the plugin's environment, as when the daemon was started
 * from an agent. The rate limit is raised unless the test sets it.
 */
export async function ready(t: TestContext, over: Record<string, unknown> = {}, deps: PluginDeps = {}, host: Host = createHost()) {
  const time = clock();
  const cli = installFakePaseo(host.dir);
  const first = {
    stage2Enabled: true,
    listenAddress: "127.0.0.1",
    listenPort: await freePort(),
    rateLimitPerHour: 100,
    agentSchedules: ALPHA_ON,
    ...over,
  };
  const env = { PASEO_HOME: host.dir, PATH: cli.path, PASEO_AGENT_ID: "agent-daemon", LANG: "C.UTF-8" };
  const started = start(t, first, { now: time.now, env, ...deps }, host);
  const settings = await listenOnFreePort(host, first);
  const port = settings.listenPort;
  await host.rpc("switchboard.token.set", { token: TOKEN });
  for (const project of [ALPHA, BETA]) host.projects.set(project.projectId, project);
  addAgent(host, "agent-1", { id: ALPHA.projectId, name: ALPHA.name });
  addAgent(host, "agent-2", { id: BETA.projectId, name: BETA.name });
  const headers = (agentId: string): Record<string, string> => ({
    "content-type": "application/json",
    authorization: `Bearer ${TOKEN}`,
    "x-switchboard-agent": agentId,
    "x-switchboard-badge": badgeOf(host, agentId),
  });
  /** POST /schedules as `agentId` (agent-1 in Alpha by default). */
  const create = (body: unknown = VALID, agentId = "agent-1") =>
    send(port, { path: "/schedules", headers: headers(agentId), body: typeof body === "string" ? body : JSON.stringify(body) });
  /** GET /schedules as `agentId`, without a body. */
  const list = (agentId = "agent-1") => send(port, { method: "GET", path: "/schedules", headers: headers(agentId) });
  /** DELETE /schedules/<id> as `agentId`, without a body. */
  const remove = (id: string, agentId = "agent-1") => send(port, { method: "DELETE", path: `/schedules/${id}`, headers: headers(agentId) });
  /** Replaces the whole settings document, keeping the listener where it is. */
  const settle = (next: Record<string, unknown>) => host.setSettings({ ...settings, ...next });
  return { ...started, port, time, cli, env, headers, create, list, remove, settle };
}

/** The `schedule <sub>` calls the fake `paseo` saw. */
export const callsOf = (cli: FakePaseo, sub: "create" | "ls" | "delete") =>
  cli.calls().filter((c) => c.argv[0] === "schedule" && c.argv[1] === sub);

/** The `schedule create` calls the fake `paseo` saw. */
export const creates = (cli: FakePaseo) => callsOf(cli, "create");

/** The `--name` a `schedule create` call passed. */
export const nameIn = (argv: readonly string[]): string => argv[argv.indexOf("--name") + 1]!;

/** A mark's form (GLOSSARY "Mark"): the project ID, a random value, the expiry in ms and the signature, after " #". */
export const MARK_FORM = / #([0-9a-z_]+)\.([0-9a-f]{16})\.([0-9]+)\.([0-9a-f]{16})$/;

/**
 * The mark of a `schedule create` call, at the end of its `--name` after " #": project ID, random
 * value, expiry and signature. Fails when the name carries none.
 */
export function markIn(argv: readonly string[]): string {
  const mark = MARK_FORM.exec(nameIn(argv))?.[0]?.slice(2);
  assert.ok(mark !== undefined, `the name ${JSON.stringify(nameIn(argv))} ends in a mark`);
  return mark;
}

/** A `schedule create` call's arguments with the mark taken off its name, to compare with the spec's. */
export function unmarked(argv: readonly string[]): string[] {
  const mark = markIn(argv);
  return argv.map((arg, i) => (i === argv.indexOf("--name") + 1 ? arg.slice(0, -` #${mark}`.length) : arg));
}

/** The 404 body every identity refusal gets, to compare refusals with. */
export function identityRefusal(port: number) {
  return send(port, { path: "/schedules", headers: { authorization: "Bearer wrong-token" }, body: "{}" });
}

/** The CLI calls a refusal must not have made: every call, the default. */
export const ANY_CALL = (_call: CliCall) => true;
/** Every call but `ls`: for a refusal decided after the decision read Paseo's list (no create, no delete). */
export const ANY_BUT_LS = (call: CliCall) => call.argv[1] !== "ls";

/**
 * Asserts a refusal with `status` and none of the CLI calls `barred` selects; a 404 must have the
 * identity refusal's body.
 */
export async function refusedWithoutCli(
  cli: FakePaseo,
  answer: { status: number; body: string },
  status: number,
  what: string,
  port?: number,
  barred: (call: CliCall) => boolean = ANY_CALL,
) {
  assert.equal(answer.status, status, what);
  if (status === 404 && port !== undefined) assert.equal(answer.body, (await identityRefusal(port)).body, what);
  assert.deepEqual(cli.calls().filter(barred), [], `${what}: no CLI call${barred === ANY_CALL ? "" : " but ls"}`);
}

/** Alpha's rules with some values changed. */
export const alphaWith = (over: Record<string, unknown>) => ({ [ALPHA.projectId]: { ...ALPHA_ON[ALPHA.projectId], ...over } });

/**
 * A run of `scheduleId` placed in `project` (Paseo's `projectKey` is its project ID), as a run of an
 * agent schedule of that project is; `addRun` places its runs in another project.
 */
export function addRunIn(host: Host, project: FakeProject, options: Parameters<typeof addRun>[1] = {}) {
  const id = options.id ?? "run-1";
  host.workspaces.set(`ws-${id}`, { id: `ws-${id}`, projectId: project.projectId, projectName: project.name, cwd: project.rootPath, archivedAt: null });
  return addRun(host, options);
}

/** A run of `scheduleId` placed in Alpha's project, as a run of an agent schedule of Alpha is. */
export const addAlphaRun = (host: Host, options: Parameters<typeof addRun>[1] = {}) => addRunIn(host, ALPHA, options);
