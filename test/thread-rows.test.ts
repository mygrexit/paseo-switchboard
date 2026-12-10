// The threads screen's rows: GLOSSARY "Threads screen". Open threads first (those in error first, then newest
// first), finished ones (archived or done) apart; per thread the title, the two projects, a pill for the message
// agent's state, and a hint with the age, the replies left, done when the pill does not say it, and the origin agent
// unless it is open. Texts in English through Paseo's plugin translations.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PluginTranslationRuntime } from "@getpaseo/plugin/client/host";
import { threadGroups, threadLegend, threadTexts, threadView, type ThreadSay } from "../client/draft";

const ROW = {
  agentId: "created-1",
  title: "Alpha: Invoice check" as string | null,
  fromProject: { id: "prj_aaaaaaaaaaaaaaaa", name: "Alpha" as string | null },
  toProject: { id: "prj_bbbbbbbbbbbbbbbb", name: "Beta" as string | null },
  fromAgent: "agent-1",
  created: "2026-12-05T10:00:00.000Z",
  repliesLeft: 4,
  done: false,
  state: "waiting" as "working" | "waiting" | "done" | "error" | "archived",
  origin: "open" as "open" | "archived" | "gone" | "unknown",
};
const NOW = new Date("2026-12-05T13:30:00.000Z");

/** The screen's texts in the app language `locale`, as Paseo's runtime resolves them. */
function sayIn(locale: string): ThreadSay {
  const runtime = new PluginTranslationRuntime({ getLocale: () => locale, subscribe: () => () => {} });
  return (key, ...args) => runtime.t(threadTexts, key, ...args);
}
const say = sayIn("en");

test("open threads first, those in error first and then newest first; archived or done and at rest are finished", () => {
  const rows = [
    { ...ROW, agentId: "old-waiting", created: "2026-12-04T10:00:00.000Z" },
    { ...ROW, agentId: "new-working", state: "working" as const, created: "2026-12-05T12:00:00.000Z" },
    { ...ROW, agentId: "old-error", state: "error" as const, created: "2026-12-03T10:00:00.000Z" },
    { ...ROW, agentId: "archived", state: "archived" as const },
    { ...ROW, agentId: "done", state: "done" as const, done: true },
    // Marked done, but its agent works again or failed since: still open.
    { ...ROW, agentId: "done-but-running", state: "working" as const, done: true, created: "2026-12-05T11:00:00.000Z" },
    { ...ROW, agentId: "done-but-error", state: "error" as const, done: true, created: "2026-12-05T11:30:00.000Z" },
  ];
  const groups = threadGroups(rows);
  assert.deepEqual(groups.open.map((r) => r.agentId), ["done-but-error", "old-error", "new-working", "done-but-running", "old-waiting"]);
  assert.deepEqual(groups.finished.map((r) => r.agentId), ["archived", "done"]);
});

test("a row: the title, both projects by name or ID, and the pill per state", () => {
  const view = threadView(ROW, NOW, say);
  assert.equal(view.heading, "Alpha: Invoice check");
  assert.equal(view.route, "Alpha → Beta");
  assert.equal(threadView({ ...ROW, title: null }, NOW, say).heading, "(no title)");
  assert.equal(threadView({ ...ROW, toProject: { id: "prj_bbbbbbbbbbbbbbbb", name: null } }, NOW, say).route, "Alpha → prj_bbbbbbbbbbbbbbbb");
  const pills = {
    working: { tone: "success", label: "Working" },
    waiting: { tone: "warning", label: "Idle" },
    done: { tone: "success", label: "Done" },
    error: { tone: "danger", label: "Failed" },
    archived: { tone: "muted", label: "Archived" },
  } as const;
  for (const [state, pill] of Object.entries(pills)) {
    assert.deepEqual(threadView({ ...ROW, state: state as keyof typeof pills }, NOW, say).pill, pill, state);
  }
});

test("the hint: age, replies left, done when the pill does not say it, and the origin agent unless it is open", () => {
  const hint = (over: Partial<typeof ROW>) => threadView({ ...ROW, ...over }, NOW, say).hint;
  assert.equal(hint({}), "3 h ago · 4 replies left");
  assert.equal(hint({ created: "2026-12-05T13:29:00.000Z", repliesLeft: 1 }), "1 min ago · 1 reply left");
  assert.equal(hint({ created: "2026-12-04T13:00:00.000Z", repliesLeft: 0 }), "1 day ago · no replies left");
  assert.equal(hint({ created: "2026-12-03T10:00:00.000Z" }), "2 days ago · 4 replies left");
  assert.equal(hint({ state: "archived", done: true, origin: "archived" }), "3 h ago · 4 replies left · marked done · sender archived");
  assert.equal(hint({ state: "done", done: true, origin: "gone" }), "3 h ago · 4 replies left · sender gone");
  assert.equal(hint({ origin: "unknown" }), "3 h ago · 4 replies left · sender unknown");
});

test("in an app language Switchboard has no texts for, the screen speaks English", () => {
  assert.equal(threadView(ROW, NOW, sayIn("fr")).hint, "3 h ago · 4 replies left");
});

test("the legend: each state's word and what it means, in the order of a thread's life", () => {
  assert.deepEqual(threadLegend(say), [
    { tone: "success", label: "Working", meaning: "The agent is working on the message or a reply." },
    { tone: "warning", label: "Idle", meaning: "The agent stopped and has not marked the thread done. Open it to see where it stands." },
    { tone: "success", label: "Done", meaning: "The agent marked its last reply as done." },
    { tone: "danger", label: "Failed", meaning: "The agent's last turn failed. Open it to see why." },
    { tone: "muted", label: "Archived", meaning: "The agent is archived; it can still be opened." },
  ]);
});
