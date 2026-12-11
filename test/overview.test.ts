// The settings tabs and the overview (GLOSSARY "Settings tabs", "Overview"): four tabs in a fixed order, the first
// keeping the old screen ID; the overview's tiles, one per task and one for threads while messages are on, each a
// pill and one short line with numbers, "All good" when nothing needs the owner; the one-time intro per device.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PluginTranslationRuntime } from "@getpaseo/plugin/client/host";
import {
  deviceSettings,
  doubtsFirst,
  overviewTiles,
  pageTexts,
  SCHEDULE_PUSH_TAB,
  SETTINGS_TABS,
  type ChecklistItem,
  type OverviewReads,
  type PageSay,
} from "../client/draft";

const runtime = new PluginTranslationRuntime({ getLocale: () => "en", subscribe: () => () => {} });
const say: PageSay = (key, ...args) => runtime.t(pageTexts, key, ...args);

type Settings = Parameters<typeof overviewTiles>[0];
type Row = Extract<OverviewReads["schedules"], { state: "read" }>["value"]["schedules"][number];
type Thread = Extract<OverviewReads["threads"], { state: "read" }>["value"][number];

const SETTINGS: Settings = {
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
  silentConfirmed: {},
};
const ROW: Row = {
  id: "a",
  name: "check",
  agent: false,
  project: null,
  cron: null,
  timezone: null,
  everyMs: null,
  status: "active",
  nextRunAt: null,
  lastRun: { at: "2026-12-05T11:00:00.000Z", result: "report" },
  recent: ["report"],
  lastSilentAt: null,
};
const DONE = (step: ChecklistItem["step"]): ChecklistItem => ({ step, label: step, state: "done", hint: "" });
const ALL_DONE = (["on", "listener", "address", "token", "pair"] as const).map(DONE);
const THREAD: Thread = {
  agentId: "t1",
  title: null,
  fromProject: { id: "p1", name: "Alpha" },
  toProject: { id: "p2", name: "Beta" },
  fromAgent: "a1",
  created: "2026-12-05T10:00:00.000Z",
  repliesLeft: 5,
  done: false,
  state: "working",
  origin: "open",
};
const READS: OverviewReads = {
  schedules: { state: "read", value: { listed: true, runsRead: true, schedules: [ROW, { ...ROW, id: "b" }] } },
  checklist: ALL_DONE,
  brokenRules: { state: "read", value: 0 },
  listener: { state: "read", value: "listening" },
  threads: { state: "read", value: [] },
};
const NOW = new Date("2026-12-05T13:00:00.000Z");
const tiles = (values: Settings, reads: Partial<OverviewReads> = {}) => overviewTiles(values, { ...READS, ...reads }, NOW, say);
const tile = (values: Settings, id: string, reads: Partial<OverviewReads> = {}) => {
  const found = tiles(values, reads).find((t) => t.id === id);
  return found === undefined ? undefined : { status: found.status, line: found.line };
};

test("four tabs in this order; the overview keeps the old screen ID, so old links and the cog still open it", () => {
  assert.deepEqual(
    SETTINGS_TABS.map((tab) => [tab.id, say(tab.title), tab.icon]),
    [
      ["settings", "Overview", "LayoutDashboard"],
      ["schedules", "Schedules", "CalendarClock"],
      ["messages", "Messages", "MessagesSquare"],
      // Named so a first-time user sees it can be skipped; the ID stays, so routes still open it.
      ["projects", "Advanced", "FolderKanban"],
    ],
  );
  assert.equal(SCHEDULE_PUSH_TAB, "schedules");
});

test("schedules that need a look come first on the Schedules tab, otherwise in Paseo's order", () => {
  const five = ["report", "report", "report", "report", "report"] as Row["recent"];
  const rows = [ROW, { ...ROW, id: "x" }, { ...ROW, id: "b", recent: ["error"] as Row["recent"] }, { ...ROW, id: "y", recent: five }];
  const values = { ...SETTINGS, schedules: [...SETTINGS.schedules, { scheduleId: "y", push: true }] };
  assert.deepEqual(doubtsFirst(values, rows, NOW).map((r) => r.id), ["b", "y", "a", "x"]);
});

