// Log lines that describe an error (issue #81): each gives the error's code, or else its class name,
// when that is a plain word, and otherwise just "error". Nothing from the error's message reaches
// the log, so every error here carries a marker in its message: a fixed string where the test raises
// the error itself, the private folder's path where the file system raises it.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { Server } from "node:net";
import { join } from "node:path";
import { inProcessPaseo } from "./fake-paseo";
import { createHost, type Host } from "./harness";
import { NOW, TOKEN, dataDir, freePort, start, type Started } from "./stage2";
import { pendingFile, ready, recordFile } from "./stage3";

/** The log lines that carry `marker`; a test expects none. */
const carrying = (host: Host, marker: string) => host.logs.filter((line) => line.includes(marker));

/** The one log line that contains `words`. */
function lineWith(host: Host, words: string): string {
  const lines = host.logs.filter((line) => line.includes(words));
  assert.equal(lines.length, 1, `one log line with ${JSON.stringify(words)}: ${JSON.stringify(host.logs)}`);
  return lines[0]!;
}

test("the token RPC when the hash cannot be stored: the log line gives the error's code, not its message", async (t) => {
  const { host } = start(t);
  // A folder that is not empty where the hash file belongs: the atomic write cannot replace it, and
  // the file system's message names both paths.
  mkdirSync(join(dataDir(host), "token-sha256", "in-the-way"), { recursive: true });
  await assert.rejects(host.rpc("switchboard.token.set", { token: TOKEN }), /could not be stored/);
  assert.match(lineWith(host, "switchboard.token.set failed"), /^switchboard: switchboard\.token\.set failed: error \(E[A-Z]+\)$/);
  assert.deepEqual(carrying(host, host.dir), [], "log lines with the private folder's path");
});

test("a refused private folder: the log line says only that an error was raised, not where", async (t) => {
  const host = createHost();
  // A secret that is not one: the plugin refuses the folder itself, and its message names the file's path.
  mkdirSync(dataDir(host), { recursive: true, mode: 0o700 });
  writeFileSync(join(dataDir(host), "secret"), "not a secret", { mode: 0o600 });
  start(t, {}, {}, host);
  assert.match(
    lineWith(host, "the private folder cannot be used"),
    /^switchboard: the private folder cannot be used, stage 2 stays off: error( \([A-Za-z]\w*\))?$/,
  );
  assert.deepEqual(carrying(host, host.dir), [], "log lines with the private folder's path");
});

const MARKER = "marker-4d1e8b72-from-the-error";

/**
 * Starts the plugin with stage 2 off and waits for the apply at the start, so that the settings
 * change a test makes next is applied once and writes one line.
 */
async function settled(t: TestContext, host: Host = createHost()): Promise<Started> {
  const started = start(t, {}, {}, host);
  await host.setSettings({});
  return started;
}

/** An error as Paseo or Node might raise it: the marker in its message, and a code when given. */
const marked = (code?: string) => Object.assign(new Error(`something failed, ${MARKER}`), code === undefined ? {} : { code });

test("settings that cannot be applied: the log line gives the error's code, not its message", async (t) => {
  const host = createHost();
  // A settings read that answers with a state the plugin cannot even look at.
  const register = host.server.registerSettings.bind(host.server);
  const broken = { on: false };
  host.server.registerSettings = ((definition: Parameters<typeof register>[0]) => {
    const settings = register(definition);
    const unreadable = {
      get status(): never {
        throw marked("E_STATE");
      },
    };
    return { ...settings, read: async () => (broken.on ? unreadable : settings.read()) };
  }) as typeof host.server.registerSettings;
  await settled(t, host);
  broken.on = true;
  await host.setSettings({ stage2Enabled: true, listenAddress: "127.0.0.1", listenPort: await freePort() });
  assert.equal(lineWith(host, "the settings could not be applied"), "switchboard: the settings could not be applied, stage 2 is off: error (E_STATE)");
  assert.deepEqual(carrying(host, MARKER), [], "log lines with the marker");
  // The status the page shows is as before: the reason, no code.
  const { text: _text, ...status } = await host.rpc("switchboard.listener.status", {});
  assert.deepEqual(status, { state: "not-listening", reason: "apply-failed", code: null });
});

const on = (port: number) => ({ stage2Enabled: true, listenAddress: "127.0.0.1", listenPort: port });

