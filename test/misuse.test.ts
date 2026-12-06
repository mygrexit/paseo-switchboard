// Misuse is refused: spec #1 "Stage 2: endpoint" (all rows, "Rate limit", "Error bodies"), "Stage 2:
// listener", "Settings document" (`rateLimitPerHour`) and "Logging"; ticket #6. Real HTTP requests to
// 127.0.0.1; codes, limits and defaults come from the spec.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { connect } from "node:net";
import type { FakeProject } from "./harness";
import { NOW, TOKEN, addAgent, badgeOf, freePort, send, start, waitFor } from "./stage2";
import { clock } from "./stage3";

const ALPHA: FakeProject = { projectId: "prj_aaaaaaaaaaaaaaaa", name: "Alpha", rootPath: "/projects/alpha" };
const BETA: FakeProject = { projectId: "prj_bbbbbbbbbbbbbbbb", name: "Beta", rootPath: "/projects/beta" };
const GAMMA: FakeProject = { projectId: "prj_cccccccccccccccc", name: "Gamma", rootPath: "/projects/gamma" };

const A_TO_B = { fromProject: ALPHA.projectId, toProject: BETA.projectId, provider: "claude", model: "opus", mode: "plan" };
const B_TO_A = { fromProject: BETA.projectId, toProject: ALPHA.projectId, provider: "claude", model: "opus", mode: "plan" };

const MINUTE = 60_000;

/**
 * Stage 2 on and listening with A → B and B → A allowed, a token set, agent-1 and agent-3 in Alpha,
 * agent-2 in Beta, on a clock the test moves.
 */
async function ready(t: TestContext, over: Record<string, unknown> = {}, deps: Record<string, unknown> = {}) {
  const port = await freePort();
  const time = clock();
  const settings = { stage2Enabled: true, listenAddress: "127.0.0.1", listenPort: port, pairs: [A_TO_B, B_TO_A], ...over };
  const started = start(t, settings, { now: time.now, ...deps });
  const { host } = started;
  await host.setSettings(settings);
  await host.rpc("switchboard.token.set", { token: TOKEN });
  for (const project of [ALPHA, BETA, GAMMA]) host.projects.set(project.projectId, project);
  addAgent(host, "agent-1", { id: ALPHA.projectId, name: ALPHA.name });
  addAgent(host, "agent-2", { id: BETA.projectId, name: BETA.name });
  addAgent(host, "agent-3", { id: ALPHA.projectId, name: ALPHA.name });
  const headers = (agentId = "agent-1"): Record<string, string> => ({
    "content-type": "application/json",
    authorization: `Bearer ${TOKEN}`,
    "x-switchboard-agent": agentId,
    "x-switchboard-badge": badgeOf(host, agentId),
  });
  /** POST /message as agent-1 (or another agent) with a JSON body. */
  const message = (body: unknown, agentId = "agent-1") => send(port, { headers: headers(agentId), body: JSON.stringify(body) });
  /** An accepted message from agent-1 (Alpha) to Beta, or from agent-2 (Beta) to Alpha. */
  const allowed = (agentId = "agent-1") => message({ to: agentId === "agent-2" ? "Alpha" : "Beta", text: "hello" }, agentId);
  /** A request with a wrong service token: the body every identity refusal gets. */
  const refusal = () => send(port, { headers: { ...headers(), authorization: "Bearer wrong" }, body: JSON.stringify({ to: "Beta", text: "x" }) });
  return { ...started, port, time, headers, message, allowed, refusal };
}

test("the seventh request of a sending project within an hour gets 429, and no agent is created for it", async (t) => {
  const { host, allowed } = await ready(t);
  for (let i = 1; i <= 6; i++) assert.equal((await allowed()).status, 202, `request ${i}`);
  const seventh = await allowed();
  assert.equal(seventh.status, 429);
  assert.equal(host.ops("agent.create").length, 6);
});

