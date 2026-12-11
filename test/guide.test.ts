// What the settings page explains (GLOSSARY "Tasks", "Messages checklist"): the three tasks by name, the checklist of
// what messages between projects need, and the state of schedules set by agents. Texts in English through Paseo's plugin translations.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PluginTranslationRuntime } from "@getpaseo/plugin/client/host";
import { messagesChecklist, pageTexts, stage3State, type PageSay } from "../client/draft";

const runtime = new PluginTranslationRuntime({ getLocale: () => "en", subscribe: () => () => {} });
const say: PageSay = (key, ...args) => runtime.t(pageTexts, key, ...args);

type Settings = Parameters<typeof stage3State>[0];
type Rules = Settings["agentSchedules"][string];
const rules = (enabled: boolean): Rules => ({ enabled, cap: 3, minIntervalMinutes: 30, maxExpiryDays: 30, allowed: [] });

const SETTINGS: Settings = {
  schedules: [],
  pushLanguage: "en",
  stage2Enabled: true,
  listenAddress: "100.64.0.1",
  listenPort: 8787,
  agentAddress: null,
  allowSameProject: {},
  pairs: [],
  rateLimitPerHour: 6,
  agentSchedules: {},
  silentConfirmed: {},
};

test("the three tasks by name", () => {
  assert.deepEqual([say("task.runs"), say("task.messages"), say("task.agentSchedules")], [
    "Tidy up scheduled runs",
    "Messages between projects",
    "Schedules set by agents",
  ]);
});

test("schedules set by agents: off while messages between projects are off, off without a project, else on in N", () => {
  assert.equal(stage3State({ ...SETTINGS, stage2Enabled: false, agentSchedules: { a: rules(true) } }, say), "Off: messages between projects are off.");
  assert.equal(stage3State({ ...SETTINGS, agentSchedules: { a: rules(false) } }, say), "Off: no project allows it.");
  assert.equal(stage3State({ ...SETTINGS, agentSchedules: { a: rules(true), b: rules(true) } }, say), "On in 2 projects.");
  assert.equal(stage3State({ ...SETTINGS, agentSchedules: { a: rules(true) } }, say), "On in 1 project.");
});

const ACTIVE = { tone: "success", label: "Active", reason: null } as const;
const CHECKING = { tone: "muted", label: "Checking", reason: null } as const;
const NOT_ACTIVE = { tone: "warning", label: "Not active", reason: null } as const;
const READY = {
  listener: { state: "read", value: "listening" },
  token: { state: "read", value: true },
  pairs: [ACTIVE],
} as const;

test("the messages checklist: switched on, listener running, address for agents, token stored, a pair active", () => {
  const list = messagesChecklist(SETTINGS, READY, say);
  assert.deepEqual(list.map((item) => item.step), ["on", "listener", "address", "token", "pair"]);
  assert.deepEqual(list.map((item) => [item.label, item.state]), [
    ["Switched on", "done"],
    ["Listener running", "done"],
    ["Address for agents", "done"],
    ["Service token stored", "done"],
    ["A pair of projects allowed", "done"],
  ]);
  assert.equal(list[2]!.hint, "Agents send to http://100.64.0.1:8787.");
  assert.equal(list[4]!.hint, "1 pair active.");
});

test("each open item says what to do", () => {
  const list = messagesChecklist(
    { ...SETTINGS, stage2Enabled: false, listenAddress: null },
    { listener: { state: "read", value: "off" }, token: { state: "read", value: false }, pairs: [NOT_ACTIVE] },
    say,
  );
  assert.deepEqual(list.map((item) => [item.state, item.hint]), [
    ["todo", "Switch it on above; the setup then appears below."],
    ["todo", "Enter the listen address and port below, then press Save."],
    ["todo", "Enter the listen address and port, or an address for agents, in the setup below."],
    ["todo", "Make up a long secret, store it below, and give Agent Vault the same secret for Switchboard."],
    ["todo", "In the Advanced tab, open a project and allow it to message another one."],
  ]);
});

test("a saved listen address that is not listening says to look in the plugin log, not to enter one", () => {
  const list = messagesChecklist(SETTINGS, { ...READY, listener: { state: "read", value: "not-listening" } }, say);
  assert.deepEqual([list[1]!.state, list[1]!.hint], [
    "todo",
    "The saved address is not listening, for example because the port is in use; see the plugin log.",
  ]);
});

test("an item still being read is checking; one that could not be read is unknown, never done", () => {
  const reading = messagesChecklist(SETTINGS, { listener: { state: "reading" }, token: { state: "reading" }, pairs: [CHECKING] }, say);
  assert.deepEqual(reading.map((item) => item.state), ["done", "checking", "done", "checking", "checking"]);
  const failed = messagesChecklist(SETTINGS, { listener: { state: "failed" }, token: { state: "failed" }, pairs: [NOT_ACTIVE] }, say);
  assert.deepEqual(failed.map((item) => item.state), ["done", "unknown", "done", "unknown", "todo"]);
  assert.equal(failed[1]!.hint, "The listener status could not be read.");
});
