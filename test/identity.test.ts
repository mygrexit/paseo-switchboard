// Identifying the sender: spec #1 "Stage 2: endpoint" checks 1, 3, 4 and 5, "Sender" and "Logging";
// ticket #4. The sender is the agent whose ID and badge passed, its project the project ID from its
// placement. Every refusal gets the same 404 body. Real HTTP requests to 127.0.0.1.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import {
  NOW,
  TOKEN,
  addAgent,
  assertNoSecrets,
  badgeOf,
  freePort,
  openRequest,
  send,
  start,
  stored,
  type Reply,
} from "./stage2";

const ALPHA = { id: "prj_aaaaaaaaaaaaaaaa", name: "Alpha" };
const BETA = { id: "prj_bbbbbbbbbbbbbbbb", name: "Beta" };

/** Stage 2 on and listening, a token set, the Paseo API handed over, agent-1 in Alpha. */
async function ready(t: TestContext, deps = {}) {
  const port = await freePort();
  const settings = { stage2Enabled: true, listenAddress: "127.0.0.1", listenPort: port };
  const { host, stop } = start(t, settings, deps);
  await host.setSettings(settings);
  await host.rpc("switchboard.token.set", { token: TOKEN });
  await host.open(openRequest("agent-1"));
  addAgent(host, "agent-1", ALPHA);
  addAgent(host, "agent-2", BETA);
  /** POST /message as an agent; every header can be replaced or left out (undefined). */
  const post = (headers: Record<string, string | undefined> = {}, body = JSON.stringify({ to: "Beta", text: "hello" })) => {
    const all: Record<string, string | undefined> = {
      "content-type": "application/json",
      authorization: `Bearer ${TOKEN}`,
      "x-switchboard-agent": "agent-1",
      "x-switchboard-badge": badgeOf(host, "agent-1"),
      ...headers,
    };
    const defined = Object.fromEntries(Object.entries(all).filter((e): e is [string, string] => e[1] !== undefined));
    return send(port, { headers: defined, body });
  };
  return { host, port, post, stop };
}

const identifiedLines = (host: { logs: string[] }) => host.logs.filter((line) => line.includes("request from agent"));

test("an identified request is logged with time, sender agent and project, and refused with 404", async (t) => {
  const { host, post } = await ready(t);
  const reply = await post();
  assert.equal(reply.status, 404);
  const lines = identifiedLines(host);
  assert.equal(lines.length, 1);
  assert.ok(lines[0]!.includes(NOW), "the time");
  assert.ok(lines[0]!.includes("agent-1"), "the sending agent");
  assert.ok(lines[0]!.includes(ALPHA.id), "the sending project's ID");
  assert.ok(lines[0]!.includes("404"), "the response code");
});

test("a `from` field in the body is ignored: the sender is the agent whose ID and badge passed", async (t) => {
  const { host, post } = await ready(t);
  await post({}, JSON.stringify({ from: "agent-2", fromProject: BETA.id, to: "Nowhere", text: "hello" }));
  const line = identifiedLines(host)[0] ?? "";
  assert.ok(line.includes("agent-1") && line.includes(ALPHA.id));
  assert.ok(!line.includes("agent-2") && !line.includes(BETA.id));
});

test("another agent's badge does not identify the agent named in the header", async (t) => {
  const { host, post } = await ready(t);
  const reply = await post({ "x-switchboard-agent": "agent-1", "x-switchboard-badge": badgeOf(host, "agent-2") });
  assert.equal(reply.status, 404);
  assert.deepEqual(identifiedLines(host), []);
});

test("the ID the badge was made for must be the agent's full ID, not a prefix Paseo would resolve", async (t) => {
  const { host, post } = await ready(t);
  const reply = await post({ "x-switchboard-agent": "agent-", "x-switchboard-badge": badgeOf(host, "agent-") });
  // agent- is a prefix of agent-1 and agent-2 in the fake host, so add a unique prefix too.
  addAgent(host, "zeta-123", ALPHA);
  const unique = await post({ "x-switchboard-agent": "zeta", "x-switchboard-badge": badgeOf(host, "zeta") });
  assert.equal(reply.status, 404);
  assert.equal(unique.status, 404);
  assert.deepEqual(identifiedLines(host), []);
});

test("the ID the badge was made for must be the agent's own ID, not another agent's title Paseo would resolve", async (t) => {
  const { host, post } = await ready(t);
  addAgent(host, "agent-7", ALPHA, { title: "Night shift" });
  const reply = await post({ "x-switchboard-agent": "Night shift", "x-switchboard-badge": badgeOf(host, "Night shift") });
  assert.equal(reply.status, 404);
  assert.ok(host.ops("agent.refresh").some((c) => c.id === "Night shift"), "the badge passed and Paseo was asked");
  assert.deepEqual(identifiedLines(host), []);
});

