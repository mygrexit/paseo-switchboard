// The schedule list's rows on the settings page: GLOSSARY "Schedule list" and "Cadence in words". Per schedule its
// name and project, its rhythm in words (times in the schedule's time zone, named unless it is the device's), its last
// run with its result, and its next run or paused or finished; and the enabled IDs Paseo's list does not show. Texts in
// English through Paseo's plugin translations.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PluginTranslationRuntime } from "@getpaseo/plugin/client/host";
import {
  CONFIRM_FACTS,
  cadenceInWords,
  confirmSilent,
  doubtedSchedules,
  pushChange,
  scheduleDoubt,
  scheduleTexts,
  scheduleView,
  scheduleEnabled,
  scheduleWaiting,
  switchSchedule,
  waitingView,
  unlistedIds,
  type ScheduleSay,
} from "../client/draft";

const BERLIN = "Europe/Berlin";

type ScheduleListRow = Parameters<typeof scheduleView>[0];

const ROW: ScheduleListRow = {
  id: "0a1b2c3d",
  name: "status report",
  agent: false,
  project: { id: "prj_aaaaaaaaaaaaaaaa", name: "Alpha" },
  cron: "0 9,12,17 * * *",
  timezone: BERLIN,
  everyMs: null,
  status: "active",
  nextRunAt: "2026-12-05T16:00:00.000Z",
  lastRun: { at: "2026-12-05T11:00:00.000Z", result: "report" },
  recent: ["report"],
  lastSilentAt: null,
};
const NOW = new Date("2026-12-05T13:00:00.000Z");

const runtime = new PluginTranslationRuntime({ getLocale: () => "en", subscribe: () => () => {} });
const say: ScheduleSay = (key, ...args) => runtime.t(scheduleTexts, key, ...args);

type Settings = Parameters<typeof scheduleDoubt>[1];
/** Settings with `ROW` enabled and nothing confirmed. */
const VALUES: Settings = {
  schedules: [{ scheduleId: ROW.id, push: true }],
  pushLanguage: "en",
  stage2Enabled: false,
  listenAddress: null,
  listenPort: null,
  agentAddress: null,
  allowSameProject: {},
  pairs: [],
  rateLimitPerHour: 6,
  agentSchedules: {},
  silentConfirmed: {},
};
const OFF: Settings = { ...VALUES, schedules: [] };
/** `ROW` with the results of its newest runs `recent`, newest first, the newest started at `ROW.lastRun.at`. */
const runs = (...recent: ScheduleListRow["recent"]): ScheduleListRow => ({ ...ROW, recent });
const FIVE_REPORTS = runs("report", "report", "report", "report", "report");
const SILENT_DOUBT = {
  text: "The last 5 runs all had news. If one had nothing new, open this schedule in Paseo and add the sentence below to its prompt.",
  confirm: true,
};

/** The words for cron `cron` in the schedule's zone `timezone`, on a device in `device`. */
const cronWords = (cron: string, timezone: string | null = BERLIN, device = BERLIN) =>
  cadenceInWords({ cron, timezone, everyMs: null }, device, say);

test("fixed minutes and hours: daily, on weekdays, on weekends, on named days", () => {
  assert.equal(cronWords("0 9,12,17 * * *"), "daily at 9:00, 12:00 and 17:00");
  assert.equal(cronWords("0 17,9,12 * * *"), "daily at 9:00, 12:00 and 17:00");
  assert.equal(cronWords("0 8 * * 1-5"), "on weekdays at 8:00");
  assert.equal(cronWords("30 10 * * 0,6"), "on weekends at 10:30");
  assert.equal(cronWords("30 10 * * 6,7"), "on weekends at 10:30");
  assert.equal(cronWords("5 9 * * 1,4"), "on Monday and Thursday at 9:05");
  assert.equal(cronWords("0 7 * * 0,3,5"), "on Wednesday, Friday and Sunday at 7:00");
  assert.equal(cronWords("0 9 * * 0-6"), "daily at 9:00");
});

test("fixed days of the month: monthly on one day, else on the days of each month", () => {
  assert.equal(cronWords("0 7 1 * *"), "monthly on day 1 at 7:00");
  assert.equal(cronWords("0 7 15,1 * *"), "on days 1 and 15 of each month at 7:00");
});

