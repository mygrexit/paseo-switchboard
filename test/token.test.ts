// The service token: spec #1 "Settings document" (the token is not part of it) and ticket #4. The
// settings screen sets and replaces it through a plugin RPC; only its SHA-256 hash is stored, in the
// private folder; the screen learns only "set / not set".
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { createHost } from "./harness";
import { TOKEN, assertNoSecrets, dataDir, sha256, start } from "./stage2";

const hashFile = (host: ReturnType<typeof createHost>) => join(dataDir(host), "token-sha256");

test("no service token is set at first", async (t) => {
  const { host } = start(t);
  assert.deepEqual(await host.rpc("switchboard.token.status", {}), { set: false, usable: true });
});

test("setting the token stores only its SHA-256 hash in the private folder, 0600", async (t) => {
  const { host } = start(t);
  assert.deepEqual(await host.rpc("switchboard.token.set", { token: TOKEN }), { set: true });
  assert.equal(readFileSync(hashFile(host), "utf8"), sha256(TOKEN));
  assert.equal(lstatSync(hashFile(host)).mode & 0o777, 0o600);
  for (const name of readdirSync(dataDir(host))) {
    assert.ok(!readFileSync(join(dataDir(host), name), "utf8").includes(TOKEN), `${name} holds the token`);
  }
  assert.deepEqual(await host.rpc("switchboard.token.status", {}), { set: true, usable: true });
});

test("setting a new token replaces the old one", async (t) => {
  const { host } = start(t);
  await host.rpc("switchboard.token.set", { token: TOKEN });
  await host.rpc("switchboard.token.set", { token: "the-next-token" });
  assert.equal(readFileSync(hashFile(host), "utf8"), sha256("the-next-token"));
});

test("the token is never returned or logged", async (t) => {
  const { host } = start(t);
  const outputs = [
    await host.rpc("switchboard.token.status", {}),
    await host.rpc("switchboard.token.set", { token: TOKEN }),
    await host.rpc("switchboard.token.status", {}),
  ];
  assertNoSecrets(host, [TOKEN, sha256(TOKEN)], outputs.map((o) => JSON.stringify(o)));
});

test("an empty or blank token is refused and nothing is stored", async (t) => {
  const { host } = start(t);
  await assert.rejects(host.rpc("switchboard.token.set", { token: "" }));
  await assert.rejects(host.rpc("switchboard.token.set", { token: "   " }));
  assert.equal(existsSync(hashFile(host)), false);
});

test("a restart keeps the token set", async (t) => {
  const first = start(t);
  await first.host.rpc("switchboard.token.set", { token: TOKEN });
  await first.stop();
  first.host.restoreConsole();
  const { host } = start(t, {}, { env: { PASEO_HOME: first.host.dir } });
  assert.deepEqual(await host.rpc("switchboard.token.status", {}), { set: true, usable: true });
});

test("with the private folder refused, the token cannot be set and the screen is told so", async (t) => {
  const host = createHost();
  mkdirSync(join(host.dir, "plugin-data"), { mode: 0o700 });
  symlinkSync(join(host.dir, "nowhere"), dataDir(host));
  start(t, {}, {}, host);
  assert.deepEqual(await host.rpc("switchboard.token.status", {}), { set: false, usable: false });
  await assert.rejects(host.rpc("switchboard.token.set", { token: TOKEN }), /private folder/);
  assert.equal(existsSync(join(host.dir, "nowhere")), false);
  assertNoSecrets(host, [TOKEN]);
});
