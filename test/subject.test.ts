// The subject of a message: GLOSSARY "Subject" and "Message agent". An optional `subject` in POST /message becomes
// the message agent's title "<sender project>: <subject>", cleaned to one line and cut to 60 characters at a word
// boundary; without one the title stays "Message from <sender project>". It is never framed, stored or logged. Every
// message agent carries the fixed label `switchboard=message` next to `switchboard.from-project`.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import type { FakeProject } from "./harness";
import { TOKEN, addAgent, assertNoSecrets, badgeOf, freePort, send, start } from "./stage2";

const ALPHA: FakeProject = { projectId: "prj_aaaaaaaaaaaaaaaa", name: "Alpha", rootPath: "/projects/alpha" };
const BETA: FakeProject = { projectId: "prj_bbbbbbbbbbbbbbbb", name: "Beta", rootPath: "/projects/beta" };
const A_TO_B = { fromProject: ALPHA.projectId, toProject: BETA.projectId, provider: "claude", model: "opus", mode: "plan" };

async function ready(t: TestContext) {
  const port = await freePort();
  const settings = { stage2Enabled: true, listenAddress: "127.0.0.1", listenPort: port, pairs: [A_TO_B] };
  const { host } = start(t, settings);
  await host.setSettings(settings);
  await host.rpc("switchboard.token.set", { token: TOKEN });
  for (const project of [ALPHA, BETA]) host.projects.set(project.projectId, project);
  addAgent(host, "agent-1", { id: ALPHA.projectId, name: ALPHA.name });
  const headers = {
    "content-type": "application/json",
    authorization: `Bearer ${TOKEN}`,
    "x-switchboard-agent": "agent-1",
    "x-switchboard-badge": badgeOf(host, "agent-1"),
  };
  const message = (body: Record<string, unknown>) => send(port, { headers, body: JSON.stringify({ to: "Beta", text: "Please check.", ...body }) });
  const creates = () => host.ops("agent.create").map((c) => c.arg as { title: string; labels: Record<string, string> });
  const prompts = () => host.ops("agent.send").map((c) => (c.arg as { text: string }).text);
  return { host, message, creates, prompts };
}

/** The title a message with `subject` gets, after a 202. */
async function titleFor(t: TestContext, subject: unknown): Promise<string> {
  const { message, creates } = await ready(t);
  assert.equal((await message({ subject })).status, 202);
  return creates()[0]!.title;
}

test("a subject becomes the title after the sender's project name; both labels are set", async (t) => {
  const { message, creates } = await ready(t);
  assert.equal((await message({ subject: "Invoice March check" })).status, 202);
  assert.equal(creates()[0]!.title, "Alpha: Invoice March check");
  assert.deepEqual(creates()[0]!.labels, { "switchboard.from-project": ALPHA.projectId, switchboard: "message" });
});

test("without a subject the title stays as before, with both labels", async (t) => {
  const { message, creates } = await ready(t);
  assert.equal((await message({})).status, 202);
  assert.equal(creates()[0]!.title, "Message from Alpha");
  assert.deepEqual(creates()[0]!.labels, { "switchboard.from-project": ALPHA.projectId, switchboard: "message" });
});

test("a subject that is not a string, null included, is a bad body and starts no agent", async (t) => {
  const { message, creates } = await ready(t);
  for (const subject of [null, 7, true, ["a"], { a: 1 }]) {
    assert.equal((await message({ subject })).status, 400, JSON.stringify(subject));
  }
  assert.equal(creates().length, 0);
});

test("whitespace, line breaks, control and bidi characters become one space; an empty subject counts as absent", async (t) => {
  const [lineSep, paraSep, bell, rlo] = [0x2028, 0x2029, 0x07, 0x202e].map((c) => String.fromCodePoint(c));
  assert.equal(await titleFor(t, `  Rechnung\n\r${lineSep}prüfen\t${bell} ${rlo}bitte  `), "Alpha: Rechnung prüfen bitte");
  assert.equal(await titleFor(t, ` \n\t${paraSep} `), "Message from Alpha");
});

test("over 60 characters, a subject is cut at the last space within the first 60 and gets …", async (t) => {
  // 60 characters: kept whole.
  const sixty = "abcdefghij ".repeat(5) + "abcde";
  assert.equal(sixty.length, 60);
  assert.equal(await titleFor(t, sixty), `Alpha: ${sixty}`);
  // A space as the 60th character: the word before it is kept whole.
  const edge = `abc ${"d".repeat(55)} ef`;
  assert.equal(await titleFor(t, edge), `Alpha: abc ${"d".repeat(55)}…`);
  // 65 characters: the last space within the first 60 is after the fifth word.
  const long = "abcdefghij ".repeat(5) + "abcdefghij";
  assert.equal(await titleFor(t, long), `Alpha: ${"abcdefghij ".repeat(4)}abcdefghij…`);
  // One word without a space: cut after 59 characters, counted in code points.
  assert.equal(await titleFor(t, "x".repeat(80)), `Alpha: ${"x".repeat(59)}…`);
  assert.equal(await titleFor(t, "😀".repeat(61)), `Alpha: ${"😀".repeat(59)}…`);
});

test("the subject is not framed into the message agent's prompt and not logged", async (t) => {
  const { host, message, prompts } = await ready(t);
  const subject = "Quarterly figures unique-subject-words";
  assert.equal((await message({ subject })).status, 202);
  assert.ok(!prompts()[0]!.includes("unique-subject-words"), "the subject is not in the prompt");
  assertNoSecrets(host, ["unique-subject-words"]);
});