test("every hour at a minute, every N minutes, every N hours, every minute", () => {
  assert.equal(cronWords("5 * * * *"), "every hour at :05");
  assert.equal(cronWords("*/15 * * * *"), "every 15 minutes");
  assert.equal(cronWords("0 */2 * * *"), "every 2 hours");
  assert.equal(cronWords("* * * * *"), "every minute");
  assert.equal(cronWords("*/1 * * * *"), "every minute");
  assert.equal(cronWords("0 */6 * * *"), "every 6 hours");
});

test("a step that does not divide the hour or the day is no even rhythm: cron starts it again each hour or day", () => {
  assert.equal(cronWords("*/7 * * * *", BERLIN, "UTC"), "cron */7 * * * * (Europe/Berlin)");
  assert.equal(cronWords("0 */5 * * *", BERLIN, "UTC"), "cron 0 */5 * * * (Europe/Berlin)");
});

test("an interval cadence in hours or minutes", () => {
  const every = (everyMs: number) => cadenceInWords({ cron: null, timezone: null, everyMs }, BERLIN, say);
  assert.equal(every(30 * 60_000), "every 30 minutes");
  assert.equal(every(2 * 60 * 60_000), "every 2 hours");
  assert.equal(every(60 * 60_000), "every hour");
  assert.equal(every(90 * 60_000), "every 90 minutes");
  assert.equal(every(60_000), "every minute");
});

test("any other cron expression as cron, with its time zone", () => {
  for (const cron of ["0 9 * 1 *", "0 9 1 * 1", "0,30 9 * * *", "0 9-17 * * *", "*/15 9-17 * * *", "0 9 L * *", "0 0 9 * * *"]) {
    assert.equal(cronWords(cron, BERLIN, "UTC"), `cron ${cron} (Europe/Berlin)`, cron);
  }
});

test("the time zone in brackets unless it is the device's, UTC without one; not for rhythms without a time of day", () => {
  assert.equal(cronWords("0 8 * * 1-5", BERLIN, "UTC"), "on weekdays at 8:00 (Europe/Berlin)");
  assert.equal(cronWords("0 8 * * 1-5", null, BERLIN), "on weekdays at 8:00 (UTC)");
  assert.equal(cronWords("0 8 * * 1-5", null, "UTC"), "on weekdays at 8:00");
  assert.equal(cronWords("*/15 * * * *", BERLIN, "UTC"), "every 15 minutes");
  assert.equal(cronWords("5 * * * *", BERLIN, "UTC"), "every hour at :05");
});

test("a row: the name and the project, the rhythm, the last run with its result and the next run", () => {
  assert.deepEqual(scheduleView(ROW, NOW, BERLIN, say), {
    heading: "status report · in Alpha",
    hint: "daily at 9:00, 12:00 and 17:00 · last run 2 h ago: report · next run in 3 h",
  });
});

test("a row's heading: the ID without a name, the project's ID without its name, no project without one", () => {
  assert.equal(scheduleView({ ...ROW, name: null }, NOW, BERLIN, say).heading, "0a1b2c3d · in Alpha");
  assert.equal(scheduleView({ ...ROW, project: { id: "prj_b", name: null } }, NOW, BERLIN, say).heading, "status report · in prj_b");
  assert.equal(scheduleView({ ...ROW, project: null }, NOW, BERLIN, say).heading, "status report");
});

test("a row's last run: each result, none known, not run yet", () => {
  const last = (lastRun: ScheduleListRow["lastRun"]) => scheduleView({ ...ROW, lastRun }, NOW, BERLIN, say).hint.split(" · ")[1];
  const at = "2026-12-05T12:55:00.000Z";
  assert.equal(last({ at, result: "report" }), "last run 5 min ago: report");
  assert.equal(last({ at, result: "nothing" }), "last run 5 min ago: nothing new");
  assert.equal(last({ at, result: "running" }), "last run 5 min ago: running");
  assert.equal(last({ at, result: "error" }), "last run 5 min ago: error");
  assert.equal(last({ at: "2026-12-03T12:00:00.000Z", result: null }), "last run 2 days ago");
  assert.equal(last(null), "not run yet");
});

test("a row's next run: in minutes, hours or days; paused or finished as Paseo's status says; an agent schedule says so", () => {
  const next = (over: Partial<ScheduleListRow>) => scheduleView({ ...ROW, ...over }, NOW, BERLIN, say).hint.split(" · ").slice(2).join(" · ");
  assert.equal(next({ nextRunAt: "2026-12-05T13:20:00.000Z" }), "next run in 20 min");
  assert.equal(next({ nextRunAt: "2026-12-06T14:00:00.000Z" }), "next run in 1 day");
  assert.equal(next({ nextRunAt: "2026-12-05T12:59:00.000Z" }), "next run due");
  assert.equal(next({ status: "paused" }), "schedule paused");
  assert.equal(next({ status: "completed", nextRunAt: null }), "schedule finished");
  assert.equal(next({ nextRunAt: null }), "");
  assert.equal(next({ agent: true }), "next run in 3 h · set up by an agent");
});

