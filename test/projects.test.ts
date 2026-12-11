// #61: the settings page edits stages 2 and 3 per project, and lists removed projects with Remove.
// #75: the pair form does not offer a target project without a root path.
// Expected values come from the tickets: a removed project is an ID with settings left (a pair rule from or to it,
// an own-project entry, a stage-3 entry) that Paseo's project list, read successfully, does not contain; Remove
// leaves none of them and changes nothing else; with the list unreadable nothing is removed.
// #115: Remove waits while the project has agent schedules in Paseo's schedule list, or while that list is not read:
// afterwards the page would have no project to check their marks against.
import { test } from "node:test";
import assert from "node:assert/strict";
import { brokenRuleProjects, changedFields, pairTargets, projectSummary, removeWaits, removedProjects, withoutProject } from "../client/draft";

type Settings = Parameters<typeof changedFields>[1];

const ALPHA = "prj_aaaaaaaaaaaaaaaa";
const BETA = "prj_bbbbbbbbbbbbbbbb";
const GAMMA = "prj_cccccccccccccccc";
const GONE = "prj_gggggggggggggggg";
const LEFT = "prj_llllllllllllllll";

const rules = (over: Partial<Settings["agentSchedules"][string]> = {}) => ({
  enabled: true,
  cap: 3,
  minIntervalMinutes: 30,
  maxExpiryDays: 30,
  allowed: [{ provider: "claude/opus", mode: "plan" }],
  ...over,
});
const pair = (fromProject: string, toProject: string) => ({ fromProject, toProject, provider: "claude", model: "opus", mode: "plan", archiveWhenDone: false });

/** Alpha, Beta and Gamma are listed; GONE has a pair from and to it, an own-project entry and stage-3 rules. */
const SAVED: Settings = {
  schedules: [{ scheduleId: "sch_1", push: false }],
  pushLanguage: "de",
  stage2Enabled: true,
  listenAddress: "100.64.0.1",
  listenPort: 8787,
  agentAddress: null,
  allowSameProject: { [ALPHA]: true, [GONE]: true },
  pairs: [pair(ALPHA, BETA), pair(GONE, ALPHA), pair(BETA, GONE), pair(ALPHA, GAMMA), pair(ALPHA, ALPHA), pair(GAMMA, ALPHA)],
  rateLimitPerHour: 12,
  agentSchedules: { [ALPHA]: rules(), [GONE]: rules({ enabled: false }) },
  silentConfirmed: {},
};

const LISTED = new Set([ALPHA, BETA, GAMMA]);

test("a project ID with settings left that Paseo's list does not contain is removed", () => {
  assert.deepEqual(removedProjects(SAVED, LISTED), [GONE]);
});

test("each kind of setting left makes an unlisted project removed: a pair from it, a pair to it, an own-project entry, a stage-3 entry", () => {
  const only = (over: Partial<Settings>) => removedProjects({ ...SAVED, allowSameProject: {}, pairs: [], agentSchedules: {}, ...over }, LISTED);
  assert.deepEqual(only({ pairs: [pair(LEFT, ALPHA)] }), [LEFT]);
  assert.deepEqual(only({ pairs: [pair(ALPHA, LEFT)] }), [LEFT]);
  assert.deepEqual(only({ allowSameProject: { [LEFT]: false } }), [LEFT]);
  assert.deepEqual(only({ agentSchedules: { [LEFT]: rules({ enabled: false }) } }), [LEFT]);
  assert.deepEqual(only({}), []);
});

test("with Paseo's project list unreadable, no project is removed", () => {
  assert.deepEqual(removedProjects(SAVED, null), []);
});

test("Remove leaves no pair rule from or to the project, no own-project entry and no stage-3 entry, and nothing else changes", () => {
  assert.deepEqual(withoutProject(SAVED, GONE), {
    ...SAVED,
    allowSameProject: { [ALPHA]: true },
    pairs: [pair(ALPHA, BETA), pair(ALPHA, GAMMA), pair(ALPHA, ALPHA), pair(GAMMA, ALPHA)],
    agentSchedules: { [ALPHA]: rules() },
  });
  assert.deepEqual(removedProjects(withoutProject(SAVED, GONE), LISTED), []);
});

test("Remove waits while Paseo's schedule list shows agent schedules of the project, and while that list is not read", () => {
  const row = (projectId: string) => ({ projectId });
  assert.equal(removeWaits(GONE, [row(ALPHA), row(GONE)]), "Remove waits until the project's agent schedules, listed below, are deleted.");
  assert.equal(removeWaits(GONE, null), "Remove waits until Paseo's schedule list can be read.");
  assert.equal(removeWaits(GONE, [row(ALPHA)]), null);
  assert.equal(removeWaits(GONE, []), null);
});

test("the summary names the targets, the projects it receives from, the own-project switch, and stage 3 with count and cap", () => {
  const names: Record<string, string> = { [ALPHA]: "Alpha", [BETA]: "Beta", [GAMMA]: "Gamma" };
  const name = (id: string) => names[id] ?? `unknown project ${id}`;
  const settings = { ...SAVED, pairs: [pair(ALPHA, GAMMA), pair(ALPHA, BETA), pair(BETA, ALPHA), pair(ALPHA, ALPHA)] };
  assert.equal(projectSummary(settings, ALPHA, name, 1), "may message Beta, Gamma · receives from Beta · within the project on · schedules set by agents on, 1 of at most 3");
  assert.equal(
    projectSummary({ ...SAVED, pairs: [], allowSameProject: {}, agentSchedules: {} }, GAMMA, name, 0),
    "may message no project · receives from no project · within the project off · schedules set by agents off, 0 of at most 3",
  );
});

test("the pair form offers as a target only projects with a root path", () => {
  const projects = [
    { projectId: ALPHA, name: "Alpha", rootPath: "/projects/alpha" },
    { projectId: BETA, name: "Beta", rootPath: "" },
    { projectId: GAMMA, name: "Gamma", rootPath: "/projects/gamma" },
  ];
  assert.deepEqual(
    pairTargets(projects).map((p) => p.projectId),
    [ALPHA, GAMMA],
  );
});

test("the projects marked in the list: those a pair rule with a note starts in, each once", () => {
  type Notes = Parameters<typeof brokenRuleProjects>[0];
  const rule = (fromProject: string, toProject: string) => ({ fromProject, toProject, provider: "claude", model: "opus", mode: "plan" });
  const notes: Notes = [
    { rule: rule("a", "b"), notes: [{ kind: "to-no-root", text: "x" }] },
    { rule: rule("a", "c"), notes: [{ kind: "to-unlisted", text: "y" }] },
    { rule: rule("b", "c"), notes: [] },
    { rule: rule("c", "a"), notes: [{ kind: "model-not-offered", text: "z" }] },
  ];
  assert.deepEqual([...brokenRuleProjects(notes)].sort(), ["a", "c"]);
  assert.deepEqual([...brokenRuleProjects([])], []);
});
