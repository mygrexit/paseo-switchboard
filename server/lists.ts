// Paseo's project and provider lists for the pair rules on the settings screen, read through the
// Paseo API so that the screen offers what the request path sees.
import type { PluginHookContext } from "@getpaseo/plugin/server";
import type { Lists } from "../shared/rpc";
import { within } from "./within";

type PaseoApi = PluginHookContext["paseo"];

/** Both lists, each call with the time limit for one Paseo call; throws when either fails. */
export async function readLists(paseo: PaseoApi, paseoCallMs: number): Promise<Lists> {
  const [{ projects }, { entries }] = await Promise.all([
    within(paseo.projects.list(), paseoCallMs),
    within(paseo.providers.snapshot(), paseoCallMs),
  ]);
  return {
    projects: projects
      .map((p) => ({ projectId: p.projectId, name: p.projectDisplayName, rootPath: p.projectRootPath }))
      .sort((a, b) => a.name.localeCompare(b.name) || a.projectId.localeCompare(b.projectId)),
    providers: entries
      .filter((entry) => entry.enabled !== false)
      .map((entry) => ({
        provider: entry.provider,
        label: entry.label ?? entry.provider,
        models: (entry.models ?? []).map((m) => ({ id: m.id, label: m.label, isDefault: m.isDefault === true })),
        modes: (entry.modes ?? []).map((m) => ({ id: m.id, label: m.label })),
      })),
  };
}
