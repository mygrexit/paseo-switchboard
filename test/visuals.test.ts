// The page's pills and notices (GLOSSARY "Status pill"): a state word with an icon, coloured from the theme only, as
// Paseo's own status badges are: a success, warning or danger pill in its status colour on a tint of it (alpha 1f in a
// light theme, 29 in a dark one, told by the theme's base surface), a muted one in the muted text colour on the raised
// surface with a border.
import { test } from "node:test";
import assert from "node:assert/strict";
import { pillColors } from "../client/draft";

type Colors = Parameters<typeof pillColors>[1];

const LIGHT: Colors = {
  surface0: "#ffffff",
  surface1: "#f7f7f7",
  surface2: "#eeeeee",
  border: "#dddddd",
  foreground: "#111111",
  foregroundMuted: "#666666",
  accent: "#2f6feb",
  accentForeground: "#ffffff",
  statusSuccess: "#3e704a",
  statusWarning: "#7b5d39",
  statusDanger: "#9d433b",
};
const DARK: Colors = {
  ...LIGHT,
  surface0: "#0b0b0b",
  surface1: "#151515",
  surface2: "#1f1f1f",
  border: "#2a2a2a",
  foreground: "#eeeeee",
  foregroundMuted: "#999999",
  statusSuccess: "#6cb17b",
  statusWarning: "#c09664",
  statusDanger: "#d8847b",
};

test("a status pill: its status colour on a tint of it, no visible border, and an icon of its own", () => {
  assert.deepEqual(pillColors("success", LIGHT), { text: "#3e704a", fill: "#3e704a1f", border: "transparent", icon: "CircleCheck" });
  assert.deepEqual(pillColors("warning", LIGHT), { text: "#7b5d39", fill: "#7b5d391f", border: "transparent", icon: "CircleAlert" });
  assert.deepEqual(pillColors("danger", LIGHT), { text: "#9d433b", fill: "#9d433b1f", border: "transparent", icon: "CircleX" });
});

test("in a dark theme the tint is stronger", () => {
  assert.deepEqual(pillColors("success", DARK), { text: "#6cb17b", fill: "#6cb17b29", border: "transparent", icon: "CircleCheck" });
});

test("a muted pill: muted text on the raised surface with a border", () => {
  assert.deepEqual(pillColors("muted", LIGHT), { text: "#666666", fill: "#eeeeee", border: "#dddddd", icon: "CircleDashed" });
});

test("a status colour that is no six-digit hex colour gets no tint: the raised surface with a border instead", () => {
  assert.deepEqual(pillColors("success", { ...LIGHT, statusSuccess: "rgb(62, 112, 74)" }), {
    text: "rgb(62, 112, 74)",
    fill: "#eeeeee",
    border: "#dddddd",
    icon: "CircleCheck",
  });
});

test("an active pill, for an agent at work: the accent colour on a tint of it, with its own icon, unlike done", () => {
  assert.deepEqual(pillColors("active", LIGHT), { text: "#2f6feb", fill: "#2f6feb1f", border: "transparent", icon: "Activity" });
});
