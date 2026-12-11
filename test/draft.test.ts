// #59: the settings page's typed values are one draft. Expected values come from the ticket: a field counts as
// changed only when its text differs from the saved value; a save writes only changed, valid fields over the values
// saved now; discard and save of one section leave the other edits unsaved.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  afterDiscard,
  afterSave,
  changedFields,
  limitField,
  limitFields,
  LISTENER_FIELDS,
  problemOf,
  saveDraft,
  shownText,
  withEdit,
  type Draft,
  type Field,
} from "../client/draft";

type Settings = Parameters<typeof changedFields>[1];

/** Saved settings as the page reads them: stage 2 on at 100.64.0.1:8787, 6 requests per hour, one project's rules. */
const SAVED: Settings = {
  schedules: [],
  pushLanguage: "en",
  stage2Enabled: true,
  listenAddress: "100.64.0.1",
  listenPort: 8787,
  agentAddress: null,
  allowSameProject: {},
  pairs: [],
  rateLimitPerHour: 6,
  agentSchedules: {
    alpha: { enabled: true, cap: 3, minIntervalMinutes: 30, maxExpiryDays: 30, allowed: [{ provider: "claude/opus", mode: "plan" }] },
  },
  silentConfirmed: {},
};

const NONE: Draft = {};

test("one typed field counts as changed; typing the saved value back is no change", () => {
  const typed = withEdit(NONE, SAVED, "listenPort", "9000");
  assert.deepEqual(changedFields(typed, SAVED), ["listenPort"]);
  assert.deepEqual(changedFields(withEdit(typed, SAVED, "listenPort", "8787"), SAVED), []);

  const cap = limitField("alpha", "cap");
  const capTyped = withEdit(NONE, SAVED, cap, "5");
  assert.deepEqual(changedFields(capTyped, SAVED), [cap]);
  assert.deepEqual(changedFields(withEdit(capTyped, SAVED, cap, "3"), SAVED), []);
});

test("a project without stage-3 rules starts from the defaults", () => {
  const cap = limitField("beta", "cap");
  assert.deepEqual(changedFields(withEdit(NONE, SAVED, cap, "3"), SAVED), []);
  assert.deepEqual(changedFields(withEdit(NONE, SAVED, cap, "4"), SAVED), [cap]);
});

test("a save writes only the changed fields over the values saved now; a value saved elsewhere meanwhile stays", () => {
  const cap = limitField("alpha", "cap");
  const draft = withEdit(withEdit(NONE, SAVED, "listenPort", "9000"), SAVED, cap, "5");
  // Saved elsewhere since the draft began: another rate, a switch, alpha's interval and its approved providers and modes.
  const now: Settings = {
    ...SAVED,
    rateLimitPerHour: 10,
    stage2Enabled: false,
    agentSchedules: {
      alpha: { enabled: false, cap: 3, minIntervalMinutes: 60, maxExpiryDays: 30, allowed: [] },
    },
  };
  const result = saveDraft(now, draft, changedFields(draft, now));
  assert.deepEqual(result.saved, ["listenPort", cap]);
  assert.deepEqual(result.refused, []);
  assert.deepEqual(result.next, {
    ...SAVED,
    listenPort: 9000,
    rateLimitPerHour: 10,
    stage2Enabled: false,
    agentSchedules: {
      alpha: { enabled: false, cap: 5, minIntervalMinutes: 60, maxExpiryDays: 30, allowed: [] },
    },
  });
});

test("a limit typed for a project without rules saves the defaults with that limit", () => {
  const interval = limitField("beta", "minIntervalMinutes");
  const result = saveDraft(SAVED, withEdit(NONE, SAVED, interval, "45"), [interval]);
  assert.deepEqual(result.next.agentSchedules.beta, { enabled: false, cap: 3, minIntervalMinutes: 45, maxExpiryDays: 30, allowed: [] });
  assert.deepEqual(result.next.agentSchedules.alpha, SAVED.agentSchedules.alpha);
});

test("an invalid port next to a valid rate: the rate is saved, the port is refused with its problem", () => {
  const draft = withEdit(withEdit(NONE, SAVED, "listenPort", "70000"), SAVED, "rateLimitPerHour", "12");
  const result = saveDraft(SAVED, draft, changedFields(draft, SAVED));
  assert.deepEqual(result.saved, ["rateLimitPerHour"]);
  assert.deepEqual(result.refused, ["listenPort"]);
  assert.deepEqual(result.next, { ...SAVED, rateLimitPerHour: 12 });
  assert.notEqual(problemOf("listenPort", "70000"), null);
  assert.equal(problemOf("rateLimitPerHour", "12"), null);
});