test("a row without a rhythm Switchboard can tell leaves it out", () => {
  const view = scheduleView({ ...ROW, cron: null, everyMs: null }, NOW, BERLIN, say);
  assert.equal(view.hint, "last run 2 h ago: report · next run in 3 h");
});

test("the enabled IDs Paseo's list does not show, each once, in the settings' order; blank IDs left out", () => {
  assert.deepEqual(unlistedIds(["b", "0a1b2c3d", "Daily build check", "b", " "], [ROW]), ["b", "Daily build check"]);
});

test("a doubt about silent once all five newest runs of an enabled schedule reported", () => {
  assert.deepEqual(scheduleDoubt(FIVE_REPORTS, VALUES, NOW, say), SILENT_DOUBT);
  assert.equal(scheduleDoubt(runs("report", "report", "report", "report"), VALUES, NOW, say), null);
  assert.equal(scheduleDoubt(runs("report", "report", "nothing", "report", "report"), VALUES, NOW, say), null);
  assert.equal(scheduleDoubt(runs("report", "report", "report", "report", "running"), VALUES, NOW, say), null);
  assert.equal(scheduleDoubt(FIVE_REPORTS, OFF, NOW, say), null);
});

test("a doubt about Archive on finish when the last run was archived before Switchboard read it", () => {
  const doubt = scheduleDoubt(runs("unchecked", "report", "report", "report"), VALUES, NOW, say);
  const text = 'Paseo archived the last run before Switchboard read it. Is "Archive on finish" still on for this schedule in Paseo? Turn it off.';
  assert.deepEqual(doubt, { text, confirm: false });
  assert.equal(scheduleDoubt(runs("report", "unchecked"), VALUES, NOW, say), null);
  assert.equal(scheduleDoubt(runs("unchecked"), OFF, NOW, say), null);
});

// "The prompt already has it" (GLOSSARY "Silent confirmed"): kept per schedule until a run of it that started after
// the confirmed streak's newest run is silent, or the owner switches the schedule off or on.
test('after "The prompt already has it", no doubt about silent until a run that started later was silent', () => {
  // The owner first gets the sentence to add, then the answer that the prompt already has it.
  assert.deepEqual(
    [say("doubt.copyLabel"), say("doubt.confirmLabel"), say("doubt.confirm")],
    ["Add this to the prompt", "The prompt already has it", "Hide question"],
  );
  const confirmed = { ...VALUES, silentConfirmed: { [ROW.id]: ROW.lastRun!.at } };
  assert.equal(scheduleDoubt(FIVE_REPORTS, confirmed, NOW, say), null);
  assert.equal(scheduleDoubt({ ...FIVE_REPORTS, lastSilentAt: "2026-12-01T09:00:00.000Z" }, confirmed, NOW, say), null);
  assert.equal(scheduleDoubt({ ...FIVE_REPORTS, lastSilentAt: ROW.lastRun!.at }, confirmed, NOW, say), null);
  assert.deepEqual(scheduleDoubt({ ...FIVE_REPORTS, lastSilentAt: "2026-12-05T11:30:00.000Z" }, confirmed, NOW, say), SILENT_DOUBT);
  assert.deepEqual(scheduleDoubt(FIVE_REPORTS, { ...VALUES, silentConfirmed: { [ROW.id]: "not a time" } }, NOW, say), SILENT_DOUBT);
  assert.deepEqual(scheduleDoubt(FIVE_REPORTS, { ...VALUES, silentConfirmed: { other: ROW.lastRun!.at } }, NOW, say), SILENT_DOUBT);
  // Runs are read back 35 days: an answer older than that no longer holds, since whether a run was silent since cannot be
  // told (a weekly schedule's silent run has left those days by the time five reports followed it).
  const day = 24 * 60 * 60 * 1000;
  const later = (days: number) => new Date(NOW.getTime() + days * day);
  const edge = new Date(Date.parse(ROW.lastRun!.at) + 35 * day);
  assert.equal(scheduleDoubt(FIVE_REPORTS, confirmed, edge, say), null);
  assert.deepEqual(scheduleDoubt(FIVE_REPORTS, confirmed, new Date(edge.getTime() + 1), say), SILENT_DOUBT);
  assert.deepEqual(scheduleDoubt(FIVE_REPORTS, confirmed, later(36), say), SILENT_DOUBT);
  assert.equal(
    say("doubt.confirmHint", CONFIRM_FACTS),
    "Hides this question until a later run is silent, for 35 days at most.",
  );
  // It answers the question about silent only.
  assert.deepEqual(scheduleDoubt(runs("error", "report"), confirmed, NOW, say), { text: "The last run failed. Open it in Paseo to see why.", confirm: false });
});

