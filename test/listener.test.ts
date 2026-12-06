// The listener: spec #1 "Stage 2: listener" and ticket #4. Real HTTP requests to 127.0.0.1 on a port
// that was free a moment before.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, symlinkSync } from "node:fs";
import { Server as NetServer, connect, createServer } from "node:net";
import { join } from "node:path";
import { createHost } from "./harness";
import { addRun, archivedAgents, turnAfter } from "./runs";
import { dataDir, freePort, listening, openRequest, send, start, waitFor } from "./stage2";

const on = (port: number, address = "127.0.0.1") => ({ stage2Enabled: true, listenAddress: address, listenPort: port });

test("no port is open while stage 2 is off, even with address and port set", async (t) => {
  const port = await freePort();
  const settings = { stage2Enabled: false, listenAddress: "127.0.0.1", listenPort: port };
  const { host } = start(t, settings);
  await host.setSettings(settings);
  assert.equal(await listening(port), false);
});

test("switching stage 2 on starts the listener on the configured address and port", async (t) => {
  const port = await freePort();
  const { host } = start(t);
  await host.setSettings(on(port));
  assert.equal(await listening(port), true);
  assert.ok(host.logs.some((line) => line.includes(`127.0.0.1:${port}`)), "the address is logged");
});

test("stage 2 on in the settings at start starts the listener", async (t) => {
  const port = await freePort();
  start(t, on(port));
  await waitFor(() => listening(port), "the listener");
});

test("changing the port moves the listener", async (t) => {
  const first = await freePort();
  const { host } = start(t, on(first));
  await host.setSettings(on(first));
  const second = await freePort();
  await host.setSettings(on(second));
  assert.equal(await listening(first), false);
  assert.equal(await listening(second), true);
});

test("switching stage 2 off closes the listener", async (t) => {
  const port = await freePort();
  const { host } = start(t, on(port));
  await host.setSettings(on(port));
  await host.setSettings({ ...on(port), stage2Enabled: false });
  assert.equal(await listening(port), false);
});

test("an invalid settings document closes the listener", async (t) => {
  const port = await freePort();
  const { host } = start(t, on(port));
  await host.setSettings(on(port));
  await host.setSettings({ ...on(port), listenPort: "not a number" });
  assert.equal(await listening(port), false);
});

test("stopping the plugin (unload or reload) closes the listener", async (t) => {
  const port = await freePort();
  const { host, stop } = start(t, on(port));
  await host.setSettings(on(port));
  await stop();
  assert.equal(await listening(port), false);
});

test("stopping the plugin while a connection is open still closes the listener", async (t) => {
  const port = await freePort();
  const { host, stop } = start(t, on(port));
  await host.setSettings(on(port));
  const idle = connect(port, "127.0.0.1");
  await new Promise((resolve) => idle.once("connect", resolve));
  t.after(() => idle.destroy());
  await stop();
  assert.equal(await listening(port), false);
});

/** Binds 127.0.0.1:port exclusively and closes again; resolves to whether the bind succeeded. */
async function bindable(port: number): Promise<boolean> {
  const probe = createServer();
  const bound = await new Promise<boolean>((resolve) => {
    probe.once("error", () => resolve(false));
    probe.listen({ host: "127.0.0.1", port, exclusive: true }, () => resolve(true));
  });
  if (bound) await new Promise<void>((resolve) => probe.close(() => resolve()));
  return bound;
}

test("a stop while the listener is opening resolves only once the port is free: a new bind succeeds and no connection is accepted", async (t) => {
  const port = await freePort();
  // The plugin is stopped the moment its listener calls `listen` on the port. The bind goes ahead;
  // the plugin hears of it 100 ms later, so a bind under way lasts long enough to be seen.
  const listen = NetServer.prototype.listen;
  t.after(() => {
    NetServer.prototype.listen = listen;
  });
  let stopping: Promise<void> | null = null;
  let stop: () => Promise<void> = async () => undefined;
  NetServer.prototype.listen = function (this: NetServer, ...args: unknown[]) {
    const options = args[0] as { port?: unknown } | undefined;
    const done = args.at(-1);
    if (stopping === null && options?.port === port && typeof done === "function") {
      NetServer.prototype.listen = listen;
      stopping = stop();
      args[args.length - 1] = (...a: unknown[]) => setTimeout(() => (done as (...b: unknown[]) => void)(...a), 100);
    }
    return (listen as (...a: unknown[]) => NetServer).apply(this, args);
  } as typeof listen;
  ({ stop } = start(t, on(port)));
  await waitFor(() => stopping !== null, "the listener to open");
  await stopping;
  // Within the 100 ms: a listener the stop left behind would still be bound.
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(await listening(port), false, "a connection was accepted after the stop");
  assert.equal(await bindable(port), true, "the port is still bound after the stop");
});

