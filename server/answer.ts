// The answer protocol of a scheduled run, read from its first answer.

/** The first line of `text` with anything but whitespace on it, trimmed; empty when there is none. */
export function firstLine(text: string): string {
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed !== "") return trimmed;
  }
  return "";
}

/**
 * Silent: the first non-empty line, trimmed and without one trailing full stop, is `silent` in
 * any case. Anything else, including Markdown around the word, is a report.
 */
export function isSilent(firstAnswer: string): boolean {
  const line = firstLine(firstAnswer);
  const word = line.endsWith(".") ? line.slice(0, -1) : line;
  return word.toLowerCase() === "silent";
}
