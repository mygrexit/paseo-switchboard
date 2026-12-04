// Every log line the plugin writes is built here. Lines carry IDs, fixed words and shortened
// Paseo error messages, never answer text, message text or a secret.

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

/** Stage-1 log lines: one per decision on a run of an enabled schedule. */
export const stage1Text = {
  skipped: (agentId: string, scheduleId: string, reason: string) =>
    `${PREFIX} run ${agentId} of schedule ${scheduleId}: skipped (${reason})`,
  reported: (agentId: string, scheduleId: string) => `${PREFIX} run ${agentId} of schedule ${scheduleId}: reported`,
  archived: (agentId: string, scheduleId: string, workspace: WorkspaceResult) =>
    `${PREFIX} run ${agentId} of schedule ${scheduleId}: archived; ${workspaceText(workspace)}`,
  archiveFailed: (agentId: string, scheduleId: string, error: unknown) =>
    `${PREFIX} run ${agentId} of schedule ${scheduleId}: marked archived, but the archive failed and is not retried: ${brief(error)}`,
  markerFailed: (agentId: string, scheduleId: string, error: unknown) =>
    `${PREFIX} run ${agentId} of schedule ${scheduleId}: the marker could not be written, nothing done: ${brief(error)}`,
  unexpected: (agentId: string, error: unknown) => `${PREFIX} stage 1 stopped for agent ${agentId}: ${brief(error)}`,
};

/** RPC failures: the line for the log and the fixed text the settings screen gets. */
export const rpcText = {
  failed: (name: string, error: unknown) => `${PREFIX} ${name} failed: ${brief(error)}`,
  agentsUnlisted: "The agents could not be listed",
};

export function log(line: string): void {
  console.log(line);
}