test("the pill words: All good when nothing needs the owner; Waiting before a first run; Not finished, calmer than Needs a look", () => {
  assert.deepEqual(
    (["off", "working", "waiting", "unfinished", "doubt", "problem", "checking"] as const).map((s) => say(`pill.${s}`)),
    ["Off", "All good", "Waiting", "Not finished", "Needs a look", "Needs attention", "Checking"],
  );
});

test("tidy up: a tile that jumps to Schedules, with the number of schedules and those that need a look", () => {
  const [runs] = tiles(SETTINGS);
  assert.deepEqual(runs, { id: "runs", title: "Tidy up scheduled runs", target: "schedules", status: "working", line: "Tidies up 2 schedules" });
  assert.deepEqual(tile({ ...SETTINGS, schedules: [] }, "runs"), { status: "off", line: "No schedule picked yet" });
  // One schedule that needs a look is named, so the owner knows which; more are counted.
  const five = { ...ROW, id: "b", name: "morning report", recent: ["report", "report", "report", "report", "report"] as Row["recent"] };
  assert.deepEqual(tile(SETTINGS, "runs", { schedules: { state: "read", value: { listed: true, runsRead: true, schedules: [ROW, five] } } }), {
    status: "doubt",
    line: 'Tidies up 2 schedules · "morning report" needs a look',
  });
  const both = [{ ...five, id: "a", name: null }, five];
  assert.deepEqual(tile(SETTINGS, "runs", { schedules: { state: "read", value: { listed: true, runsRead: true, schedules: both } } }), {
    status: "doubt",
    line: "Tidies up 2 schedules · 2 need a look",
  });
  assert.deepEqual(tile(SETTINGS, "runs", { schedules: { state: "read", value: { listed: true, runsRead: true, schedules: [ROW] } } }), {
    status: "problem",
    line: "1 picked schedule is gone from Paseo",
  });
  assert.deepEqual(tile(SETTINGS, "runs", { schedules: { state: "failed" } }), { status: "problem", line: "Could not read Paseo's schedules" });
  assert.deepEqual(tile(SETTINGS, "runs", { schedules: { state: "reading" } }), { status: "checking", line: "Checking…" });
});

test("tidy up counts the schedules agents set up too: they are tidied up without being picked", () => {
  const agentRow = { ...ROW, id: "x", name: "daily check", agent: true };
  const listOf = (schedules: Row[]): Partial<OverviewReads> => ({ schedules: { state: "read", value: { listed: true, runsRead: true, schedules } } });
  assert.deepEqual(tile(SETTINGS, "runs", listOf([ROW, { ...ROW, id: "b" }, agentRow])), { status: "working", line: "Tidies up 3 schedules" });
  // An agent schedule the owner switched the push off for is listed in the settings too; it counts once.
  const pushOff = { ...SETTINGS, schedules: [...SETTINGS.schedules, { scheduleId: "x", push: false }] };
  assert.deepEqual(tile(pushOff, "runs", listOf([ROW, { ...ROW, id: "b" }, agentRow])), { status: "working", line: "Tidies up 3 schedules" });
  const none = { ...SETTINGS, schedules: [] };
  assert.deepEqual(tile(none, "runs", listOf([{ ...agentRow, recent: ["error"] }])), {
    status: "doubt",
    line: 'Tidies up 1 schedule · "daily check" needs a look',
  });
  assert.deepEqual(tile(none, "runs", listOf([ROW])), { status: "off", line: "No schedule picked yet" });
  // Without the list it is not known whether agents set up schedules: no Off before it is read.
  assert.deepEqual(tile(none, "runs", { schedules: { state: "reading" } }), { status: "checking", line: "Checking…" });
  assert.deepEqual(tile(none, "runs", { schedules: { state: "failed" } }), { status: "problem", line: "Could not read Paseo's schedules" });
});