test("every request that passed the identity checks counts, refused or not", async (t) => {
  const { port, headers, message, allowed } = await ready(t);
  const refusals = [
    await message({ to: "Gamma", text: "hello" }), // pair not allowed: 404
    await message({ to: "Nowhere", text: "hello" }), // unknown target: 404
    await send(port, { headers: headers(), body: "{not json" }), // 400
    await message({ to: "Beta", text: 42 }), // 400
    await message({ to: "Beta", text: "x".repeat(4097) }), // 413
  ];
  assert.deepEqual(
    refusals.map((r) => r.status),
    [404, 404, 400, 400, 413],
  );
  assert.equal((await allowed()).status, 202, "the sixth");
  assert.equal((await allowed()).status, 429, "the seventh");
});

test("requests refused before the sender is identified do not count", async (t) => {
  const { port, headers, allowed } = await ready(t);
  const body = JSON.stringify({ to: "Beta", text: "hello" });
  for (let i = 0; i < 10; i++) {
    assert.equal((await send(port, { headers: { ...headers(), authorization: "Bearer not-the-token" }, body })).status, 404);
    assert.equal((await send(port, { headers: { ...headers(), "x-switchboard-badge": "0".repeat(64) }, body })).status, 404);
  }
  for (let i = 1; i <= 6; i++) assert.equal((await allowed()).status, 202, `request ${i}`);
});

test("the limit is per sending project: other agents of the same project share it, other projects do not", async (t) => {
  const { allowed } = await ready(t);
  for (let i = 0; i < 3; i++) assert.equal((await allowed("agent-1")).status, 202);
  for (let i = 0; i < 3; i++) assert.equal((await allowed("agent-3")).status, 202);
  assert.equal((await allowed("agent-3")).status, 429, "agent-3 shares Alpha's limit");
  assert.equal((await allowed("agent-1")).status, 429);
  for (let i = 1; i <= 6; i++) assert.equal((await allowed("agent-2")).status, 202, `Beta's request ${i}`);
});

test("a 429 has its own fixed body, and its log line names sender and code, never the text", async (t) => {
  const { host, allowed, message } = await ready(t);
  for (let i = 0; i < 6; i++) await allowed();
  const before = host.logs.length;
  const reply = await message({ to: "Beta", text: "Please look at the invoice" });
  assert.equal(reply.status, 429);
  assert.equal(reply.headers["content-type"], "application/json");
  assert.deepEqual(Object.keys(JSON.parse(reply.body)), ["error"]);
  const lines = host.logs.slice(before);
  assert.equal(lines.length, 1, lines.join("\n"));
  for (const part of [NOW, "agent-1", ALPHA.projectId, "429"]) assert.ok(lines[0]!.includes(part), `the line has ${part}`);
});

test("the window slides on the clock: a request leaves it one hour after it was made", async (t) => {
  const { time, allowed } = await ready(t);
  // Requests at minutes 0, 10, 20, 30, 40 and 50.
  for (let i = 0; i < 6; i++) {
    assert.equal((await allowed()).status, 202, `minute ${i * 10}`);
    time.advance(10 * MINUTE);
  }
  // Minute 60: the request of minute 0 has just left the window.
  assert.equal((await allowed()).status, 202, "minute 60");
  time.advance(9 * MINUTE);
  assert.equal((await allowed()).status, 429, "minute 69: six within the last hour");
  time.advance(MINUTE);
  // Minute 70: the request of minute 10 has left, but the 429 of minute 69 counts.
  assert.equal((await allowed()).status, 429, "minute 70");
  // Minute 129: only the requests of minutes 70 and this one are within the last hour.
  time.advance(59 * MINUTE);
  assert.equal((await allowed()).status, 202, "minute 129");
});