test("The prompt already has it keeps the start of the schedule's newest run, and drops those of schedules Paseo no longer lists", () => {
  const values = { ...VALUES, silentConfirmed: { gone: "2026-11-01T09:00:00.000Z", kept: "2026-11-02T09:00:00.000Z" } };
  const listed = [FIVE_REPORTS, { ...ROW, id: "kept" }];
  assert.deepEqual(confirmSilent(values, FIVE_REPORTS, listed).silentConfirmed, {
    kept: "2026-11-02T09:00:00.000Z",
    [ROW.id]: ROW.lastRun!.at,
  });
  assert.deepEqual(confirmSilent(values, FIVE_REPORTS, listed).schedules, values.schedules);
});

test('switching a schedule off or on drops its "The prompt already has it"; the others stay; switching on keeps when, to wait for a run', () => {
  const values = { ...VALUES, silentConfirmed: { [ROW.id]: ROW.lastRun!.at, other: "2026-11-02T09:00:00.000Z" } };
  const off = switchSchedule(values, ROW.id, false, NOW);
  assert.deepEqual(off.schedules, []);
  assert.deepEqual(off.silentConfirmed, { other: "2026-11-02T09:00:00.000Z" });
  const on = switchSchedule({ ...values, schedules: [] }, ROW.id, true, NOW);
  assert.deepEqual(on.schedules, [{ scheduleId: ROW.id, push: true, since: NOW.toISOString() }]);
  assert.deepEqual(on.silentConfirmed, { other: "2026-11-02T09:00:00.000Z" });
  assert.deepEqual(switchSchedule(values, ROW.id, true, NOW), { ...values, silentConfirmed: { other: "2026-11-02T09:00:00.000Z" } });
});

test("a schedule waits for its first run while it has none since it was switched on; then the page says so", () => {
  const on = (since?: string): Settings => ({ ...VALUES, schedules: [{ scheduleId: ROW.id, push: true, ...(since ? { since } : {}) }] });
  const after = new Date(Date.parse(ROW.lastRun!.at) + 60_000).toISOString();
  const before = new Date(Date.parse(ROW.lastRun!.at) - 60_000).toISOString();
  assert.equal(scheduleWaiting(ROW, on(after), true), true);
  assert.equal(scheduleWaiting(ROW, on(before), true), false);
  assert.equal(scheduleWaiting(ROW, on(), true), false);
  assert.equal(scheduleWaiting({ ...ROW, lastRun: null }, on(), true), true);
  assert.equal(scheduleWaiting({ ...ROW, lastRun: null }, OFF, true), false);
  assert.equal(scheduleWaiting({ ...ROW, lastRun: null, agent: true }, OFF, true), true);
  // Not when the runs could not be read (then no run shows), nor for a schedule Paseo paused or finished: no run is due.
  assert.equal(scheduleWaiting({ ...ROW, lastRun: null }, on(), false), false);
  assert.equal(scheduleWaiting({ ...ROW, lastRun: null, status: "paused" }, on(), true), false);
  assert.equal(scheduleWaiting(ROW, { ...on(after) }, true) && scheduleWaiting({ ...ROW, status: "completed" }, on(after), true), false);
});

test("a schedule that waits says a failed run sends no push, and the owner's own reminds of the two steps in Paseo", () => {
  const on = { ...VALUES, schedules: [{ scheduleId: ROW.id, push: true, since: new Date(Date.parse(ROW.lastRun!.at) + 60_000).toISOString() }] };
  const waiting = { ...ROW, recent: ["report"] as ScheduleListRow["recent"] };
  assert.deepEqual(waitingView(waiting, on, true, NOW, say), {
    text: "Waiting for its first run. Switchboard sends no push for a failed run, this one or a later one; this page and the overview show it.",
    remind: {
      title: "Before its first run:",
      lines: ["1. Add this sentence to the schedule's prompt", '2. In Paseo, open the schedule and turn off "Archive on finish"'],
    },
  });
  // An agent writes its own schedule's prompt: no reminder.
  assert.deepEqual(waitingView({ ...ROW, agent: true, lastRun: null, recent: [] }, OFF, true, NOW, say)?.remind, null);
  // Not waiting, or a doubt to show instead: nothing.
  assert.equal(waitingView(ROW, VALUES, true, NOW, say), null);
  assert.equal(waitingView({ ...waiting, recent: ["error"] }, on, true, NOW, say), null);
});