test("tidy up waits for a first run: a schedule switched on after its newest run, or without a run, is not yet All good", () => {
  const listOf = (schedules: Row[]): Partial<OverviewReads> => ({ schedules: { state: "read", value: { listed: true, runsRead: true, schedules } } });
  const since = (at: string): Settings => ({ ...SETTINGS, schedules: [{ scheduleId: "a", push: true, since: at }, { scheduleId: "b", push: true }] });
  const rows = [ROW, { ...ROW, id: "b" }];
  // ROW's newest run started 11:00.
  assert.deepEqual(tile(since("2026-12-05T12:00:00.000Z"), "runs", listOf(rows)), { status: "waiting", line: 'Tidies up 2 schedules · "check" waits for its first run' });
  assert.deepEqual(tile(since("2026-12-05T10:00:00.000Z"), "runs", listOf(rows)), { status: "working", line: "Tidies up 2 schedules" });
  // Without a run in the list it waits too, also an entry from before `since` was kept, or an agent's schedule.
  const fresh = { ...ROW, lastRun: null, recent: [] };
  assert.deepEqual(tile(SETTINGS, "runs", listOf([fresh, { ...fresh, id: "b" }])), { status: "waiting", line: "Tidies up 2 schedules · 2 wait for their first run" });
  // Runs that could not be read show none: that is not waiting.
  const unread: Partial<OverviewReads> = { schedules: { state: "read", value: { listed: true, runsRead: false, schedules: [fresh, { ...fresh, id: "b" }] } } };
  assert.deepEqual(tile(SETTINGS, "runs", unread), { status: "working", line: "Tidies up 2 schedules" });
  // A doubt comes first.
  const failed = { ...ROW, id: "b", recent: ["error"] as Row["recent"] };
  assert.equal(tile(since("2026-12-05T12:00:00.000Z"), "runs", listOf([ROW, failed]))?.status, "doubt");
});

test("messages: off, steps left, rules that do not work, or on with the open threads", () => {
  const on = { ...SETTINGS, stage2Enabled: true };
  // The pill already says Off; the line says what it would do.
  assert.deepEqual(tile(SETTINGS, "messages"), { status: "off", line: "Optional: lets projects that run apart message each other" });
  assert.equal(tiles(SETTINGS).find((t) => t.id === "messages")?.target, "messages");
  const twoLeft = [DONE("on"), DONE("listener"), { step: "address" as const, label: "address", state: "todo" as const, hint: "" }, { step: "token" as const, label: "token", state: "todo" as const, hint: "" }, DONE("pair")];
  // An unfinished setup is not broken and may just be unused: the calm state, with how far it is.
  // The line names the next step in everyday words, not how many are left of how many.
  assert.deepEqual(tile(on, "messages", { checklist: twoLeft }), {
    status: "unfinished",
    line: "Not finished. Next: tell agents where to send messages, then 1 more. No Agent Vault? Turn it off.",
  });
  const tokenLeft = [...ALL_DONE.slice(0, 3), { step: "token" as const, label: "token", state: "todo" as const, hint: "" }, DONE("pair")];
  assert.deepEqual(tile(on, "messages", { checklist: tokenLeft })?.line, "Not finished. Last step: store the secret Agent Vault sends. No Agent Vault? Turn it off.");
  const steps = (["listener", "pair"] as const).map((step) =>
    tile(on, "messages", { checklist: ALL_DONE.map((item) => (item.step === step ? { ...item, state: "todo" as const } : item)) })?.line,
  );
  assert.deepEqual(steps, [
    "Not finished. Last step: tell Switchboard where to listen. No Agent Vault? Turn it off.",
    "Not finished. Last step: allow one project to message another. No Agent Vault? Turn it off.",
  ]);
  // "Last step" only when nothing else is open: an item still being read or unreadable may be one more.
  const unsure = ALL_DONE.map((item) =>
    item.step === "pair" ? { ...item, state: "todo" as const } : item.step === "token" ? { ...item, state: "checking" as const } : item,
  );
  assert.deepEqual(tile(on, "messages", { checklist: unsure })?.line, "Not finished. Next: allow one project to message another. No Agent Vault? Turn it off.");
  assert.deepEqual(tile(on, "messages", { checklist: [...ALL_DONE.slice(0, 4), { step: "pair" as const, label: "pair", state: "checking", hint: "" }] }), {
    status: "checking",
    line: "Checking…",
  });
  assert.deepEqual(tile(on, "messages", { checklist: [...ALL_DONE.slice(0, 4), { step: "pair" as const, label: "pair", state: "unknown", hint: "" }] }), {
    status: "problem",
    line: "Could not check everything",
  });
  assert.deepEqual(tile(on, "messages", { brokenRules: { state: "read", value: 1 } }), { status: "problem", line: "1 project rule does not work" });
  // A listener that was set up and stopped (its port taken, say) is broken, not an unfinished setup.
  const setUp = { ...on, listenAddress: "127.0.0.1", listenPort: 8787 };
  const listenerTodo = [DONE("on"), { step: "listener" as const, label: "listener", state: "todo" as const, hint: "" }, DONE("address"), DONE("token"), DONE("pair")];
  const stopped: Partial<OverviewReads> = { checklist: listenerTodo, listener: { state: "read", value: "not-listening" } };
  assert.deepEqual(tile(setUp, "messages", stopped), { status: "problem", line: "Set up, but Switchboard is not listening" });
  assert.deepEqual(tile(on, "messages", stopped), { status: "unfinished", line: "Not finished. Last step: tell Switchboard where to listen. No Agent Vault? Turn it off." });
  assert.deepEqual(tile(on, "messages", { threads: { state: "read", value: [THREAD, { ...THREAD, agentId: "t2", state: "archived" }] } }), {
    status: "working",
    line: "On · 1 open thread",
  });
  assert.deepEqual(tile(on, "messages", { threads: { state: "failed" } }), { status: "working", line: "On" });
});