test("every refusal gets the same 404 body as an identified request", async (t) => {
  const { host, port, post } = await ready(t);
  addAgent(host, "archived-1", ALPHA, { archivedAt: "2026-12-04T09:00:00.000Z" });
  addAgent(host, "homeless-1", null);
  const otherSecret = randomBytes(32);
  const foreignBadge = createHmac("sha256", otherSecret).update(JSON.stringify(["badge", "agent-1"])).digest("hex");
  const identified = await post();
  const refusals: Record<string, Reply> = {
    "no service token": await post({ authorization: undefined }),
    "a wrong service token": await post({ authorization: "Bearer not-the-token" }),
    "the token under another scheme": await post({ authorization: `Basic ${TOKEN}` }),
    "the token without a scheme": await post({ authorization: TOKEN }),
    "no badge": await post({ "x-switchboard-badge": undefined }),
    "a badge from another secret": await post({ "x-switchboard-badge": foreignBadge }),
    "a short badge": await post({ "x-switchboard-badge": "abc" }),
    "a long badge": await post({ "x-switchboard-badge": "f".repeat(4000) }),
    "a badge in upper case": await post({ "x-switchboard-badge": badgeOf(host, "agent-1").toUpperCase() }),
    "no agent ID": await post({ "x-switchboard-agent": undefined }),
    "an unknown agent": await post({ "x-switchboard-agent": "ghost-1", "x-switchboard-badge": badgeOf(host, "ghost-1") }),
    "an archived agent": await post({ "x-switchboard-agent": "archived-1", "x-switchboard-badge": badgeOf(host, "archived-1") }),
    "an agent without a project placement": await post({
      "x-switchboard-agent": "homeless-1",
      "x-switchboard-badge": badgeOf(host, "homeless-1"),
    }),
    "an unrouted path": await send(port, { path: "/elsewhere" }),
  };
  assert.equal(identified.status, 404);
  for (const [what, reply] of Object.entries(refusals)) {
    assert.equal(reply.status, 404, what);
    assert.equal(reply.body, identified.body, what);
    assert.equal(reply.headers["content-type"], identified.headers["content-type"], what);
  }
  // Only the one identified request was logged as coming from an agent.
  assert.equal(identifiedLines(host).length, 1);
  assertNoSecrets(host, [TOKEN, stored(host).secret, badgeOf(host, "agent-1"), badgeOf(host, "archived-1"), foreignBadge], [
    identified.body,
    ...Object.values(refusals).map((r) => r.body),
  ]);
});

test("with no service token set, a request with a valid badge is refused", async (t) => {
  const port = await freePort();
  const settings = { stage2Enabled: true, listenAddress: "127.0.0.1", listenPort: port };
  const { host } = start(t, settings);
  await host.setSettings(settings);
  await host.open(openRequest("agent-1"));
  addAgent(host, "agent-1", ALPHA);
  const reply = await send(port, {
    headers: { authorization: "Bearer ", "x-switchboard-agent": "agent-1", "x-switchboard-badge": badgeOf(host, "agent-1") },
  });
  const empty = await send(port, {
    headers: { authorization: `Bearer ${TOKEN}`, "x-switchboard-agent": "agent-1", "x-switchboard-badge": badgeOf(host, "agent-1") },
  });
  assert.equal(reply.status, 404);
  assert.equal(empty.status, 404);
  assert.deepEqual(identifiedLines(host), []);
});

test("after the token is replaced, the old token is refused and the new one passes", async (t) => {
  const { host, post } = await ready(t);
  await host.rpc("switchboard.token.set", { token: "the-next-token" });
  await post();
  assert.deepEqual(identifiedLines(host), []);
  await post({ authorization: "Bearer the-next-token" });
  assert.equal(identifiedLines(host).length, 1);
});

test("a wrong token or a wrong badge is refused without asking Paseo about the agent", async (t) => {
  const { host, post } = await ready(t);
  await post({ authorization: "Bearer not-the-token" });
  await post({ "x-switchboard-badge": "0".repeat(64) });
  assert.deepEqual(host.ops("agent.refresh"), []);
});

test("when Paseo does not answer the agent lookup in time, the answer is 404", async (t) => {
  const { host, post } = await ready(t, { limits: { paseoCallMs: 50 } });
  host.hang.refresh = true;
  const reply = await Promise.race([post(), new Promise<"hung">((resolve) => setTimeout(() => resolve("hung"), 2000))]);
  assert.notEqual(reply, "hung");
  assert.equal((reply as Reply).status, 404);
  assert.deepEqual(identifiedLines(host), []);
});

test("a request whose sender lookup fails is refused with a reason word in its one log line", async (t) => {
  // GLOSSARY "Sender": a lookup that fails refuses; "Refusal by rule": the reason goes into the log.
  const { host, post } = await ready(t);
  host.fail.refresh = true;
  const from = host.logs.length;
  const answer = await post();
  assert.equal(answer.status, 404);
  const lines = host.logs.slice(from).filter((line) => line.includes("request"));
  assert.equal(lines.length, 1, lines.join("\n"));
  assert.match(lines[0]!, /request refused \(lookup-failed\): 404/);
});

test("an agent becomes unidentifiable once archived, even with its correct badge", async (t) => {
  const { host, post } = await ready(t);
  await post();
  host.agents.get("agent-1")!.archivedAt = "2026-12-05T09:59:00.000Z";
  await post();
  assert.equal(identifiedLines(host).length, 1);
});
