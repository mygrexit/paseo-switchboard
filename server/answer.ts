// The answer protocol of a scheduled run, read from its first answer. Its four readings: only a
// line feed ends a line; only ASCII whitespace (space, tab, CR, VT, FF) surrounds a line; the count
// is 1 to 99 in ASCII digits without a leading zero; "any case" means ASCII letters only.

/** ASCII whitespace around a line; every other character, invisible or not, is content. */
const SURROUNDING = /^[ \t\r\v\f]+|[ \t\r\v\f]+$/g;

/** ASCII lower case; every other character stays as it is. */
const asciiLowerCase = (text: string) => text.replace(/[A-Z]/g, (c) => c.toLowerCase());

/** The first line of `text` with anything but whitespace on it, trimmed; empty when there is none. */
export function firstLine(text: string): string {
  for (const line of text.split("\n")) {
    const trimmed = line.replace(SURROUNDING, "");
    if (trimmed !== "") return trimmed;
  }
  return "";
}

/** True when no line of `text` has anything but whitespace on it. */
export function isBlank(text: string): boolean {
  return firstLine(text) === "";
}

/**
 * Silent: the first non-empty line, trimmed and without one trailing full stop, is `silent` in
 * any case. Anything else, including Markdown around the word, is a report.
 */
export function isSilent(firstAnswer: string): boolean {
  const line = firstLine(firstAnswer);
  const word = line.endsWith(".") ? line.slice(0, -1) : line;
  return asciiLowerCase(word) === "silent";
}

/** A report line that matches the protocol: the count and the tags in the order given. */
export interface ReportLine {
  count: number;
  tags: ReportTag[];
}
export type ReportTag = "deadline" | "reply" | "info";
const TAGS: ReadonlySet<string> = new Set<ReportTag>(["deadline", "reply", "info"]);

/**
 * The report line of a report is its first non-empty line, trimmed. It matches when it is a number
 * from 1 to 99 followed by zero to three distinct tags, separated by single spaces, in any case.
 * Anything else is generic (`null`).
 */
export function reportLine(report: string): ReportLine | null {
  const [number, ...words] = asciiLowerCase(firstLine(report)).split(" ");
  if (number === undefined || !/^[1-9][0-9]?$/.test(number)) return null;
  if (words.length > 3 || new Set(words).size !== words.length) return null;
  if (!words.every((word) => TAGS.has(word))) return null;
  return { count: Number(number), tags: words as ReportTag[] };
}
