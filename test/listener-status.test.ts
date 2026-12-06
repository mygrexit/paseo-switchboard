// The listener status on the settings page (issue #54): one value held in memory, replaced on every
// apply of the stage-2 settings, read by an RPC that makes no Paseo call and no CLI call. A reason
// carries at most an error code, never an error message.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { Server, createServer } from "node:net";
import { join } from "node:path";
import { installFakePaseo } from "./fake-paseo";
import { createHost, type Host } from "./harness";
import { dataDir, freePort, listenOnFreePort, start } from "./stage2";

const STATUS_RPC = "switchboard.listener.status";

const status = (host: Host) => host.rpc(STATUS_RPC, {});

const on = (port: unknown, address: unknown = "127.0.0.1") => ({ stage2Enabled: true, listenAddress: address, listenPort: port });

/** The status's state and reason fields, without the display text. */
async function kindOf(host: Host): Promise<Record<string, unknown>> {
  const { text: _text, ...rest } = await status(host);
  return rest;
}

test("stage 2 off: the status is off", async (t) => {
  const { host } = start(t, { stage2Enabled: false });
  await host.setSettings({ stage2Enabled: false });
  assert.deepEqual(await kindOf(host), { state: "off" });
});

test("stage 2 on with a free port on 127.0.0.1: listening on that address and port", async (t) => {
  const port = await freePort();
  const { host } = start(t);
  await host.setSettings(on(port));
  const read = await status(host);
  assert.deepEqual({ ...read, text: undefined }, { state: "listening", address: "127.0.0.1", port, text: undefined });
  assert.ok(read.text.includes(`127.0.0.1:${port}`), read.text);
});

test("a port the test already bound: not listening, bind failed with the code EADDRINUSE only", async (t) => {
  const port = await freePort();
  const busy = createServer();
  await new Promise<void>((resolve) => busy.listen(port, "127.0.0.1", resolve));
  t.after(() => busy.close());
  const { host } = start(t);
  await host.setSettings(on(port));
  const read = await status(host);
  assert.deepEqual({ ...read, text: undefined }, { state: "not-listening", reason: "bind-failed", code: "EADDRINUSE", text: undefined });
  assert.ok(read.text.includes("EADDRINUSE"), read.text);
  assert.ok(!read.text.includes("address already in use"), `the error message reached the status: ${read.text}`);
});

test("test helper listenOnFreePort: a port taken before the plugin's bind is replaced by a free one, where the plugin then listens", async (t) => {
  const port = await freePort();
  const busy = createServer();
  await new Promise<void>((resolve) => busy.listen(port, "127.0.0.1", resolve));
  t.after(() => busy.close());
  const { host } = start(t);
  const applied = await listenOnFreePort(host, { ...on(port), listenPort: port });
  assert.notEqual(applied.listenPort, port);
  assert.deepEqual(await kindOf(host), { state: "listening", address: "127.0.0.1", port: applied.listenPort });
});

for (const [what, settings, reason] of [
  ["no address", { stage2Enabled: true, listenPort: 8787 }, "missing"],
  ["no port", { stage2Enabled: true, listenAddress: "127.0.0.1" }, "missing"],
  ["the wildcard address 0.0.0.0", on(8787, "0.0.0.0"), "address"],
  ["the wildcard address ::", on(8787, "::"), "address"],
  ["port 0", on(0), "port"],
] as const) {
  test(`stage 2 on with ${what}: not listening, reason ${reason}`, async (t) => {
    const { host } = start(t);
    await host.setSettings(settings);
    assert.deepEqual(await kindOf(host), { state: "not-listening", reason, code: null });
  });
}

test("a settings read that fails: not listening, the settings could not be read", async (t) => {
  const port = await freePort();
  const { host } = start(t);
  host.fail.settingsRead = true;
  await host.setSettings(on(port));
  assert.deepEqual(await kindOf(host), { state: "not-listening", reason: "settings-unread", code: null });
});

test("a settings read over its time limit: not listening, the settings could not be read", async (t) => {
  const port = await freePort();
  const { host } = start(t, {}, { limits: { paseoCallMs: 40 } });
  host.hang.settingsRead = true;
  await host.setSettings(on(port));
  assert.deepEqual(await kindOf(host), { state: "not-listening", reason: "settings-unread", code: null });
});

test("an invalid settings document: not listening, the settings document is invalid", async (t) => {
  const port = await freePort();
  const { host } = start(t);
  await host.setSettings({ ...on(port), listenPort: "not a number" });
  assert.deepEqual(await kindOf(host), { state: "not-listening", reason: "settings-invalid", code: null });
});

test("a refused private folder with stage 2 on: not listening, the private folder cannot be used", async (t) => {
  const port = await freePort();
  const host = createHost();
  mkdirSync(join(host.dir, "plugin-data"), { recursive: true, mode: 0o700 });
  writeFileSync(dataDir(host), "not a folder");
  start(t, {}, {}, host);
  await host.setSettings(on(port));
  assert.deepEqual(await kindOf(host), { state: "not-listening", reason: "store-refused", code: null });
});

test("a settings change that removes the cause: listening once applied, no earlier reason left", async (t) => {
  const port = await freePort();
  const { host } = start(t);
  await host.setSettings(on(port, "0.0.0.0"));
  assert.equal((await kindOf(host)).reason, "address");
  await host.setSettings(on(port));
  const read = await status(host);
  assert.deepEqual(Object.keys(read).sort(), ["address", "port", "state", "text"]);
  assert.deepEqual({ ...read, text: undefined }, { state: "listening", address: "127.0.0.1", port, text: undefined });
  assert.ok(!read.text.includes("not accepted"), read.text);
});

test("the status RPC makes no Paseo call and no CLI call", async (t) => {
  const port = await freePort();
  const host = createHost();
  const cli = installFakePaseo(host.dir);
  start(t, {}, { env: { PASEO_HOME: host.dir, PATH: cli.path } }, host);
  await host.setSettings(on(port));
  const paseoBefore = host.calls.length;
  const cliBefore = cli.calls().length;
  await status(host);
  assert.equal(host.calls.length, paseoBefore, "a Paseo call");
  assert.equal(cli.calls().length, cliBefore, "a CLI call");
});

const CANARY = "canary-7f3c9e1a-from-the-error";

for (const [what, code, shown] of [
  ["a plain code", "EACCES", "EACCES"],
  ["a code that is not a plain word", `E ${CANARY}`, null],
] as const) {
  test(`a bind error whose message carries a canary, with ${what}: the canary is not in the RPC's output`, async (t) => {
    const port = await freePort();
    const { host } = start(t);
    // Every bind in this process fails while the settings are applied, with the canary in the message.
    const listen = t.mock.method(Server.prototype, "listen", function (this: Server) {
      process.nextTick(() => this.emit("error", Object.assign(new Error(`listen failed ${CANARY}`), { code })));
      return this;
    });
    await host.setSettings(on(port));
    listen.mock.restore();
    const read = await status(host);
    assert.ok(!JSON.stringify(read).includes(CANARY), `the canary reached the RPC's output: ${JSON.stringify(read)}`);
    assert.deepEqual({ ...read, text: undefined }, { state: "not-listening", reason: "bind-failed", code: shown, text: undefined });
  });
}
