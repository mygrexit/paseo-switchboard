// Log lines that describe an error (issue #81): each gives the error's code, or else its class name,
// when that is a plain word, and otherwise just "error". Nothing from the error's message reaches
// the log, so every error here carries a canary in its message: a fixed string where the test raises
// the error itself, the private folder's path where the file system raises it.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { Server } from "node:net";
import { join } from "node:path";
import { createHost, type Host } from "./harness";
import { TOKEN, dataDir, freePort, start, type Started } from "./stage2";

/** The log lines that carry `canary`; a test expects none. */
const carrying = (host: Host, canary: string) => host.logs.filter((line) => line.includes(canary));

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

/** The end of a log line for an error the plugin raised itself: its code (issue #126), not a class name such as "Error". */
const OWN_CODE = /: error \([A-Z][A-Z0-9_]*\)$/;

test("a refused private folder: the log line gives the refusal's code, not where", async (t) => {
  const host = createHost();
  // A secret that is not one: the plugin refuses the folder itself, and its message names the file's path.
  mkdirSync(dataDir(host), { recursive: true, mode: 0o700 });
  writeFileSync(join(dataDir(host), "secret"), "not a secret", { mode: 0o600 });
  start(t, {}, {}, host);
  const line = lineWith(host, "the private folder cannot be used");
  assert.match(line, /^switchboard: the private folder cannot be used, stage 2 stays off: error \(/);
  assert.match(line, OWN_CODE);
  assert.deepEqual(carrying(host, host.dir), [], "log lines with the private folder's path");
});

test("an agent list that does not end: the schedule list's log line gives the error's code", async (t) => {
  const { host } = start(t);
  // Paseo says there are more pages but gives no cursor to read them.
  const list = host.paseo.agents.list;
  host.paseo.agents.list = async (options) => ({ ...(await list(options)), pageInfo: { nextCursor: null, prevCursor: null, hasMore: true } });
  const answer = (await host.rpc("switchboard.schedules", {})) as { runsRead: boolean };
  assert.equal(answer.runsRead, false);
  const line = lineWith(host, "switchboard.schedules: the runs could not be read");
  assert.match(line, /^switchboard: switchboard\.schedules: the runs could not be read: error \(/);
  assert.match(line, OWN_CODE);
});


const CANARY = "canary-4d1e8b72-from-the-error";

/**
 * Starts the plugin with stage 2 off and waits for the apply at the start, so that the settings
 * change a test makes next is applied once and writes one line.
 */
async function settled(t: TestContext, host: Host = createHost()): Promise<Started> {
  const started = start(t, {}, {}, host);
  await host.setSettings({});
  return started;
}

/** An error as Paseo or Node might raise it: the canary in its message, and a code when given. */
const marked = (code?: string) => Object.assign(new Error(`something failed, ${CANARY}`), code === undefined ? {} : { code });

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
  assert.deepEqual(carrying(host, CANARY), [], "log lines with the canary");
  // The status the page shows is as before: the reason, no code.
  const { text: _text, ...status } = await host.rpc("switchboard.listener.status", {});
  assert.deepEqual(status, { state: "not-listening", reason: "apply-failed", code: null });
});

const on = (port: number) => ({ stage2Enabled: true, listenAddress: "127.0.0.1", listenPort: port });

for (const [what, code, logged] of [
  ["a plain code", "EACCES", "error (EACCES)"],
  ["a code that is not a plain word", `E ${CANARY}`, "error (Error)"],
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
    assert.deepEqual(carrying(host, CANARY), [], "log lines with the canary");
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
  assert.deepEqual(carrying(host, CANARY), [], "log lines with the canary");
});

// A settings RPC that fails logs the first 160 characters of the upstream error's message
// (`rpcText.failed`). Blocker in CODING_STANDARDS.md: a secret leaves the process. Whatever a Paseo error
// carries, here the service token, must not reach the log; request lines already carry no message, only
// `failureOf`.
const LEAK = `upstream diagnostic, token ${TOKEN}`;

const RPC_FAILURES: Array<{ rpc: string; breaks: string; fail(host: Host): void; message: string }> = [
  {
    rpc: "switchboard.lists",
    breaks: "providers.snapshot",
    fail: (host) => {
      host.paseo.providers.snapshot = async () => {
        throw new Error(LEAK);
      };
    },
    message: LEAK,
  },
  {
    rpc: "switchboard.pair-notes",
    breaks: "projects.list",
    fail: (host) => {
      host.paseo.projects.list = async () => {
        throw new Error(LEAK);
      };
    },
    message: LEAK,
  },
  {
    rpc: "switchboard.agent-schedules",
    breaks: "the settings read",
    fail: (host) => {
      host.fail.settingsRead = true;
    },
    // The fake's fixed message; it must not appear either.
    message: "settings read failed",
  },
];

for (const c of RPC_FAILURES) {
  test(`${c.rpc} with ${c.breaks} failing: the log line carries no part of the upstream message`, async (t) => {
    const { host } = start(t, {});
    await host.rpc("switchboard.token.set", { token: TOKEN });
    c.fail(host);
    await assert.rejects(host.rpc(c.rpc, {}));
    const leaked = host.logs.filter((line) => line.includes(c.message) || line.includes(TOKEN));
    assert.deepEqual(leaked, [], "log lines with the upstream message");
  });
}

test("the schedule list with the agent list failing: its log line carries no part of the upstream message", async (t) => {
  const { host } = start(t);
  host.paseo.agents.list = async () => {
    throw new Error(LEAK);
  };
  assert.equal(((await host.rpc("switchboard.schedules", {})) as { runsRead: boolean }).runsRead, false);
  assert.deepEqual(carrying(host, LEAK), [], "log lines with the upstream message");
});