test("a busy port leaves the listener off with a log entry; the plugin keeps running", async (t) => {
  const port = await freePort();
  const busy = createServer();
  await new Promise<void>((resolve) => busy.listen(port, "127.0.0.1", resolve));
  t.after(() => busy.close());
  const { host } = start(t);
  await host.setSettings(on(port));
  assert.ok(host.logs.some((line) => line.includes(`127.0.0.1:${port}`) && line.includes("EADDRINUSE")), "the busy port is logged");
  // Still running: a free port works afterwards, and hooks still answer.
  const next = await freePort();
  await host.setSettings(on(next));
  assert.equal(await listening(next), true);
  assert.ok((await host.open(openRequest("agent-1"))).env.SWITCHBOARD_BADGE);
});

for (const address of ["not-an-address", "localhost", "0.0.0.0", "::", ""]) {
  test(`the invalid address ${JSON.stringify(address)} leaves the listener off with a log entry`, async (t) => {
    const port = await freePort();
    const { host } = start(t);
    const before = host.logs.length;
    await host.setSettings(on(port, address));
    assert.equal(await listening(port), false);
    assert.ok(host.logs.length > before, "the refusal is logged");
  });
}

test("an address that is not on this host leaves the listener off with a log entry", async (t) => {
  const port = await freePort();
  const { host } = start(t);
  await host.setSettings(on(port, "192.0.2.1"));
  assert.ok(host.logs.some((line) => line.includes(`192.0.2.1:${port}`)), "the failure is logged");
});

for (const port of [0, -1, 65536, 1.5, null]) {
  test(`the invalid port ${port} leaves the listener off with a log entry`, async (t) => {
    const { host } = start(t);
    const before = host.logs.length;
    await host.setSettings({ stage2Enabled: true, listenAddress: "127.0.0.1", listenPort: port });
    assert.ok(host.logs.length > before, "the refusal is logged");
  });
}

test("a port that is not a whole number only keeps the listener off: the rest of the settings stays valid and stage 1 keeps archiving", async (t) => {
  const port = await freePort();
  const settings = { schedules: [{ scheduleId: "sched-1", push: true }], ...on(port), listenPort: port + 0.5 };
  const { host } = start(t, settings);
  await host.setSettings(settings);
  assert.equal(await listening(port), false);
  assert.ok(
    host.logs.some((line) => line.includes("the listen port is not a number from 1 to 65535")),
    "the bad port is logged",
  );
  assert.ok(!host.logs.some((line) => line.includes("settings document is invalid")), "the document stays valid");
  const run = addRun(host, { says: "silent" });
  await host.fire("agent.turn.after", turnAfter(run));
  assert.deepEqual(archivedAgents(host), ["run-1"]);
});

test("request and header timeouts are set: a client that never finishes its headers is cut off", async (t) => {
  const port = await freePort();
  const { host } = start(t, {}, { limits: { headersTimeoutMs: 100, requestTimeoutMs: 200, checkIntervalMs: 20 } });
  await host.setSettings(on(port));
  const socket = connect(port, "127.0.0.1");
  t.after(() => socket.destroy());
  await new Promise((resolve) => socket.once("connect", resolve));
  socket.write("POST /message HTTP/1.1\r\nHost: 127.0.0.1\r\n");
  const closed = new Promise<string>((resolve) => {
    let seen = "";
    socket.on("data", (chunk) => (seen += chunk.toString("latin1")));
    socket.on("close", () => resolve(seen));
  });
  const outcome = await Promise.race([closed, new Promise((resolve) => setTimeout(() => resolve("still open"), 2000))]);
  assert.notEqual(outcome, "still open");
});

