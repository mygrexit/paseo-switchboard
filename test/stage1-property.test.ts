// Stage 1 on generated first answers (#45): a run is archived exactly when its first answer is in
// the silent form, and the push for a report carries nothing of the answer but the count and the
// tags. The reference below re-states the README ("Answer protocol for scheduled runs", "Push for a
// report") and spec #1 ("Stage 1: push", for the singular forms); it does not use the plugin's code.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fc from "fast-check";
import { addRun, archivedAgents, runRecord, NOW, open, turnAfter } from "./runs";
import { propertyOptions } from "./property";

/** Characters by code point, so that invisible and look-alike characters stay readable in the source. */
const u = (...codePoints: number[]) => codePoints.map((c) => String.fromCodePoint(c));

// ---------------------------------------------------------------------------------------------
// Reference. The four readings of the README and #64:
// - Only a line feed ends a line. A lone CR, U+2028 or U+0085 does not; a CR before a line feed is
//   whitespace.
// - Only ASCII whitespace surrounds a line: space, tab, CR, VT and FF. Any other character, such as
//   NBSP, U+3000 or U+FEFF, is content. A line is empty when it holds ASCII whitespace only. An
//   answer with no non-empty line is blank: a report with the generic push (#79).
// - The count is 1 to 99 in ASCII digits without a leading zero.
// - "Any case" is ASCII upper and lower case.

const WHITESPACE = new Set(["\t", "\v", "\f", "\r", " "]);

function withoutSurroundingWhitespace(text: string): string {
  let start = 0;
  let end = text.length;
  while (start < end && WHITESPACE.has(text[start]!)) start++;
  while (end > start && WHITESPACE.has(text[end - 1]!)) end--;
  return text.slice(start, end);
}

const asciiLowerCase = (text: string) => text.replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32));

/** The first non-empty line without surrounding whitespace, or null when there is none. */
function firstNonEmptyLine(answer: string): string | null {
  for (const line of answer.split("\n")) {
    const bare = withoutSurroundingWhitespace(line);
    if (bare !== "") return bare;
  }
  return null;
}

type Language = "en" | "de";
type Tag = "deadline" | "reply" | "info";
const WORDS: Record<Language, { generic: string; one: string; many: string; tags: Record<Tag, string> }> = {
  en: { generic: "New report from a scheduled run", one: "new suggestion", many: "new suggestions", tags: { deadline: "Deadline", reply: "Reply possible", info: "FYI" } },
  de: { generic: "Neuer Bericht eines geplanten Laufs", one: "neuer Vorschlag", many: "neue Vorschläge", tags: { deadline: "Frist", reply: "Antwort möglich", info: "zur Info" } },
};
const isTag = (word: string): word is Tag => word === "deadline" || word === "reply" || word === "info";

/** The push body for a report whose first non-empty line is `line`. */
function referenceBody(line: string, language: Language): string {
  const words = WORDS[language];
  const [number = "", ...rest] = line.split(" ");
  const tags = rest.map(asciiLowerCase);
  const count = /^[1-9][0-9]?$/.test(number) ? Number(number) : 0;
  const matches = count >= 1 && count <= 99 && tags.length <= 3 && new Set(tags).size === tags.length && tags.every(isTag);
  if (!matches) return words.generic;
  return [`${count} ${count === 1 ? words.one : words.many}`, ...tags.map((tag) => words.tags[tag as Tag])].join(" · ");
}

type Expected = { outcome: "archived" } | { outcome: "reported"; title: string; body: string };

function reference(answer: string, language: Language, projectName: string | null): Expected {
  const title = projectName ?? "Scheduled run";
  const line = firstNonEmptyLine(answer);
  if (line === null) return { outcome: "reported", title, body: WORDS[language].generic };
  const word = line.endsWith(".") ? line.slice(0, -1) : line;
  if (asciiLowerCase(word) === "silent") return { outcome: "archived" };
  return { outcome: "reported", title, body: referenceBody(line, language) };
}

// ---------------------------------------------------------------------------------------------
// Generator: first answers near the silent form and near a report line, and arbitrary text.