test("schedules set by agents: off, or on in N projects while the listener listens; it jumps to Projects", () => {
  const rules = { enabled: true, cap: 3, minIntervalMinutes: 30, maxExpiryDays: 30, allowed: [] };
  const on = { ...SETTINGS, stage2Enabled: true, agentSchedules: { p1: rules, p2: rules } };
  const offLine = "Optional: agents set up schedules for their own project";
  assert.deepEqual(tile(SETTINGS, "agentSchedules"), { status: "off", line: offLine });
  assert.deepEqual(tile({ ...SETTINGS, stage2Enabled: true }, "agentSchedules"), { status: "off", line: offLine });
  assert.deepEqual(tile(on, "agentSchedules"), { status: "working", line: "On in 2 projects" });
  assert.equal(tiles(on).find((t) => t.id === "agentSchedules")?.target, "projects");
  assert.deepEqual(tile(on, "agentSchedules", { listener: { state: "read", value: "not-listening" } }), {
    status: "problem",
    line: "Messages are not reachable, so agents cannot set one up",
  });
  // A listener that could not be read is not known to be down.
  assert.deepEqual(tile(on, "agentSchedules", { listener: { state: "failed" } }), { status: "problem", line: "Could not check everything" });
});

test("threads, only while messages work: open and finished, or the failed ones; it opens the threads screen", () => {
  const on = { ...SETTINGS, stage2Enabled: true };
  assert.equal(tile(SETTINGS, "threads"), undefined);
  assert.equal(tile(on, "threads", { checklist: [...ALL_DONE.slice(0, 4), { step: "pair" as const, label: "pair", state: "todo", hint: "" }] }), undefined);
  assert.equal(tile(on, "threads", { brokenRules: { state: "read", value: 1 } }), undefined);
  assert.deepEqual(tiles(on).find((t) => t.id === "threads"), {
    id: "threads",
    title: "Message threads",
    target: "threads",
    status: "working",
    line: "No threads in the last 7 days",
  });
  const some = [THREAD, { ...THREAD, agentId: "t2", state: "done" as const, done: true }];
  assert.deepEqual(tile(on, "threads", { threads: { state: "read", value: some } }), { status: "working", line: "1 open · 1 finished" });
  const failed = [{ ...THREAD, state: "error" as const }, THREAD];
  assert.deepEqual(tile(on, "threads", { threads: { state: "read", value: failed } }), { status: "doubt", line: "1 thread failed" });
  assert.deepEqual(tile(on, "threads", { threads: { state: "failed" } }), { status: "problem", line: "Could not read the threads" });
});

test("the intro shows once per device: not done by default, and a value that does not parse counts as not done", () => {
  assert.equal(deviceSettings.scope, "device");
  assert.equal(deviceSettings.schema.parse({}).introDone, false);
  assert.equal(deviceSettings.schema.parse({ introDone: true }).introDone, true);
  assert.equal(deviceSettings.schema.parse({ introDone: "yes" }).introDone, false);
});