test("the checks used today: port 1 to 65535, rate 1 to 1000, cap 1 to 20, interval 5 to 10080 minutes, expiry 1 to 90 days", () => {
  const ranges: [Field, number, number][] = [
    ["listenPort", 1, 65535],
    ["rateLimitPerHour", 1, 1000],
    [limitField("alpha", "cap"), 1, 20],
    [limitField("alpha", "minIntervalMinutes"), 5, 10080],
    [limitField("alpha", "maxExpiryDays"), 1, 90],
  ];
  for (const [field, min, max] of ranges) {
    for (const ok of [String(min), String(max), ` ${max} `]) assert.equal(problemOf(field, ok), null, `${field} ${ok}`);
    for (const bad of [String(min - 1), String(max + 1), "1.5", "abc"]) assert.notEqual(problemOf(field, bad), null, `${field} ${bad}`);
  }
  // Only the port may be empty (not set); the address is checked on the server.
  assert.equal(problemOf("listenPort", ""), null);
  assert.notEqual(problemOf("rateLimitPerHour", ""), null);
  assert.notEqual(problemOf(limitField("alpha", "cap"), " "), null);
  assert.equal(problemOf("listenAddress", "anything"), null);
});

test("the address for agents: empty or a plain http or https origin; it is saved trimmed, and empty saves null", () => {
  for (const ok of ["", " ", "http://127.0.0.1:8787", "https://switchboard.example.com", " https://example.com:8443 "]) {
    assert.equal(problemOf("agentAddress", ok), null, ok);
  }
  for (const bad of ["example.com", "ftp://example.com", "http://user:pw@example.com", "https://example.com/path", "https://example.com/?q"]) {
    assert.notEqual(problemOf("agentAddress", bad), null, bad);
  }
  assert.ok(LISTENER_FIELDS.includes("agentAddress"));
  const set = saveDraft(SAVED, withEdit(NONE, SAVED, "agentAddress", " https://example.com "), LISTENER_FIELDS);
  assert.equal(set.next.agentAddress, "https://example.com");
  const cleared = saveDraft(set.next, withEdit(NONE, set.next, "agentAddress", ""), LISTENER_FIELDS);
  assert.equal(cleared.next.agentAddress, null);
});

test("after a save of one section, the other edits and a refused value stay unsaved", () => {
  const cap = limitField("alpha", "cap");
  let draft = withEdit(NONE, SAVED, "listenPort", "9000");
  draft = withEdit(draft, SAVED, "rateLimitPerHour", "0");
  draft = withEdit(draft, SAVED, cap, "5");
  const result = saveDraft(SAVED, draft, LISTENER_FIELDS);
  assert.deepEqual(result.saved, ["listenPort"]);
  assert.deepEqual(result.refused, ["rateLimitPerHour"]);
  const after = afterSave(draft, result.saved);
  const now = result.next;
  assert.deepEqual(changedFields(after, now), ["rateLimitPerHour", cap]);
  assert.equal(shownText(after, now, "listenPort"), "9000");
  assert.equal(shownText(after, now, "rateLimitPerHour"), "0");
  assert.equal(shownText(after, now, cap), "5");
});

test("a discard of one section shows the values saved now in its fields; the other sections' edits stay", () => {
  const cap = limitField("alpha", "cap");
  const draft = withEdit(withEdit(withEdit(NONE, SAVED, "listenPort", "9000"), SAVED, "rateLimitPerHour", "12"), SAVED, cap, "5");
  // The port was saved elsewhere since the draft began.
  const now: Settings = { ...SAVED, listenPort: 8800 };
  const after = afterDiscard(draft, LISTENER_FIELDS);
  assert.deepEqual(changedFields(after, now), [cap]);
  assert.equal(shownText(after, now, "listenPort"), "8800");
  assert.equal(shownText(after, now, "rateLimitPerHour"), "6");
  assert.equal(shownText(after, now, cap), "5");
  // Discarding alpha's limits leaves the listener's edits.
  assert.deepEqual(changedFields(afterDiscard(draft, limitFields("alpha")), now), ["listenPort", "rateLimitPerHour"]);
});

test("a reload under the draft keeps the typed text on top of the reloaded values", () => {
  const draft = withEdit(NONE, SAVED, "listenPort", "9000");
  const reloaded: Settings = { ...SAVED, listenPort: 8800, listenAddress: "100.64.0.2" };
  assert.deepEqual(changedFields(draft, reloaded), ["listenPort"]);
  assert.equal(shownText(draft, reloaded, "listenPort"), "9000");
  assert.equal(shownText(draft, reloaded, "listenAddress"), "100.64.0.2");
});

test("an empty address or port saves as not set; the address is trimmed and not checked here", () => {
  const draft = withEdit(withEdit(NONE, SAVED, "listenAddress", " not-an-address "), SAVED, "listenPort", "");
  const result = saveDraft(SAVED, draft, changedFields(draft, SAVED));
  assert.deepEqual(result.saved, ["listenAddress", "listenPort"]);
  assert.equal(result.next.listenAddress, "not-an-address");
  assert.equal(result.next.listenPort, null);
  assert.equal(saveDraft(SAVED, withEdit(NONE, SAVED, "listenAddress", "  "), ["listenAddress"]).next.listenAddress, null);
});