test("a restart resets the window", async (t) => {
  const first = await ready(t);
  for (let i = 0; i < 6; i++) await first.allowed();
  assert.equal((await first.allowed()).status, 429);
  await first.stop();
  first.host.restoreConsole();
  const settings = { stage2Enabled: true, listenAddress: "127.0.0.1", listenPort: first.port, pairs: [A_TO_B] };
  const { host } = start(t, settings, { now: first.time.now }, first.host);
  await host.setSettings(settings);
  await host.rpc("switchboard.token.status", {});
  assert.equal((await first.allowed()).status, 202);
});

test("at the lowest rate limit, 1 per hour, the second request of a project within the hour gets 429 and creates no agent", async (t) => {
  const { host, allowed } = await ready(t, { rateLimitPerHour: 1 });
  assert.equal((await allowed()).status, 202);
  assert.equal((await allowed()).status, 429);
  assert.equal(host.ops("agent.create").length, 1, "only the first request created an agent");
});

// Spec #1 "Stage 2: endpoint": the first check that fails decides, and the rate limit (check 8) comes before
// the target and the thread record (check 9). Ticket #127.
const WRITES = new Set(["agent.create", "agent.archive", "agent.send", "agent.setMetadata", "workspace.archive", "notifications.send"]);

test("a message over the rate limit to a project Paseo does not list gets 429, before the project list is read, with no write", async (t) => {
  const { host, message, allowed } = await ready(t);
  for (let i = 1; i <= 6; i++) assert.equal((await allowed()).status, 202, `request ${i}`);
  const listReads = host.ops("projects.list").length;
  const writes = host.calls.filter((c) => WRITES.has(c.op)).length;
  assert.equal((await message({ to: "Nowhere", text: "hello" })).status, 429);
  assert.equal(host.ops("projects.list").length, listReads, "no project-list read");
  assert.equal(host.calls.filter((c) => WRITES.has(c.op)).length, writes, "no write");
});

test("a reply over the rate limit from an agent without a thread record gets 429, with no write", async (t) => {
  const { host, port, headers, allowed } = await ready(t);
  for (let i = 1; i <= 6; i++) assert.equal((await allowed()).status, 202, `request ${i}`);
  const writes = host.calls.filter((c) => WRITES.has(c.op)).length;
  const reply = await send(port, { path: "/reply", headers: headers("agent-1"), body: JSON.stringify({ text: "a reply without a thread" }) });
  assert.equal(reply.status, 429);
  assert.equal(host.calls.filter((c) => WRITES.has(c.op)).length, writes, "no write");
});

test("requests from one sending project are handled one at a time; other projects are not held up", async (t) => {
  const { host, allowed } = await ready(t, {}, { limits: { paseoCreateMs: 300 } });
  const creates = () => host.ops("agent.create").map((c) => (c.arg as { labels: Record<string, string> }).labels["switchboard.from-project"]);
  // Alpha's first message hangs in Paseo's create until its time limit.
  host.hang.create = true;
  const first = allowed("agent-1");
  await waitFor(() => creates().length === 1, "Alpha's first create");
  const second = allowed("agent-3");
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.deepEqual(creates(), [ALPHA.projectId], "Alpha's second message waits for the first");
  host.hang.create = false;
  // Beta's message goes through while Alpha's first still hangs.
  assert.equal((await allowed("agent-2")).status, 202);
  assert.deepEqual(creates(), [ALPHA.projectId, BETA.projectId]);
  assert.equal((await first).status, 404);
  assert.equal((await second).status, 202);
  assert.deepEqual(creates(), [ALPHA.projectId, BETA.projectId, ALPHA.projectId]);
});

test("a rate limit that is not a whole number from 1 up makes the settings invalid", async (t) => {
  const { host } = await ready(t);
  const schema = host.settingsDefinition().schema;
  for (const value of [0, -1, 1.5, "6", null]) {
    assert.equal(schema.safeParse({ rateLimitPerHour: value }).success, false, String(value));
  }
  assert.equal(schema.safeParse({ rateLimitPerHour: 1 }).success, true);
});