for (const [what, code, logged] of [
  ["a plain code", "EACCES", "error (EACCES)"],
  ["a code that is not a plain word", `E ${MARKER}`, "error (Error)"],
  ["no code", undefined, "error (Error)"],
] as const) {
  test(`a bind that fails with ${what}: the log line ends in "${logged}"`, async (t) => {
    const port = await freePort();
    const { host } = await settled(t);
    // Every bind in this process fails while the settings are applied.
    const listen = t.mock.method(Server.prototype, "listen", function (this: Server) {
      process.nextTick(() => this.emit("error", marked(code)));
      return this;
    });
    await host.setSettings(on(port));
    listen.mock.restore();
    assert.equal(lineWith(host, "cannot listen"), `switchboard: cannot listen on 127.0.0.1:${port}, the listener stays off: ${logged}`);
    assert.deepEqual(carrying(host, MARKER), [], "log lines with the marker");
  });
}

test("an error of the running listener: the log line gives the error's code, not its message", async (t) => {
  const port = await freePort();
  const { host } = await settled(t);
  // The servers that start to listen while the settings are applied: the plugin's listener.
  const servers: Server[] = [];
  const realListen = Server.prototype.listen;
  const listen = t.mock.method(Server.prototype, "listen", function (this: Server, ...args: unknown[]) {
    servers.push(this);
    return Reflect.apply(realListen, this, args);
  });
  await host.setSettings(on(port));
  listen.mock.restore();
  assert.equal(servers.length, 1, "the plugin's listener");
  lineWith(host, `listening on 127.0.0.1:${port}`);
  servers[0]!.emit("error", marked("EMFILE"));
  assert.equal(lineWith(host, `listener on 127.0.0.1:${port}`), `switchboard: listener on 127.0.0.1:${port}: error (EMFILE)`);
  assert.deepEqual(carrying(host, MARKER), [], "log lines with the marker");
});

test("a schedule deleted from the settings screen whose entry cannot be removed: the log line gives the error's code, not its message", async (t) => {
  const { host, create } = await ready(t);
  assert.equal((await create()).status, 202);
  // A folder where the list belongs: the atomic write cannot replace it, and the file system's
  // message names both paths.
  rmSync(recordFile(host));
  mkdirSync(recordFile(host));
  assert.deepEqual(await host.rpc("switchboard.agent-schedules.delete", { id: "a0000001" }), { deleted: true });
  assert.match(
    lineWith(host, "deleted from the settings screen"),
    /^switchboard: agent schedule a0000001 deleted from the settings screen; its entry not removed: error \(E[A-Z]+\)$/,
  );
  assert.deepEqual(carrying(host, host.dir), [], "log lines with the private folder's path");
});

/** Puts a folder where the list of pending clean-ups belongs: the atomic write cannot replace it, and the file system's message names both paths. */
function blockPendingFile(host: Host): void {
  rmSync(pendingFile(host));
  mkdirSync(pendingFile(host));
}

test("a recorded schedule whose pending clean-up cannot be removed: the log line gives the error's code, not its message", async (t) => {
  const host = createHost();
  // The create's entry is written before the CLI call and removed after the record. The in-process
  // fake blocks the file while the create is under way, so the write succeeds and the removal fails.
  const paseo = inProcessPaseo({
    now: () => NOW,
    begin: async (call) => {
      if (call.argv[1] === "create") blockPendingFile(host);
    },
  });
  t.after(paseo.install());
  const { create } = await ready(t, {}, {}, host);
  assert.equal((await create()).status, 202);
  assert.match(
    lineWith(host, "request from agent agent-1"),
    /: schedule a0000001, text \d+ bytes: 202; pending clean-up not removed: error \(E[A-Z]+\); push sent$/,
  );
  assert.deepEqual(carrying(host, host.dir), [], "log lines with the private folder's path");
});

test("a look whose cleared pending clean-up cannot be removed: the log line gives the error's code, not its message", async (t) => {
  const { host, create, list, cli } = await ready(t);
  // A create that leaves its schedule behind, and a first look that cannot delete it: the entry stays.
  cli.answer("create", { kind: "created-then", then: "exit" });
  cli.answer("delete", { kind: "exit", code: 1 });
  assert.equal((await create()).status, 404);
  // The next request's look deletes the schedule, and then cannot remove the entry it cleared.
  cli.answer("delete", { kind: "paseo" });
  blockPendingFile(host);
  assert.equal((await list()).status, 200);
  assert.match(
    lineWith(host, "list of schedules"),
    /: 200; pending clean-up: a0000001 deleted, 1 cleared, 0 dropped, 0 kept; not removed: error \(E[A-Z]+\)$/,
  );
  assert.deepEqual(carrying(host, host.dir), [], "log lines with the private folder's path");
});
