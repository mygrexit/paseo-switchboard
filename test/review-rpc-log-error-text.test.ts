// Review reproduction (Codex blocker 3): a settings RPC that fails logs the first 160 characters of
// the upstream error's message (`rpcText.failed`). CLAUDE.md: error texts free of secrets. Whatever a
// Paseo error carries, here the service token, must not reach the log; request lines already carry no
// message, only `failureOf`.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Host } from "./harness";
import { TOKEN, start } from "./stage2";

const LEAK = `upstream diagnostic, token ${TOKEN}`;

const cases: Array<{ rpc: string; breaks: string; fail(host: Host): void; message: string }> = [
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
    rpc: "switchboard.seen-schedules",
    breaks: "agents.list",
    fail: (host) => {
      host.paseo.agents.list = async () => {
        throw new Error(LEAK);
      };
    },
    message: LEAK,
  },
  {
    rpc: "switchboard.schedule-notes",
    breaks: "the settings read",
    fail: (host) => {
      host.fail.settingsRead = true;
    },
    // The fake's fixed message; it must not appear either.
    message: "settings read failed",
  },
];

for (const c of cases) {
  test(`${c.rpc} with ${c.breaks} failing: the log line carries no part of the upstream message`, async (t) => {
    const { host } = start(t, {});
    await host.rpc("switchboard.token.set", { token: TOKEN });
    c.fail(host);
    await assert.rejects(host.rpc(c.rpc, {}));
    const leaked = host.logs.filter((line) => line.includes(c.message) || line.includes(TOKEN));
    assert.deepEqual(leaked, [], "log lines with the upstream message");
  });
}
