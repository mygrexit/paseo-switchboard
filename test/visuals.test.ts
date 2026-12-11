// The page's pills: GLOSSARY "Status pill".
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

test("a pending pill, for a setup begun and not finished: the warning colour on the raised surface with a border, calmer", () => {
  assert.deepEqual(pillColors("pending", LIGHT), { text: "#7b5d39", fill: "#eeeeee", border: "#dddddd", icon: "CircleDotDashed" });
});

test("a status colour that is no six-digit hex colour gets no tint: the raised surface with a border instead", () => {
  assert.deepEqual(pillColors("success", { ...LIGHT, statusSuccess: "rgb(62, 112, 74)" }), {
    text: "rgb(62, 112, 74)",
    fill: "#eeeeee",
    border: "#dddddd",
    icon: "CircleCheck",
  });
});

test("an active pill, for an agent at work: the text colour on the raised surface with a border, with its own icon", () => {
  assert.deepEqual(pillColors("active", LIGHT), { text: "#111111", fill: "#eeeeee", border: "#dddddd", icon: "Activity" });
});

// Paseo's default dark theme (0.18.2 and 0.20.3, `styles/theme.ts`): every pill's word stays as readable as Paseo's own
// weakest badge, its text against its fill painted over the card.
const PASEO_DARK: Colors = {
  surface0: "#181B1A",
  surface1: "#1E2120",
  surface2: "#272A29",
  border: "#252B2A",
  foreground: "#FAFAFA",
  foregroundMuted: "#A1A5A4",
  accent: "#20744A",
  accentForeground: "#ffffff",
  statusSuccess: "#6cb17b",
  statusWarning: "#c09664",
  statusDanger: "#d8847b",
};
const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const over = (fill: string, base: string) => {
  const alpha = fill.length === 9 ? parseInt(fill.slice(7), 16) / 255 : 1;
  const [f, b] = [rgb(fill), rgb(base)];
  return f.map((c, i) => alpha * c + (1 - alpha) * b[i]!);
};
const luminance = (c: number[]) => {
  const [r, g, b] = c.map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const contrast = (tone: Parameters<typeof pillColors>[0]) => {
  const pill = pillColors(tone, PASEO_DARK);
  const [text, fill] = [luminance(rgb(pill.text)), luminance(over(pill.fill, PASEO_DARK.surface1))];
  return (Math.max(text, fill) + 0.05) / (Math.min(text, fill) + 0.05);
};

test("in Paseo's dark theme every pill is at least as readable as Paseo's own weakest status badge", () => {
  const floor = Math.min(contrast("success"), contrast("warning"), contrast("danger"));
  for (const tone of ["active", "muted", "pending"] as const) assert.ok(contrast(tone) >= floor, `${tone} ${contrast(tone).toFixed(2)}:1, floor ${floor.toFixed(2)}:1`);
});
