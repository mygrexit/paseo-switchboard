// #62: stages 2 and 3 take one row each while off, and the listener setup folds away once the listener works.
// Expected values come from the ticket: the setup is folded when stage 2 is on, the listener is listening, a
// service token is set and none of the setup's fields has unsaved changes; otherwise open, and the owner can always
// open it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { README_LINKS, limitField, setupView, type Field } from "../client/draft";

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

/** GitHub's anchor for a heading: lower case, punctuation other than "-" dropped, spaces to "-". */
const anchor = (heading: string) => heading.toLowerCase().replace(/[^a-z0-9 -]/g, "").replace(/ /g, "-");

test("the links of the parts point to the README's sections of the repository named in package.json's homepage", () => {
  const file = (name: string) => readFileSync(fileURLToPath(new URL(`../${name}`, import.meta.url).href), "utf8");
  const homepage: string = JSON.parse(file("package.json")).homepage;
  const headings = file("README.md")
    .split("\n")
    .filter((line) => line.startsWith("## "))
    .map((line) => line.slice(3));
  const section = (job: string) => headings.find((heading) => heading.startsWith(job));
  const repository = homepage.split("#")[0];
  assert.equal(README_LINKS.stage2, `${repository}#${anchor(section("Messages between projects")!)}`);
  assert.equal(README_LINKS.stage3, `${repository}#${anchor(section("Schedules set by agents")!)}`);
  assert.equal(README_LINKS.stage2, "https://github.com/mygrexit/paseo-switchboard#messages-between-projects-off-by-default");
});