type Ready = Awaited<ReturnType<typeof ready>>;

/** Ways Paseo can fail or answer nonsense while a message is decided; each returns its undo. */
const BREAKAGES: Record<string, (host: Ready["host"]) => () => void> = {
  "the sender lookup rejects": (host) => {
    host.fail.refresh = true;
    return () => (host.fail.refresh = false);
  },
  "agents.ref throws synchronously": (host) => {
    const ref = host.paseo.agents.ref;
    host.paseo.agents.ref = () => {
      throw new Error("ref exploded");
    };
    return () => (host.paseo.agents.ref = ref);
  },
  "the sender lookup answers without an agent": (host) => {
    const ref = host.paseo.agents.ref;
    host.paseo.agents.ref = (id: string) => ({ ...ref(id), refresh: async () => ({ agent: null, project: null }) }) as never;
    return () => (host.paseo.agents.ref = ref);
  },
  "the settings read rejects": (host) => {
    host.fail.settingsRead = true;
    return () => (host.fail.settingsRead = false);
  },
  "the project list throws synchronously": (host) => {
    const list = host.paseo.projects.list;
    host.paseo.projects.list = () => {
      throw new Error("list exploded");
    };
    return () => (host.paseo.projects.list = list);
  },
  "the project list answers nonsense": (host) => {
    const list = host.paseo.projects.list;
    host.paseo.projects.list = async () => ({ projects: null }) as never;
    return () => (host.paseo.projects.list = list);
  },
  "create throws synchronously": (host) => {
    const create = host.paseo.agents.create;
    host.paseo.agents.create = () => {
      throw new Error("create exploded");
    };
    return () => (host.paseo.agents.create = create);
  },
  "create answers without an agent": (host) => {
    const create = host.paseo.agents.create;
    host.paseo.agents.create = async () => null as never;
    return () => (host.paseo.agents.create = create);
  },
  "the record write and the archive both fail": (host) => {
    host.fail.setMetadata = true;
    host.fail.archiveAgent = true;
    return () => {
      host.fail.setMetadata = false;
      host.fail.archiveAgent = false;
    };
  },
};

for (const [what, breakage] of Object.entries(BREAKAGES)) {
  test(`when ${what}, the answer is the same 404, it is logged, and the sender's next request is served`, async (t) => {
    const ready_ = await ready(t);
    const { host, allowed, refusal } = ready_;
    const expected = await refusal();
    const undo = breakage(host);
    const before = host.logs.length;
    const reply = await allowed();
    undo();
    assert.equal(reply.status, 404);
    assert.equal(reply.body, expected.body);
    const lines = host.logs.slice(before);
    assert.equal(lines.length >= 1, true, "logged");
    assert.ok(lines.some((line) => line.includes("404")), lines.join("\n"));
    assert.equal((await allowed()).status, 202);
  });
}

/**
 * Writes raw bytes to the listener (all at once, or in parts) and returns what came back until the
 * server closed the connection, or after `ms`. With `abort` the client goes away after writing.
 */
async function raw(port: number, parts: Array<string | Buffer>, options: { ms?: number; abort?: boolean } = {}): Promise<string> {
  const socket = connect(port, "127.0.0.1");
  await new Promise((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("error", reject);
  });
  let seen = "";
  socket.on("data", (chunk) => (seen += chunk.toString("latin1")));
  socket.on("error", () => undefined);
  const closed = new Promise<void>((resolve) => socket.on("close", () => resolve()));
  for (const part of parts) socket.write(part);
  if (options.abort) {
    socket.destroy();
    return seen;
  }
  await Promise.race([closed, new Promise((resolve) => setTimeout(resolve, options.ms ?? 1000))]);
  socket.destroy();
  return seen;
}

