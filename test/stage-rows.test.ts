// #62: stages 2 and 3 take one row each while off, and the listener setup folds away once the listener works.
// Expected values come from the ticket: the setup is folded when stage 2 is on, the listener is listening, a
// service token is set and none of the setup's fields has unsaved changes; otherwise open, and the owner can always
// open it. The stage-3 row says "off, stage 2 is off", "off, no project has it on" or "on in N projects".
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { README_LINKS, limitField, setupView, stage3State, type Field } from "../client/draft";

const WORKS = { stage2Enabled: true, listening: true, tokenSet: true, changed: [] as Field[], tokenTyped: false, shown: false };

test("stage 2 off shows no setup at all, whatever else holds", () => {
  assert.equal(setupView({ ...WORKS, stage2Enabled: false }), "hidden");
  assert.equal(setupView({ ...WORKS, stage2Enabled: false, listening: false, tokenSet: false, shown: true }), "hidden");
});

test("stage 2 on, listening, token set, nothing unsaved: the setup is folded", () => {
  assert.equal(setupView(WORKS), "folded");
});

test("any of listening, token set or nothing unsaved false: the setup is open", () => {
  assert.equal(setupView({ ...WORKS, listening: false }), "open");
  assert.equal(setupView({ ...WORKS, tokenSet: false }), "open");
  for (const field of ["listenAddress", "listenPort", "rateLimitPerHour"] as const) {
    assert.equal(setupView({ ...WORKS, changed: [field] }), "open", field);
  }
  assert.equal(setupView({ ...WORKS, tokenTyped: true }), "open");
});

test("an unsaved value outside the setup does not open it", () => {
  assert.equal(setupView({ ...WORKS, changed: [limitField("alpha", "cap")] }), "folded");
});

test("Show opens the folded setup and Hide folds it again; the decision reads no settings", () => {
  assert.equal(setupView({ ...WORKS, shown: true }), "open");
  assert.equal(setupView({ ...WORKS, shown: false }), "folded");
  // Hide cannot fold a setup that does not work yet.
  assert.equal(setupView({ ...WORKS, listening: false, shown: false }), "open");
});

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
};

test("stage 3 row: off while stage 2 is off, even with project switches on", () => {
  const values = { ...SETTINGS, stage2Enabled: false, agentSchedules: { alpha: rules(true) } };
  assert.equal(stage3State(values), "off, stage 2 is off");
});

test("stage 3 row: off while no project has its switch on", () => {
  assert.equal(stage3State(SETTINGS), "off, no project has it on");
  assert.equal(stage3State({ ...SETTINGS, agentSchedules: { alpha: rules(false), beta: rules(false) } }), "off, no project has it on");
});

test("stage 3 row: on in the number of projects whose switch is on", () => {
  const values = { ...SETTINGS, agentSchedules: { alpha: rules(true), beta: rules(false), gamma: rules(true) } };
  assert.equal(stage3State(values), "on in 2 projects");
  assert.equal(stage3State({ ...SETTINGS, agentSchedules: { alpha: rules(true) } }), "on in 1 project");
});

/** GitHub's anchor for a heading: lower case, punctuation other than "-" dropped, spaces to "-". */
const anchor = (heading: string) => heading.toLowerCase().replace(/[^a-z0-9 -]/g, "").replace(/ /g, "-");

test("the stage links point to the README's stage sections of the repository named in package.json's homepage", () => {
  const file = (name: string) => readFileSync(fileURLToPath(new URL(`../${name}`, import.meta.url).href), "utf8");
  const homepage: string = JSON.parse(file("package.json")).homepage;
  const headings = file("README.md")
    .split("\n")
    .filter((line) => line.startsWith("## "))
    .map((line) => line.slice(3));
  const section = (stage: string) => headings.find((heading) => heading.startsWith(`${stage}:`));
  const repository = homepage.split("#")[0];
  assert.equal(README_LINKS.stage2, `${repository}#${anchor(section("Stage 2")!)}`);
  assert.equal(README_LINKS.stage3, `${repository}#${anchor(section("Stage 3")!)}`);
  assert.equal(README_LINKS.stage2, "https://github.com/mygrexit/paseo-switchboard#stage-2-messages-between-projects-off-by-default");
});