test("a client that never finishes its body is cut off", async (t) => {
  const port = await freePort();
  const { host } = start(t, {}, { limits: { headersTimeoutMs: 100, requestTimeoutMs: 200, checkIntervalMs: 20 } });
  await host.setSettings(on(port));
  await host.open(openRequest("agent-1"));
  const socket = connect(port, "127.0.0.1");
  t.after(() => socket.destroy());
  await new Promise((resolve) => socket.once("connect", resolve));
  socket.write("POST /message HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{");
  socket.resume();
  const closed = new Promise<void>((resolve) => socket.on("close", () => resolve()));
  const outcome = await Promise.race([closed, new Promise((resolve) => setTimeout(() => resolve("still open"), 2000))]);
  assert.notEqual(outcome, "still open");
});

test("until a hook handed the plugin a Paseo API, every request gets 503", async (t) => {
  const port = await freePort();
  const { host } = start(t);
  await host.setSettings(on(port));
  for (const request of [{}, { method: "GET", path: "/" }, { path: "/reply" }]) {
    assert.equal((await send(port, request)).status, 503);
  }
  await host.open(openRequest("agent-1"));
  assert.equal((await send(port)).status, 404);
});

test("an RPC call hands the plugin the Paseo API too", async (t) => {
  const port = await freePort();
  const { host } = start(t);
  await host.setSettings(on(port));
  await host.rpc("switchboard.token.status", {});
  assert.equal((await send(port)).status, 404);
});

test("only POST /message, POST /reply, POST /schedules, GET /schedules and DELETE /schedules/<id> are routed; every other method and path gets the same 404", async (t) => {
  const port = await freePort();
  const { host } = start(t);
  await host.setSettings(on(port));
  await host.open(openRequest("agent-1"));
  const routed = await Promise.all([
    send(port, { path: "/message" }),
    send(port, { path: "/reply" }),
    send(port, { path: "/schedules" }),
    send(port, { method: "GET", path: "/schedules" }),
    send(port, { method: "DELETE", path: "/schedules/a0000001" }),
  ]);
  const replies = await Promise.all([
    send(port, { method: "DELETE", path: "/schedules/a0000001/" }),
    send(port, { method: "DELETE", path: "/schedules/%61000001" }),
    send(port, { method: "GET", path: "/schedules/a0000001" }),
    send(port, { method: "PUT", path: "/schedules/a0000001" }),
    send(port, { method: "GET", path: "/message" }),
    send(port, { method: "PUT", path: "/message" }),
    send(port, { method: "DELETE", path: "/message" }),
    send(port, { path: "/" }),
    send(port, { path: "/message/" }),
    send(port, { path: "/message?x=1" }),
    send(port, { path: "/MESSAGE" }),
    send(port, { method: "GET", path: "/reply" }),
    send(port, { method: "PUT", path: "/reply" }),
    send(port, { path: "/reply/" }),
    send(port, { path: "/reply?thread=x" }),
    send(port, { path: "/replies" }),
    send(port, { path: "/REPLY" }),
    send(port, { method: "PUT", path: "/schedules" }),
    send(port, { method: "PATCH", path: "/schedules" }),
    send(port, { method: "DELETE", path: "/schedules" }),
    send(port, { path: "/schedules/" }),
    send(port, { path: "/schedules?x=1" }),
    send(port, { method: "GET", path: "/schedules?x=1" }),
    send(port, { path: "/schedule" }),
    send(port, { path: "/SCHEDULES" }),
  ]);
  for (const reply of [...routed, ...replies]) assert.equal(reply.status, 404);
  for (const reply of [...routed, ...replies]) assert.equal(reply.body, replies[0]!.body);
  // Without a token every request is refused; the log tells a route from no route.
  assert.equal(host.logs.filter((l) => l.includes("request refused (no-route)")).length, replies.length);
  assert.equal(host.logs.filter((l) => l.includes("request refused (service-token)")).length, routed.length);
});

test("with the private folder refused, stage 2 on opens no port", async (t) => {
  const port = await freePort();
  const host = createHost();
  mkdirSync(join(host.dir, "plugin-data"), { mode: 0o700 });
  symlinkSync(join(host.dir, "nowhere"), dataDir(host));
  start(t, on(port), {}, host);
  await host.setSettings(on(port));
  assert.equal(await listening(port), false);
});