test("hostile input never crashes the listener: each gets an answer or a closed connection, and the next request is served", async (t) => {
  const { host, port, headers, allowed } = await ready(t, { rateLimitPerHour: 100 }, { limits: { headersTimeoutMs: 300, requestTimeoutMs: 500, checkIntervalMs: 50 } });
  const identified = Object.entries(headers())
    .map(([k, v]) => `${k}: ${v}\r\n`)
    .join("");
  const post = (extra: string, body: string | Buffer = "") => [`POST /message HTTP/1.1\r\nHost: 127.0.0.1\r\n${extra}\r\n`, body];
  const json = (value: string) => post(`${identified}content-length: ${Buffer.byteLength(value)}\r\n`, value);
  const cases: Record<string, Array<string | Buffer>> = {
    "binary garbage": [Buffer.from([0, 255, 13, 10, 0, 1, 2, 13, 10, 13, 10])],
    "a request line without a path": ["POST\r\n\r\n"],
    "an unknown HTTP version": ["POST /message HTTP/9.9\r\nHost: x\r\n\r\n"],
    "HTTP/1.0": ["POST /message HTTP/1.0\r\n\r\n"],
    "headers over Node's limit": [`POST /message HTTP/1.1\r\nHost: x\r\nX-Pad: ${"a".repeat(20_000)}\r\n\r\n`],
    "a header line without a colon": ["POST /message HTTP/1.1\r\nHost: x\r\nno colon here\r\n\r\n"],
    "a URL of 8 KB": [`POST /${"m".repeat(8192)} HTTP/1.1\r\nHost: x\r\n\r\n`],
    "a CONNECT request": ["CONNECT 127.0.0.1:1 HTTP/1.1\r\nHost: x\r\n\r\n"],
    "Content-Length that is not a number": post("content-length: abc\r\n", "{}"),
    "a negative Content-Length": post("content-length: -1\r\n", "{}"),
    "two different Content-Lengths": post("content-length: 2\r\ncontent-length: 3\r\n", "{}"),
    "Content-Length and chunked together": post("content-length: 2\r\ntransfer-encoding: chunked\r\n", "2\r\n{}\r\n0\r\n\r\n"),
    "a broken chunk": post(`${identified}transfer-encoding: chunked\r\n`, "zz\r\n{}\r\n"),
    "a body of invalid UTF-8": post(`${identified}content-length: 4\r\n`, Buffer.from([0xff, 0xfe, 0xc3, 0x28])),
    "deeply nested JSON": json(`{"text":"x","to":${"[".repeat(5000)}${"]".repeat(5000)}}`),
    "an unterminated JSON nest": json("[".repeat(16_000)),
    "a __proto__ field": json('{"__proto__":{"text":"hello"},"to":"Beta"}'),
    "a body shorter than declared, then nothing": post(`${identified}content-length: 100\r\n`, '{"to":'),
    "two pipelined requests": [...json('{"to":"Nowhere","text":"hello"}'), ...json('{"to":"Nowhere","text":"hello"}')],
    "an agent ID with non-ASCII bytes": post(`authorization: Bearer ${TOKEN}\r\nx-switchboard-agent: agent-é\r\nx-switchboard-badge: 00\r\ncontent-length: 2\r\n`, "{}"),
  };
  for (const [what, parts] of Object.entries(cases)) {
    const seen = await raw(port, parts);
    assert.doesNotMatch(seen, /^HTTP\/1\.1 [235]\d\d /, `${what}: no success and no server error`);
  }
  // Clients that go away in the middle of the headers or the body.
  await raw(port, ["POST /message HTTP/1.1\r\nHost: x\r\n"], { abort: true });
  await raw(port, post(`${identified}content-length: 100\r\n`, '{"to":'), { abort: true });
  // Many at once.
  await Promise.all(Array.from({ length: 50 }, () => raw(port, post("content-length: 2\r\n", "{}"))));
  assert.equal((await allowed()).status, 202, "the listener still serves");
  assert.ok(!host.logs.some((line) => /TypeError|RangeError|stack/i.test(line)), host.logs.join("\n"));
});
