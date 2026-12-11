// The schedule list's rows on the settings page: GLOSSARY "Schedule list" and "Cadence in words". Per schedule its
// name and project, its rhythm in words (times in the schedule's time zone, named unless it is the device's), its last
// run with its result, and its next run or paused or finished; and the enabled IDs Paseo's list does not show. Texts in
// English through Paseo's plugin translations.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PluginTranslationRuntime } from "@getpaseo/plugin/client/host";
import { cadenceInWords, doubtedSchedules, pushChange, scheduleDoubt, scheduleTexts, scheduleView, scheduleEnabled, unlistedIds, type ScheduleSay } from "../client/draft";

const BERLIN = "Europe/Berlin";

type ScheduleListRow = Parameters<typeof scheduleView>[0];

const ROW: ScheduleListRow = {
  id: "0a1b2c3d",
  name: "hauskauf lagebericht",
  agent: false,
  project: { id: "prj_aaaaaaaaaaaaaaaa", name: "Alpha" },
  cron: "0 9,12,17 * * *",
  timezone: BERLIN,
  everyMs: null,
  status: "active",
  nextRunAt: "2026-12-05T16:00:00.000Z",
  lastRun: { at: "2026-12-05T11:00:00.000Z", result: "report" },
  recent: ["report"],
};
const NOW = new Date("2026-12-05T13:00:00.000Z");

const runtime = new PluginTranslationRuntime({ getLocale: () => "en", subscribe: () => () => {} });
const say: ScheduleSay = (key, ...args) => runtime.t(scheduleTexts, key, ...args);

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
    heading: "hauskauf lagebericht · in Alpha",
    hint: "daily at 9:00, 12:00 and 17:00 · last run 2 h ago: report · next run in 3 h",
  });
});

test("a row's heading: the ID without a name, the project's ID without its name, no project without one", () => {
  assert.equal(scheduleView({ ...ROW, name: null }, NOW, BERLIN, say).heading, "0a1b2c3d · in Alpha");
  assert.equal(scheduleView({ ...ROW, project: { id: "prj_b", name: null } }, NOW, BERLIN, say).heading, "hauskauf lagebericht · in prj_b");
  assert.equal(scheduleView({ ...ROW, project: null }, NOW, BERLIN, say).heading, "hauskauf lagebericht");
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

test("a doubt about silent once an enabled schedule's last three or more runs all reported", () => {
  const doubt = "The last 3 runs all reported. Does the prompt ask for silent when there is nothing new?";
  assert.equal(scheduleDoubt(["report", "report", "report"], true, say), doubt);
  assert.equal(scheduleDoubt(["report", "report", "report", "report", "report"], true, say)?.startsWith("The last 5 runs"), true);
  assert.equal(scheduleDoubt(["report", "report"], true, say), null);
  assert.equal(scheduleDoubt(["report", "nothing", "report"], true, say), null);
  assert.equal(scheduleDoubt(["report", "report", "running"], true, say), null);
  assert.equal(scheduleDoubt(["report", "report", "report"], false, say), null);
});

test("a doubt about Archive on finish when the last run was archived before Switchboard read it", () => {
  const doubt = scheduleDoubt(["unchecked", "report", "report", "report"], true, say);
  assert.equal(doubt, 'Paseo archived the last run before Switchboard read it. Is "Archive on finish" still on for this schedule in Paseo? Turn it off.');
  assert.equal(scheduleDoubt(["report", "unchecked"], true, say), null);
  assert.equal(scheduleDoubt(["unchecked"], false, say), null);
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
  };
  const agent = { ...ROW, id: "agent1", agent: true };
  assert.equal(scheduleEnabled(values, ROW), true);
  assert.equal(scheduleEnabled(values, { ...ROW, id: "other" }), false);
  assert.equal(scheduleEnabled(values, agent), true);
  assert.equal(scheduleEnabled(values, { ...agent, project: { id: "prj_b", name: "B" } }), true);
  assert.equal(scheduleEnabled({ ...values, stage2Enabled: false }, agent), true);
});

test("a doubt when the last run of an enabled schedule failed", () => {
  assert.equal(scheduleDoubt(["error", "report"], true, say), "The last run failed. Open it in Paseo to see why.");
  assert.equal(scheduleDoubt(["report", "error"], true, say), null);
  assert.equal(scheduleDoubt(["error"], false, say), null);
});

test("the overview counts the enabled schedules the page has a doubt about", () => {
  type Settings = Parameters<typeof doubtedSchedules>[0];
  const values: Settings = {
    schedules: [{ scheduleId: "a", push: true }, { scheduleId: "b", push: true }],
    pushLanguage: "en",
    stage2Enabled: false,
    listenAddress: null,
    listenPort: null,
    agentAddress: null,
    allowSameProject: {},
    pairs: [],
    rateLimitPerHour: 6,
    agentSchedules: {},
  };
  const rows: ScheduleListRow[] = [
    { ...ROW, id: "a", recent: ["unchecked"] },
    { ...ROW, id: "b", recent: ["nothing", "report"] },
    { ...ROW, id: "c", recent: ["error"] },
  ];
  assert.equal(doubtedSchedules(values, rows), 1);
  assert.equal(doubtedSchedules(values, [{ ...ROW, id: "b", recent: ["error"] }]), 1);
  assert.equal(doubtedSchedules(values, []), 0);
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