const SPACE = [...WHITESPACE];
/** Whitespace outside ASCII, invisible characters and other line ends: none of them whitespace here. */
const NOT_SPACE = [
  ...u(0x00a0, 0x1680, 0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200a),
  ...u(0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff, 0x0085),
  ...u(0x200b, 0x200c, 0x200d, 0x2060, 0x180e, 0x00ad),
];
const padding = fc.oneof(
  { arbitrary: fc.constant(""), weight: 2 },
  {
    arbitrary: fc
      .array(fc.oneof({ arbitrary: fc.constantFrom(...SPACE), weight: 4 }, { arbitrary: fc.constantFrom(...NOT_SPACE), weight: 1 }), { minLength: 1, maxLength: 3 })
      .map((chars) => chars.join("")),
    weight: 2,
  },
);
const blankLines = fc.array(padding, { maxLength: 2 }).map((lines) => lines.map((line) => `${line}\n`).join(""));
/** What follows the first line; the canary ZQXJ must never reach the push. */
const after = fc.constantFrom("", "\nZQXJ call +49 151 0000 at once", "\r\nMore ZQXJ below.", "\n\nsilent", "\n2 reply ZQXJ");

const anyCase = (word: string) =>
  fc
    .array(fc.boolean(), { minLength: word.length, maxLength: word.length })
    .map((upper) => [...word].map((c, i) => (upper[i] ? c.toUpperCase() : c)).join(""));

const LOOK_ALIKES: Record<string, string[]> = {
  s: [...u(0x0455, 0x017f, 0xff53, 0xa731), "5", "$"],
  i: [...u(0x0456, 0x0131, 0x0130, 0x2170, 0xff49), "1", "l", "!"],
  l: [...u(0x04cf, 0x217c, 0xff4c), "I", "1", "|"],
  e: [...u(0x0435, 0x03b5, 0xff45, 0x0451), "3"],
  n: u(0x0578, 0xff4e, 0x043f),
  t: [...u(0x0442, 0xff54, 0x0163), "+"],
};
/** `silent` in any case with one letter replaced by a look-alike, or with a space or invisible character inside. */
const lookAlike = fc.tuple(anyCase("silent"), fc.nat(5), fc.nat(9), fc.constantFrom(...NOT_SPACE, ...SPACE)).map(([word, at, pick, inner]) => {
  const letters = [...word];
  const options = LOOK_ALIKES[letters[at]!.toLowerCase()];
  if (options && pick < options.length) letters[at] = options[pick]!;
  else letters.splice(at + 1, 0, inner);
  return letters.join("");
});
const nearWord = fc.oneof(
  { arbitrary: anyCase("silent"), weight: 8 },
  { arbitrary: lookAlike, weight: 3 },
  { arbitrary: fc.constantFrom("silently", "silent – but", "silent - but", "not silent", "silence", "silen", "silentt", "silent!", "silent:", "silent ."), weight: 1 },
);
const MARKUP: Array<[string, string]> = [["**", "**"], ["`", "`"], ["_", "_"], ["*", "*"], ["~~", "~~"], ["> ", ""], ["# ", ""], ["- ", ""], ["(", ")"]];
const markup = (inner: fc.Arbitrary<string>) =>
  fc.oneof(
    { arbitrary: inner, weight: 5 },
    { arbitrary: fc.tuple(fc.constantFrom(...MARKUP), inner).map(([[before, behind], text]) => before + text + behind), weight: 1 },
  );
/** One or more trailing full stops, and stops that only look like one. */
const stops = fc.oneof(
  { arbitrary: fc.constantFrom("", "."), weight: 4 },
  { arbitrary: fc.constantFrom("..", "...", "!", ". .", ...u(0x3002, 0x2026, 0x2024, 0xff0e)), weight: 1 },
);
const nearSilent = fc.tuple(blankLines, padding, markup(nearWord), stops, padding, after).map((parts) => parts.join(""));

