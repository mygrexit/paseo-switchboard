// Every log line the plugin writes is built here. Lines carry IDs, fixed words and shortened
// Paseo error messages, never answer text, message text or a secret.

import type { PushLanguage } from "../shared/settings";
import type { ReportLine, ReportTag } from "./answer";

const PREFIX = "switchboard:";
const ERROR_LIMIT = 160;

/** The first line of an error's message, shortened. */
function brief(error: unknown): string {
  const message = error instanceof Error ? error.message : "unknown error";
  const line = message.split("\n", 1)[0] ?? "";
  return line.length > ERROR_LIMIT ? `${line.slice(0, ERROR_LIMIT)}…` : line;
}

/** How a silent run's workspace fared. */
export type WorkspaceResult =
  | { kind: "none" }
  | { kind: "archived"; workspaceId: string }
  | { kind: "kept-shared"; workspaceId: string }
  | { kind: "kept-unknown"; workspaceId: string }
  | { kind: "failed"; workspaceId: string; error: unknown };

function workspaceText(result: WorkspaceResult): string {
  switch (result.kind) {
    case "none":
      return "no workspace";
    case "archived":
      return `workspace ${result.workspaceId} archived`;
    case "kept-shared":
      return `workspace ${result.workspaceId} kept, other agents are in it`;
    case "kept-unknown":
      return `workspace ${result.workspaceId} kept, its agents could not be listed`;
    case "failed":
      return `workspace ${result.workspaceId} archive failed: ${brief(result.error)}`;
  }
}

/** How a report run's push fared. */
export type PushResult =
  | { kind: "off" }
  | { kind: "sent" }
  | { kind: "deduplicated" }
  | { kind: "rate_limited" }
  | { kind: "failed"; error: unknown };

function pushResultText(result: PushResult): string {
  switch (result.kind) {
    case "off":
      return "push off";
    case "sent":
      return "push sent";
    case "deduplicated":
      return "push deduplicated by Paseo, not retried";
    case "rate_limited":
      return "push rate limited by Paseo, not retried";
    case "failed":
      return `push failed, not retried: ${brief(result.error)}`;
  }
}

/** Stage-1 log lines: one per decision on a run of an enabled schedule. */
export const stage1Text = {
  skipped: (agentId: string, scheduleId: string, reason: string) =>
    `${PREFIX} run ${agentId} of schedule ${scheduleId}: skipped (${reason})`,
  reported: (agentId: string, scheduleId: string, push: PushResult) =>
    `${PREFIX} run ${agentId} of schedule ${scheduleId}: reported; ${pushResultText(push)}`,
  archived: (agentId: string, scheduleId: string, workspace: WorkspaceResult) =>
    `${PREFIX} run ${agentId} of schedule ${scheduleId}: archived; ${workspaceText(workspace)}`,
  archiveFailed: (agentId: string, scheduleId: string, error: unknown) =>
    `${PREFIX} run ${agentId} of schedule ${scheduleId}: marked archived, but the archive failed and is not retried: ${brief(error)}`,
  markerFailed: (agentId: string, scheduleId: string, error: unknown) =>
    `${PREFIX} run ${agentId} of schedule ${scheduleId}: the marker could not be written, nothing done: ${brief(error)}`,
  unexpected: (agentId: string, error: unknown) => `${PREFIX} stage 1 stopped for agent ${agentId}: ${brief(error)}`,
};

/**
 * The push for a report run. Title and body are built from fixed texts, the project name and the
 * parsed report line only, so no character of the answer reaches the lock screen except the count
 * and the translated tags.
 */
export function pushText(
  language: PushLanguage,
  projectName: string | null,
  line: ReportLine | null,
): { title: string; body: string } {
  const words = PUSH_WORDS[language];
  const title = projectName?.trim() ? projectName : NO_PROJECT_TITLE;
  if (line === null) return { title, body: words.generic };
  return { title, body: [words.count(line.count), ...line.tags.map((tag) => words.tags[tag])].join(" · ") };
}

/** The push title of a run without a project placement, the same in every language. */
const NO_PROJECT_TITLE = "Scheduled run";

const PUSH_WORDS: Record<PushLanguage, { generic: string; count(n: number): string; tags: Record<ReportTag, string> }> = {
  en: {
    generic: "New report",
    count: (n) => (n === 1 ? "1 new suggestion" : `${n} new suggestions`),
    tags: { deadline: "Deadline", reply: "Reply possible", info: "FYI" },
  },
  de: {
    generic: "Neuer Bericht",
    count: (n) => (n === 1 ? "1 neuer Vorschlag" : `${n} neue Vorschläge`),
    tags: { deadline: "Frist", reply: "Antwort möglich", info: "zur Info" },
  },
};

/** Stage-2 log lines. */
export const stage2Text = {
  storeRefused: (error: unknown) => `${PREFIX} the private folder cannot be used, stage 2 stays off: ${brief(error)}`,
  applyFailed: (error: unknown) => `${PREFIX} the settings could not be applied, stage 2 is off: ${brief(error)}`,
  tokenSet: `${PREFIX} a new service token was set`,
};

/** RPC failures: the line for the log and the fixed text the settings screen gets. */
export const rpcText = {
  failed: (name: string, error: unknown) => `${PREFIX} ${name} failed: ${brief(error)}`,
  agentsUnlisted: "The agents could not be listed",
  storeUnusable: "The plugin's private folder cannot be used; see the plugin log",
  tokenNotStored: "The service token could not be stored; see the plugin log",
};

export function log(line: string): void {
  console.log(line);
}