test("a run archived before Switchboard read it says so", () => {
  const last = scheduleView({ ...ROW, lastRun: { at: "2026-12-05T12:55:00.000Z", result: "unchecked" } }, NOW, BERLIN, say).hint;
  assert.equal(last.split(" · ")[1], "last run 5 min ago: archived before Switchboard read it");
});

test("a schedule is enabled when the owner switched it on, or when it is an agent schedule, whatever its project allows", () => {
  type Settings = Parameters<typeof scheduleEnabled>[0];
  const rules = (enabled: boolean) => ({ enabled, cap: 3, minIntervalMinutes: 30, maxExpiryDays: 30, allowed: [] });
  const values: Settings = {
    schedules: [{ scheduleId: ROW.id, push: true }],
    pushLanguage: "en",
    stage2Enabled: true,
    listenAddress: null,
    listenPort: null,
    agentAddress: null,
    allowSameProject: {},
    pairs: [],
    rateLimitPerHour: 6,
    agentSchedules: { [ROW.project!.id]: rules(true), prj_b: rules(false) },
    silentConfirmed: {},
  };
  const agent = { ...ROW, id: "agent1", agent: true };
  assert.equal(scheduleEnabled(values, ROW), true);
  assert.equal(scheduleEnabled(values, { ...ROW, id: "other" }), false);
  assert.equal(scheduleEnabled(values, agent), true);
  assert.equal(scheduleEnabled(values, { ...agent, project: { id: "prj_b", name: "B" } }), true);
  assert.equal(scheduleEnabled({ ...values, stage2Enabled: false }, agent), true);
});

test("a doubt when the last run of an enabled schedule failed", () => {
  assert.deepEqual(scheduleDoubt(runs("error", "report"), VALUES, NOW, say), { text: "The last run failed. Open it in Paseo to see why.", confirm: false });
  assert.equal(scheduleDoubt(runs("report", "error"), VALUES, NOW, say), null);
  assert.equal(scheduleDoubt(runs("error"), OFF, NOW, say), null);
});

test("the overview counts the enabled schedules the page has a doubt about", () => {
  const values: Settings = { ...VALUES, schedules: [{ scheduleId: "a", push: true }, { scheduleId: "b", push: true }, { scheduleId: "d", push: true }] };
  const rows: ScheduleListRow[] = [
    { ...ROW, id: "a", recent: ["unchecked"] },
    { ...ROW, id: "b", recent: ["nothing", "report"] },
    { ...ROW, id: "c", recent: ["error"] },
    { ...FIVE_REPORTS, id: "d" },
  ];
  assert.equal(doubtedSchedules(values, rows, NOW), 2);
  assert.equal(doubtedSchedules({ ...values, silentConfirmed: { d: ROW.lastRun!.at } }, rows, NOW), 1);
  assert.equal(doubtedSchedules(values, [{ ...ROW, id: "b", recent: ["error"] }], NOW), 1);
  assert.equal(doubtedSchedules(values, [], NOW), 0);
});

// The push switch only switches the push (GLOSSARY "Enabled schedule"): an owner's schedule keeps its entry with the new
// push; an agent schedule is listed with push off only while its push is off, and leaves the list when it is on again.
test("switching a schedule's push changes the push and nothing else", () => {
  const owner = { id: "own1", agent: false };
  const agent = { id: "agent1", agent: true };
  const list = [{ scheduleId: "own1", push: true }, { scheduleId: "x", push: false }];
  assert.deepEqual(pushChange(list, owner, false), [{ scheduleId: "own1", push: false }, { scheduleId: "x", push: false }]);
  assert.deepEqual(pushChange(list, agent, false), [...list, { scheduleId: "agent1", push: false }]);
  const off = [...list, { scheduleId: "agent1", push: false }];
  assert.deepEqual(pushChange(off, agent, false), off);
  assert.deepEqual(pushChange(off, agent, true), list);
  assert.deepEqual(pushChange([{ scheduleId: "agent1", push: true }], agent, true), []);
});

test("the tidy-up section's info says agent schedules are tidied up as long as Paseo lists them", () => {
  assert.match(say("section.info"), /Schedules set by agents are tidied up as long as Paseo lists them/);
});
