// #2: in a project's dialog, each pair rule shows at a glance whether it takes effect now. Expected values come
// from the issue: an allowed rule that works is marked active (green); one that cannot work (stage 2 off, rule
// incomplete, own-project switch off, listener not listening, a note on the rule) is marked differently, with
// the reason.
import { test } from "node:test";
import assert from "node:assert/strict";
import { pairRuleState, type Known } from "../client/draft";

type Settings = Parameters<typeof pairRuleState>[0];

const ALPHA = "prj_aaaaaaaaaaaaaaaa";
const BETA = "prj_bbbbbbbbbbbbbbbb";
const A_TO_B = { fromProject: ALPHA, toProject: BETA, provider: "claude", model: "opus", mode: "plan", archiveWhenDone: false };

const SAVED: Settings = {
  schedules: [],
  pushLanguage: "en",
  stage2Enabled: true,
  listenAddress: "127.0.0.1",
  listenPort: 8787,
  agentAddress: null,
  allowSameProject: {},
  pairs: [A_TO_B],
  rateLimitPerHour: 6,
  agentSchedules: {},
  silentConfirmed: {},
};

const LISTENING: Known<"listening" | "not-listening" | "off"> = { state: "read", value: "listening" };
const NO_NOTES: Known<string[]> = { state: "read", value: [] };

test("an allowed rule while stage 2 listens and the rule has no note is active, in the success tone", () => {
  assert.deepEqual(pairRuleState(SAVED, A_TO_B, LISTENING, NO_NOTES), { tone: "success", label: "Active", reason: null });
});

test("with stage 2 off every rule is off, in the muted tone", () => {
  assert.deepEqual(pairRuleState({ ...SAVED, stage2Enabled: false }, A_TO_B, LISTENING, NO_NOTES), {
    tone: "muted",
    label: "Off",
    reason: "Messages between projects are off.",
  });
});

test("a rule that allows nothing is not active, in the warning tone, with the reason", () => {
  const self = { ...A_TO_B, toProject: ALPHA };
  const cases: Array<[string, Settings, typeof A_TO_B, string]> = [
    ["own-project switch off", { ...SAVED, pairs: [self] }, self, "Messages within the project are switched off."],
    ["two rules for one pair", { ...SAVED, pairs: [A_TO_B, { ...A_TO_B, model: "sonnet" }] }, A_TO_B, "This pair has more than one rule, so none applies; remove one."],
    ["an empty model", { ...SAVED, pairs: [{ ...A_TO_B, model: "" }] }, { ...A_TO_B, model: "" }, "The rule is incomplete."],
  ];
  for (const [what, values, rule, reason] of cases) {
    assert.deepEqual(pairRuleState(values, rule, LISTENING, NO_NOTES), { tone: "warning", label: "Not active", reason }, what);
  }
});

test("a rule within the project with its switch on is active", () => {
  const self = { ...A_TO_B, toProject: ALPHA };
  const values = { ...SAVED, pairs: [self], allowSameProject: { [ALPHA]: true } };
  assert.equal(pairRuleState(values, self, LISTENING, NO_NOTES).label, "Active");
});

test("a listener that does not listen makes every rule not active", () => {
  for (const value of ["not-listening", "off"] as const) {
    assert.deepEqual(pairRuleState(SAVED, A_TO_B, { state: "read", value }, NO_NOTES), {
      tone: "warning",
      label: "Not active",
      reason: "The listener is not listening.",
    });
  }
});

test("a note on the rule makes it not active; the note itself is shown as the row's error", () => {
  assert.deepEqual(pairRuleState(SAVED, A_TO_B, LISTENING, { state: "read", value: ["Paseo does not offer this model."] }), {
    tone: "warning",
    label: "Not active",
    reason: null,
  });
});

test("while a status is read the rule is being checked; a status that could not be read leaves it unknown", () => {
  assert.deepEqual(pairRuleState(SAVED, A_TO_B, { state: "reading" }, NO_NOTES), { tone: "muted", label: "Checking", reason: null });
  assert.deepEqual(pairRuleState(SAVED, A_TO_B, LISTENING, { state: "reading" }), { tone: "muted", label: "Checking", reason: null });
  assert.deepEqual(pairRuleState(SAVED, A_TO_B, { state: "failed" }, NO_NOTES), {
    tone: "muted",
    label: "Unknown",
    reason: "The listener status could not be read.",
  });
  assert.deepEqual(pairRuleState(SAVED, A_TO_B, LISTENING, { state: "failed" }), {
    tone: "muted",
    label: "Unknown",
    reason: "The rule could not be checked.",
  });
});
