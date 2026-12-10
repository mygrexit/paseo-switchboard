// The agent instructions (GLOSSARY "Agent instructions"): the text `agent.open.before` appends to the
// system prompt of an agent in a project that an allowed pair rule starts or ends in, or that allows
// schedules set by agents. It only tells the agent how to use Switchboard; every request is still decided
// on its own, so a text that is out of date (pairs changed since the agent opened) costs a 404 at most.
import { agentUrl, pairRule, stage3Rules, type Settings } from "../shared/settings";
import type { PaseoProject, Reads } from "./reads";
import { instructionsText, oneLine } from "./texts";

/** The longest target name the text names; a longer one is left out. */
const NAME_MAX = 100;

/** Whether the text can name `name` as a request must give it: not blank, on one line, at most `NAME_MAX` long. */
const nameable = (name: string): boolean => name.trim() !== "" && oneLine(name) === name && name.length <= NAME_MAX;

/**
 * The text for an agent in `projectId` under `values`, or null: stage 2 on, an address for agents that
 * counts, and at least one allowed pair rule from or to the project or schedules set by agents on for it.
 * The targets are the projects of the allowed rules from it, by the name Paseo lists, in name order; a
 * name Paseo lists for more than one project is left out, since a message to it is refused, and so is one
 * the text cannot name as it is.
 */
export function instructionsFor(values: Settings, projectId: string, projects: readonly PaseoProject[]): string | null {
  if (!values.stage2Enabled) return null;
  const url = agentUrl(values);
  if (url === null) return null;
  const allowed = values.pairs.filter((rule) => pairRule(values, rule.fromProject, rule.toProject) === rule);
  const replies = allowed.some((rule) => rule.toProject === projectId);
  const names = new Map<string, number>();
  for (const p of projects) names.set(p.projectDisplayName, (names.get(p.projectDisplayName) ?? 0) + 1);
  const targets = allowed
    .filter((rule) => rule.fromProject === projectId)
    .map((rule) => projects.find((p) => p.projectId === rule.toProject)?.projectDisplayName)
    .filter((name): name is string => name !== undefined && nameable(name) && names.get(name) === 1)
    .sort((a, b) => a.localeCompare(b));
  const schedules = stage3Rules(values, projectId);
  if (targets.length === 0 && !replies && schedules === null) return null;
  return instructionsText(url, targets, replies, schedules);
}

/**
 * The text for an agent opened in `workspaceId`, read now: the settings, the workspace's project and
 * Paseo's project list, at once. Null when any of them cannot be read; never rejects.
 */
export async function readInstructions(reads: Reads, workspaceId: string): Promise<string | null> {
  const [settings, project, projects] = await Promise.all([reads.settings(), reads.workspaceProject(workspaceId), reads.projects()]);
  if (settings.state !== "ready" || !project.ok || project.value === null || !projects.ok) return null;
  return instructionsFor(settings.values, project.value, projects.value);
}