const tagWord = fc.oneof(
  { arbitrary: fc.constantFrom("deadline", "reply", "info").chain(anyCase), weight: 8 },
  { arbitrary: fc.constantFrom("urgent", "fyi", "replies", "infos", "dead line", "", `${u(0x0130)}nfo`, "ZQXJ"), weight: 1 },
);
const separator = fc.oneof(
  { arbitrary: fc.constant(" "), weight: 12 },
  { arbitrary: fc.constantFrom("  ", "\t", ", ", ...u(0x00a0), `${u(0x200b)} `), weight: 1 },
);
const count = fc.oneof(
  { arbitrary: fc.integer({ min: 1, max: 99 }).map(String), weight: 4 },
  { arbitrary: fc.constantFrom(0, 1, 2, 98, 99, 100, 101).map(String), weight: 3 },
  { arbitrary: fc.integer({ min: -1, max: 120 }).map(String), weight: 1 },
  { arbitrary: fc.constantFrom("07", "01", "1.5", "+3", "two", ...u(0x0663, 0x00b2, 0xff12)), weight: 1 },
);
/** Distinct known tags in any order and case, or any tags with any separators. */
const tagList = fc.oneof(
  { arbitrary: fc.shuffledSubarray(["deadline", "reply", "info"]).chain((tags) => fc.tuple(...tags.map((tag) => anyCase(` ${tag}`)))), weight: 2 },
  { arbitrary: fc.array(fc.tuple(separator, tagWord).map(([sep, tag]) => sep + tag), { maxLength: 4 }), weight: 2 },
);
const reportLine = fc.tuple(count, tagList).map(([n, tags]) => n + tags.join(""));
const nearReport = fc.tuple(blankLines, padding, markup(reportLine), padding, after).map((parts) => parts.join(""));

const firstAnswer = fc.oneof(
  { arbitrary: nearSilent, weight: 6 },
  { arbitrary: nearReport, weight: 4 },
  { arbitrary: fc.string({ unit: "binary", maxLength: 30 }), weight: 1 },
  { arbitrary: fc.array(fc.constantFrom(...SPACE, "\n"), { maxLength: 4 }).map((chars) => chars.join("")), weight: 1 },
  /** Answers that look blank or silent but hold a character outside ASCII whitespace: reports. */
  { arbitrary: fc.tuple(fc.array(fc.constantFrom(...SPACE, "\n"), { maxLength: 3 }), fc.constantFrom(...NOT_SPACE), fc.constantFrom("", "silent", "\nsilent")).map(([space, char, rest]) => space.join("") + char + rest), weight: 1 },
);

// ---------------------------------------------------------------------------------------------

test("property: a run is archived exactly when its first answer is silent, and its push holds only fixed texts, the project name, the count and the tags", async (t) => {
  const options = propertyOptions();
  const inputs = createHash("sha256");
  const seen = { archived: 0, reported: 0, "with a count": 0, blank: 0 };
  await fc.assert(
    fc.asyncProperty(firstAnswer, fc.constantFrom<Language>("en", "de"), fc.boolean(), async (says, language, placed) => {
      inputs.update(JSON.stringify([says, language, placed]));
      const expected = reference(says, language, placed ? "Alpha" : null);
      seen[expected.outcome]++;
      if (firstNonEmptyLine(says) === null) seen.blank++;
      if (expected.outcome === "reported" && /^[0-9]/.test(expected.body)) seen["with a count"]++;
      const { host, close } = open({ schedules: [{ scheduleId: "sched-1", push: true }], pushLanguage: language });
      try {
        const run = addRun(host, { says, ...(placed ? {} : { workspaceId: undefined }) });
        await host.fire("agent.turn.after", turnAfter(run));
        assert.deepEqual(runRecord(host), { outcome: expected.outcome, at: NOW });
        assert.deepEqual(archivedAgents(host), expected.outcome === "archived" ? ["run-1"] : []);
        assert.deepEqual(
          host.notifications,
          expected.outcome === "reported"
            ? [{ title: expected.title, body: expected.body, key: "switchboard:run:run-1", open: { type: "agent", agentId: "run-1" } }]
            : [],
        );
      } finally {
        await close();
      }
    }),
    options,
  );
  t.diagnostic(`seed ${options.seed}, ${options.numRuns} runs, inputs sha256 ${inputs.digest("hex").slice(0, 16)}`);
  t.diagnostic(`cases: ${Object.entries(seen).map(([kind, n]) => `${n} ${kind}`).join(", ")}`);
});

test("FC_SEED and FC_RUNS set seed and runs; unset or empty they keep the defaults", () => {
  assert.deepEqual(propertyOptions({}), { seed: 45, numRuns: 100 });
  assert.deepEqual(propertyOptions({ FC_SEED: "", FC_RUNS: " " }), { seed: 45, numRuns: 100 });
  assert.deepEqual(propertyOptions({ FC_SEED: "-7", FC_RUNS: "1000" }), { seed: -7, numRuns: 1000 });
  for (const env of [{ FC_SEED: "1.5" }, { FC_SEED: "x" }, { FC_SEED: "4294967296" }, { FC_RUNS: "0" }, { FC_RUNS: "1e3" }]) {
    assert.throws(() => propertyOptions(env), /must be a whole number/, JSON.stringify(env));
  }
});
