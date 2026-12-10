// The thread overview's rows on the settings page: GLOSSARY "Thread overview". Per thread the two projects,
// a pill for the message agent's state, and a hint with the age, the replies left, done, and the origin agent
// when it is not open.
import { test } from "node:test";
import assert from "node:assert/strict";
import { threadHint, threadLabel, threadPill } from "../client/draft";

const ROW = {
  agentId: "created-1",
  fromProject: { id: "prj_aaaaaaaaaaaaaaaa", name: "Alpha" },
  toProject: { id: "prj_bbbbbbbbbbbbbbbb", name: "Beta" },
  fromAgent: "agent-1",
  created: "2026-12-05T10:00:00.000Z",
  repliesLeft: 4,
  done: false,
  state: "waiting" as const,
  origin: "open" as const,
};
const NOW = new Date("2026-12-05T13:30:00.000Z");

test("the label names both projects, by ID when Paseo no longer lists one", () => {
  assert.equal(threadLabel(ROW), "Alpha → Beta");
  assert.equal(threadLabel({ ...ROW, toProject: { id: "prj_bbbbbbbbbbbbbbbb", name: null } }), "Alpha → prj_bbbbbbbbbbbbbbbb");
});

test("the pill: working and done in green, waiting in yellow, error in red, archived muted", () => {
  const expected = {
    working: { tone: "success", label: "Working" },
    waiting: { tone: "warning", label: "Waiting" },
    done: { tone: "success", label: "Done" },
    error: { tone: "danger", label: "Error" },
    archived: { tone: "muted", label: "Archived" },
  } as const;
  for (const [state, pill] of Object.entries(expected)) assert.deepEqual(threadPill(state as keyof typeof expected), pill, state);
});

test("the hint: age, replies left, done when the pill does not say it, and the origin agent unless it is open", () => {
  assert.equal(threadHint(ROW, NOW), "Started 3 h ago, 4 replies left.");
  assert.equal(threadHint({ ...ROW, created: "2026-12-05T13:29:00.000Z", repliesLeft: 1 }, NOW), "Started 1 min ago, 1 reply left.");
  assert.equal(threadHint({ ...ROW, created: "2026-12-03T10:00:00.000Z", repliesLeft: 0 }, NOW), "Started 2 days ago, no replies left.");
  assert.equal(threadHint({ ...ROW, state: "archived", done: true, origin: "archived" }, NOW), "Started 3 h ago, 4 replies left, marked done, sender archived.");
  assert.equal(threadHint({ ...ROW, state: "done", done: true, origin: "gone" }, NOW), "Started 3 h ago, 4 replies left, sender gone.");
  assert.equal(threadHint({ ...ROW, origin: "unknown" }, NOW), "Started 3 h ago, 4 replies left, sender unknown.");
});
